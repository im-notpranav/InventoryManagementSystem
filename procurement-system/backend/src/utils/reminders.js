// Reminders for work that is stuck (v5). Run by the scheduler.
//
// Daily (08:00 IST and once after boot), one digest email per person:
//   * HOD: purchase requests waiting for approval for 3 and again 7 days.
//   * Faculty who raised it + HOD: deliveries that passed the gate 2+ days ago and are not reviewed.
//   * Accountant: bills reviewed 3+ days ago and not approved, bills approved 7+ days ago and not fully paid.
// Hourly:
//   * Invited vendors who have not quoted: the RFQ closes within 24 hours.
//   * HOD: the RFQ has closed: pick a vendor, or extend / invite more vendors when no quote came in.
//
// ReminderLog (kind + ref) makes each reminder go out once. The ref includes the moment the wait
// started (resubmission, new closing date, ...) so a new wait gets new reminders.
const prisma = require('../config/db');
const { FRONTEND_URL, hodsFor, usersWithRole, notify } = require('./orderCycle');

const DAY = 864e5;
const HOUR = 36e5;
const APPROVAL_DAYS = [3, 7];
const REVIEW_DAYS = 2;
const BILL_APPROVE_DAYS = 3;
const BILL_PAY_DAYS = 7;
const RFQ_SOON_HOURS = 24;
const RFQ_CLOSED_LOOKBACK_DAYS = 3; // older closings are not announced (avoids mailing about old data)

const daysSince = (d, now) => Math.floor((now - new Date(d)) / DAY);
const iso = (d) => new Date(d).toISOString();
const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const when = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const itemText = (items) => items.map((i) => `${i.product?.name || i.request_item?.product?.name || 'Item'} × ${i.quantity ?? i.qty_shipped}`).join(', ');

// true if this reminder was not sent before (and is now marked as sent).
async function once(kind, ref) {
  try {
    await prisma.reminderLog.create({ data: { kind, ref } });
    return true;
  } catch (err) {
    if (err.code === 'P2002') return false;
    throw err;
  }
}

// Collects items per recipient so each person gets one email.
function digest() {
  const map = new Map();
  return {
    add(user, item) {
      const key = user?.user_id ?? user?.email;
      if (!key) return;
      if (!map.has(key)) map.set(key, { user, items: [] });
      map.get(key).items.push(item);
    },
    list: () => [...map.values()],
  };
}

// hodsFor() once per department.
function hodCache() {
  const cache = new Map();
  return async (dept) => {
    const key = String(dept || '').toLowerCase();
    if (!cache.has(key)) cache.set(key, await hodsFor(dept));
    return cache.get(key);
  };
}

// ── Approvals waiting (HOD) ──────────────────────────────────
async function approvalReminders(now) {
  const prs = await prisma.purchaseRequest.findMany({
    where: { status: 'pending', requested_at: { lte: new Date(now - APPROVAL_DAYS[0] * DAY) } },
    include: {
      user: { select: { name: true, department: true } },
      items: { select: { quantity: true, product: { select: { name: true } } } },
      approval_logs: { where: { action: 'resubmitted' }, select: { acted_at: true }, orderBy: { acted_at: 'desc' }, take: 1 },
    },
  });
  const hods = hodCache();
  const out = digest();
  for (const pr of prs) {
    const since = pr.approval_logs[0]?.acted_at || pr.requested_at;
    const waited = daysSince(since, now);
    const stage = [...APPROVAL_DAYS].reverse().find((d) => waited >= d);
    if (!stage || !(await once('approval_wait', `${pr.request_id}:${iso(since)}:${stage}`))) continue;
    for (const h of await hods(pr.department || pr.user?.department)) out.add(h, { pr, waited });
  }
  for (const { user, items } of out.list()) {
    notify([user], {
      type: 'reminder_approval',
      message: `${items.length} purchase request(s) waiting for your approval`,
      link: '/purchase-requests',
      email: {
        subject: `Reminder: ${items.length} request(s) waiting for your approval`,
        heading: 'Purchase requests waiting for your approval',
        intro: `These requests have been waiting for ${APPROVAL_DAYS[0]} days or more.`,
        rows: items.map(({ pr, waited }) => [pr.pr_number, `${pr.user?.name || ''} · ${itemText(pr.items)} · waiting ${waited} days`]),
        cta: { label: 'Review requests', url: `${FRONTEND_URL()}/purchase-requests` },
      },
    });
  }
  return out.list().length;
}

// ── Goods not reviewed (faculty + HOD) ───────────────────────
async function reviewReminders(now) {
  const ships = await prisma.shipment.findMany({
    where: { status: 'received', received_at: { lte: new Date(now - REVIEW_DAYS * DAY) } },
    include: {
      items: { select: { qty_shipped: true, request_item: { select: { product: { select: { name: true } } } } } },
      wo: { select: { wo_number: true, vendor: { select: { vendor_name: true } }, request: { select: { pr_number: true, department: true, user: { select: { user_id: true, name: true, email: true, department: true } } } } } },
    },
  });
  const hods = hodCache();
  const out = digest();
  for (const s of ships) {
    if (!(await once('review_wait', `${s.shipment_id}:${iso(s.received_at)}`))) continue;
    const pr = s.wo.request;
    const item = { s, waited: daysSince(s.received_at, now) };
    out.add(pr.user, item);
    for (const h of await hods(pr.department || pr.user?.department)) out.add(h, item);
  }
  for (const { user, items } of out.list()) {
    notify([user], {
      type: 'reminder_review',
      message: `${items.length} delivery(ies) at the college waiting for goods review`,
      link: '/goods-review',
      email: {
        subject: `Reminder: ${items.length} delivery(ies) waiting for goods review`,
        heading: 'Goods waiting for your review',
        intro: 'These deliveries passed the gate but the items have not been checked yet. The vendor cannot be paid until they are reviewed.',
        rows: items.map(({ s, waited }) => [s.shipment_number, `${s.wo.vendor.vendor_name} · ${s.wo.request.pr_number} · ${itemText(s.items)} · arrived ${waited} days ago`]),
        cta: { label: 'Review goods', url: `${FRONTEND_URL()}/goods-review` },
      },
    });
  }
  return out.list().length;
}

// ── Bills waiting (accountant) ───────────────────────────────
async function billReminders(now) {
  const accountants = await usersWithRole('Accountant');
  if (!accountants.length) return 0;
  const [toApprove, toPay] = await Promise.all([
    prisma.shipment.findMany({
      where: { status: 'reviewed', reviewed_at: { lte: new Date(now - BILL_APPROVE_DAYS * DAY) } },
      select: { shipment_id: true, shipment_number: true, invoice_number: true, reviewed_at: true, bill_returned_at: true, billable_amount: true, wo: { select: { vendor: { select: { vendor_name: true } } } } },
    }),
    prisma.shipment.findMany({
      where: { status: 'bill_approved', bill_approved_at: { lte: new Date(now - BILL_PAY_DAYS * DAY) } },
      select: { shipment_id: true, shipment_number: true, invoice_number: true, bill_approved_at: true, billable_amount: true, payments: { select: { amount: true } }, wo: { select: { vendor: { select: { vendor_name: true } } } } },
    }),
  ]);
  const rows = [];
  for (const s of toApprove) {
    // A bill sent back and corrected waits again from when it was sent back.
    const since = s.bill_returned_at && s.bill_returned_at > s.reviewed_at ? s.bill_returned_at : s.reviewed_at;
    if (daysSince(since, now) < BILL_APPROVE_DAYS) continue;
    if (!(await once('bill_approve_wait', `${s.shipment_id}:${iso(since)}`))) continue;
    rows.push([`Approve ${s.shipment_number}`, `${s.wo.vendor.vendor_name} · invoice ${s.invoice_number} · ${inr(s.billable_amount)} · waiting ${daysSince(since, now)} days`]);
  }
  for (const s of toPay) {
    const balance = Number(s.billable_amount || 0) - s.payments.reduce((t, p) => t + Number(p.amount), 0);
    if (balance <= 0.005) continue;
    if (!(await once('bill_pay_wait', `${s.shipment_id}:${iso(s.bill_approved_at)}`))) continue;
    rows.push([`Pay ${s.shipment_number}`, `${s.wo.vendor.vendor_name} · invoice ${s.invoice_number} · balance ${inr(balance)} · approved ${daysSince(s.bill_approved_at, now)} days ago`]);
  }
  if (!rows.length) return 0;
  notify(accountants, {
    type: 'reminder_bills',
    message: `${rows.length} bill(s) waiting for approval or payment`,
    link: '/billing',
    email: {
      subject: `Reminder: ${rows.length} bill(s) waiting`,
      heading: 'Bills waiting for you',
      intro: `Bills reviewed ${BILL_APPROVE_DAYS}+ days ago and not approved, or approved ${BILL_PAY_DAYS}+ days ago and not fully paid.`,
      rows,
      cta: { label: 'Open billing', url: `${FRONTEND_URL()}/billing` },
    },
  });
  return accountants.length;
}

// ── RFQ closing soon / closed ────────────────────────────────
async function rfqChecks(now = new Date()) {
  const prs = await prisma.purchaseRequest.findMany({
    where: {
      status: 'rfq_sent',
      rfq_closes_at: { gte: new Date(now - RFQ_CLOSED_LOOKBACK_DAYS * DAY), lte: new Date(now.getTime() + RFQ_SOON_HOURS * HOUR) },
    },
    include: {
      user: { select: { department: true } },
      items: { select: { quantity: true, product: { select: { name: true, unit: true } } } },
      vendor_rfqs: { include: { vendor: true } },
      quote_submissions: { select: { vendor_id: true, status: true, total_price: true } },
    },
  });
  let soon = 0;
  let closed = 0;
  for (const pr of prs) {
    const closes = pr.rfq_closes_at;
    if (closes > now) {
      if (!(await once('rfq_closing', `${pr.request_id}:${iso(closes)}`))) continue;
      const quoted = new Set(pr.quote_submissions.map((q) => q.vendor_id));
      const seen = new Set();
      for (const { vendor: v } of pr.vendor_rfqs) {
        if (quoted.has(v.vendor_id) || seen.has(v.vendor_id) || v.is_blacklisted) continue;
        seen.add(v.vendor_id);
        const invite = !v.user_id && v.invite_token && v.invite_expires_at && v.invite_expires_at > now;
        const url = invite ? `${FRONTEND_URL()}/vendor-invite/${v.invite_token}` : `${FRONTEND_URL()}/vendor-portal`;
        notify([{ user_id: v.user_id || undefined, email: v.email }], {
          type: 'rfq_closing',
          message: `Quotations for ${pr.pr_number} close ${when(closes)}`,
          link: '/vendor-portal',
          email: {
            subject: `Quotations close soon: ${pr.pr_number}`,
            heading: 'Quotations close within a day',
            intro: 'You were invited to quote and have not sent a quotation yet.',
            rows: [['Reference', pr.pr_number], ['Items', itemText(pr.items)], ['Quotes close', when(closes)]],
            cta: { label: invite ? 'Accept invite and quote' : 'Submit quotation', url },
          },
        });
        soon += 1;
      }
    } else {
      if (!(await once('rfq_closed', `${pr.request_id}:${iso(closes)}`))) continue;
      const open = pr.quote_submissions.filter((q) => q.status === 'pending');
      const lowest = open.length ? Math.min(...open.map((q) => Number(q.total_price))) : null;
      const invited = new Set(pr.vendor_rfqs.map((r) => r.vendor_id)).size;
      notify(await hodsFor(pr.department || pr.user?.department), {
        type: 'rfq_closed',
        message: open.length
          ? `${pr.pr_number}: quotations closed with ${open.length} quote(s). Pick a vendor.`
          : `${pr.pr_number}: quotations closed with no quotes. Extend the closing date or invite more vendors.`,
        link: `/quotations?id=${pr.request_id}`,
        email: {
          subject: open.length ? `Quotations closed: ${pr.pr_number} (${open.length} quote(s))` : `No quotes received: ${pr.pr_number}`,
          heading: open.length ? 'Quotations are in — pick a vendor' : 'No quotation was received',
          intro: open.length
            ? 'The closing date has passed. Compare the quotes and select one to issue the work order.'
            : 'The closing date passed without any quotation. You can set a new closing date and invite more vendors from the Quotations page.',
          rows: [
            ['Request', pr.pr_number],
            ['Items', itemText(pr.items)],
            ['Vendors invited', invited],
            ['Quotes received', open.length],
            ['Lowest quote', lowest == null ? null : inr(lowest)],
          ],
          cta: { label: open.length ? 'Compare quotes' : 'Extend or invite vendors', url: `${FRONTEND_URL()}/quotations?id=${pr.request_id}` },
        },
      });
      closed += 1;
    }
  }
  return { soon, closed };
}

async function runDailyReminders(now = new Date()) {
  const approvals = await approvalReminders(now);
  const reviews = await reviewReminders(now);
  const bills = await billReminders(now);
  return { approvals, reviews, bills };
}

module.exports = { runDailyReminders, rfqChecks };
