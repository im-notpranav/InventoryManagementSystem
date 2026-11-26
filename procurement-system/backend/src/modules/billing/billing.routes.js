// Billing (v4) — per delivery, after goods review.
//   Accountant: reviewed → check the order trail → approve → record payment(s) → paid
//   A bill can be paid in instalments; it becomes 'paid' once payments reach the billable amount.
//   GET /:id/trail shows every stage of the order (request → approval → RFQ → quote →
//   work order → invoice → dispatch → gate → review → payments) so the accountant can
//   verify all of them before approving.
const express = require('express');
const prisma = require('../../config/db');
const { requireAuth, requireRole } = require('../../middleware/auth.middleware');
const { ok, fail } = require('../../utils/response');
const { FRONTEND_URL, hodsFor, notify, sameDept, requestDept, deptWhere } = require('../../utils/orderCycle');

const { MAX_UNIT_PRICE, moneyIn, dateIn, text } = require('../../utils/validate');

const router = express.Router();

// bill_returned: sent back to the vendor / HOD with a reason; comes back as 'reviewed' once fixed.
const BILLING_STATES = ['reviewed', 'bill_returned', 'bill_approved', 'paid'];
const PAYMENT_MODES = ['NEFT', 'RTGS', 'IMPS', 'UPI', 'Cheque', 'Cash', 'Other'];

const INCLUDE = {
  wo: {
    select: {
      wo_id: true, wo_number: true, agreed_price: true, terms: true,
      vendor: { select: { vendor_id: true, vendor_name: true, email: true, user_id: true } },
      submission: { select: { quotation_file_url: true, total_price: true } },
      request: {
        select: {
          request_id: true, pr_number: true, letter_url: true, department: true, requested_by: true,
          user: { select: { name: true, department: true } },
          approval_logs: { where: { action: 'approved' }, select: { approver_id: true } },
        },
      },
    },
  },
  items: { include: { request_item: { include: { product: { select: { name: true, unit: true } } } } } },
  gate_checks: { include: { checker: { select: { name: true } } }, orderBy: { checked_at: 'desc' } },
  payments: { include: { payer: { select: { name: true } } }, orderBy: { paid_on: 'asc' } },
  reviewer: { select: { name: true } },
  approver: { select: { name: true } },
  payer: { select: { name: true } },
};

const parseId = (v) => {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const round2 = (n) => Math.round(n * 100) / 100;
const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

// paid_total / balance from the instalments.
function withTotals(s) {
  const paid = round2((s.payments || []).reduce((t, p) => t + Number(p.amount), 0));
  const due = Number(s.billable_amount || 0);
  const pr = s.wo?.request;
  const selfApproved = Boolean(pr?.approval_logs?.some((l) => l.approver_id === pr.requested_by));
  return { ...s, gate_code: undefined, paid_total: paid, balance: round2(Math.max(0, due - paid)), self_approved: selfApproved };
}

function inScope(user, department) {
  if (user.role === 'Admin' && user.department) return sameDept(user.department, department);
  return true;
}

// ── GET / — bills (Accountant: all, HOD: own department, read only) ──
router.get('/', requireAuth, requireRole('Accountant', 'Admin'), async (req, res, next) => {
  try {
    const wanted = req.query.status ? String(req.query.status).split(',').filter((s) => BILLING_STATES.includes(s)) : BILLING_STATES;
    const where = { status: { in: wanted.length ? wanted : BILLING_STATES } };
    if (req.user.role === 'Admin' && req.user.department) {
      where.wo = { request: deptWhere(req.user.department) };
    }
    const data = await prisma.shipment.findMany({ where, include: INCLUDE, orderBy: { reviewed_at: 'asc' } });
    return ok(res, data.map(withTotals));
  } catch (err) { next(err); }
});

// ── GET /:id/trail — every stage of the order behind this bill ──
router.get('/:id/trail', requireAuth, requireRole('Accountant', 'Admin'), async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const sh = id && await prisma.shipment.findUnique({
      where: { shipment_id: id },
      include: {
        items: { include: { request_item: { include: { product: { select: { name: true, unit: true } } } } } },
        gate_checks: { include: { checker: { select: { name: true } } }, orderBy: { checked_at: 'asc' } },
        payments: { include: { payer: { select: { name: true } } }, orderBy: { paid_on: 'asc' } },
        reviewer: { select: { name: true } },
        approver: { select: { name: true } },
        wo: {
          include: {
            vendor: { select: { vendor_name: true, email: true } },
            creator: { select: { name: true } },
            submission: { select: { submission_id: true, total_price: true, quotation_file_url: true, submitted_at: true } },
            request: {
              include: {
                user: { select: { name: true, department: true } },
                approval_logs: { include: { approver: { select: { name: true } } }, orderBy: { acted_at: 'asc' } },
                vendor_rfqs: { select: { vendor_id: true, sent_at: true } },
                quote_submissions: { select: { submission_id: true, total_price: true } },
              },
            },
          },
        },
      },
    });
    if (!sh) return fail(res, 'Bill not found', 404);
    const pr = sh.wo.request;
    if (!inScope(req.user, requestDept(pr))) return fail(res, 'This bill belongs to another department', 403);

    const approval = pr.approval_logs.filter((l) => l.action === 'approved').pop();
    const quotes = pr.quote_submissions;
    const lowest = quotes.length ? Math.min(...quotes.map((q) => Number(q.total_price))) : null;
    const chosen = Number(sh.wo.submission?.total_price ?? sh.wo.agreed_price);
    const lastGate = sh.gate_checks[sh.gate_checks.length - 1];
    const shipped = sh.items.reduce((t, i) => t + i.qty_shipped, 0);
    const accepted = sh.items.reduce((t, i) => t + (i.qty_accepted || 0), 0);
    const totals = withTotals(sh);
    const rfqSent = pr.vendor_rfqs.map((r) => r.sent_at).sort((a, b) => a - b)[0] || null;

    // ok: true = passed, false = missing/failed, 'warn' = passed with something to look at,
    // null = not reached yet (billing steps).
    const stages = [
      {
        key: 'request', label: 'Purchase request raised', at: pr.requested_at, by: pr.user?.name,
        ok: pr.letter_url ? true : 'warn',
        detail: `${pr.pr_number} · ${pr.user?.department || '—'}${pr.letter_url ? " · principal's letter attached" : ' · legacy request, no letter'}`,
        doc: pr.letter_url,
      },
      {
        key: 'approval', label: 'Approved by HOD', at: approval?.acted_at, by: approval?.approver?.name,
        ok: !approval ? false : approval.approver_id === pr.requested_by ? 'warn' : true,
        detail: !approval ? 'No approval found'
          : approval.approver_id === pr.requested_by
            ? `Self-approved: the requester approved their own request${approval.comments ? ` · ${approval.comments}` : ''}`
            : (approval.comments || 'Approved'),
        self_approved: Boolean(approval && approval.approver_id === pr.requested_by),
      },
      {
        key: 'rfq', label: 'RFQ sent to vendors', at: rfqSent,
        ok: pr.vendor_rfqs.length > 0 ? true : 'warn',
        detail: `${pr.vendor_rfqs.length} vendor(s) invited · ${quotes.length} quote(s) received`,
      },
      {
        key: 'quote', label: 'Quotation selected', at: sh.wo.submission?.submitted_at, by: sh.wo.vendor.vendor_name,
        ok: lowest == null || chosen <= lowest ? true : 'warn',
        detail: `${inr(chosen)}${lowest != null && chosen > lowest ? ` · not the lowest (lowest ${inr(lowest)})` : quotes.length > 1 ? ' · lowest quote' : ''}`,
        doc: sh.wo.submission?.quotation_file_url,
      },
      {
        // The work order amount must equal the selected quote; flag any difference.
        key: 'wo', label: 'Work order issued', at: sh.wo.created_at, by: sh.wo.creator?.name,
        ok: Math.abs(chosen - Number(sh.wo.agreed_price)) > 0.5 ? 'warn' : true,
        detail: `${sh.wo.wo_number} · ${inr(sh.wo.agreed_price)} · deliver by ${new Date(sh.wo.delivery_deadline).toDateString()}${Math.abs(chosen - Number(sh.wo.agreed_price)) > 0.5 ? ` · differs from the quote (${inr(chosen)})` : ''}`,
      },
      {
        key: 'invoice', label: 'Vendor invoice received', at: sh.invoiced_at, by: sh.wo.vendor.vendor_name,
        ok: Boolean(sh.invoice_url), detail: `${sh.invoice_number} · ${inr(sh.invoice_amount)}`, doc: sh.invoice_url,
      },
      {
        key: 'dispatch', label: 'Dispatched', at: sh.dispatched_at,
        ok: Boolean(sh.dispatched_at), detail: sh.vehicle_number ? `Vehicle ${sh.vehicle_number} · ${sh.num_packages} package(s)` : 'No dispatch details',
      },
      {
        key: 'gate', label: 'Passed the gate', at: lastGate?.checked_at, by: lastGate?.checker?.name,
        ok: lastGate?.result === 'match' ? (sh.gate_checks.length > 1 ? 'warn' : true) : false,
        detail: lastGate
          ? `${lastGate.result === 'match' ? 'Matched' : `Mismatch: ${lastGate.reason}`}${sh.gate_checks.length > 1 ? ` · ${sh.gate_checks.length} checks (earlier mismatch)` : ''}`
          : 'No gate check',
      },
      {
        key: 'review', label: 'Goods reviewed', at: sh.reviewed_at, by: sh.reviewer?.name,
        ok: sh.reviewed_at ? (accepted < shipped ? 'warn' : true) : false,
        detail: sh.reviewed_at ? `${accepted} of ${shipped} accepted · billable ${inr(sh.billable_amount)}${sh.review_remarks ? ` · ${sh.review_remarks}` : ''}` : 'Not reviewed',
      },
      {
        key: 'billing', label: 'Bill approved', at: sh.bill_approved_at, by: sh.approver?.name,
        ok: sh.bill_approved_at ? true : sh.status === 'bill_returned' ? false : null,
        detail: sh.bill_approved_at
          ? (sh.accountant_remarks || 'Approved')
          : sh.status === 'bill_returned'
            ? `Sent back${sh.bill_returned_at ? ` on ${new Date(sh.bill_returned_at).toDateString()}` : ''}: ${sh.bill_return_reason || ''} · waiting for a corrected invoice`
            : `Waiting for your approval${sh.bill_return_reason ? ` · was sent back earlier: ${sh.bill_return_reason}` : ''}`,
      },
      {
        key: 'payment', label: 'Paid', at: sh.payments[sh.payments.length - 1]?.paid_on,
        ok: sh.status === 'paid' ? true : sh.payments.length ? 'warn' : null,
        detail: sh.payments.length ? `${inr(totals.paid_total)} paid in ${sh.payments.length} payment(s) · balance ${inr(totals.balance)}` : 'No payment yet',
      },
    ];
    const blocking = stages.filter((s) => s.ok === false);

    return ok(res, {
      shipment_id: sh.shipment_id,
      shipment_number: sh.shipment_number,
      status: sh.status,
      billable_amount: sh.billable_amount,
      paid_total: totals.paid_total,
      balance: totals.balance,
      stages,
      all_clear: blocking.length === 0,
      payments: sh.payments,
    });
  } catch (err) { next(err); }
});

// ── POST /:id/approve ────────────────────────────────────────
router.post('/:id/approve', requireAuth, requireRole('Accountant'), async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const sh = id && await prisma.shipment.findUnique({ where: { shipment_id: id } });
    if (!sh) return fail(res, 'Bill not found', 404);
    if (sh.status !== 'reviewed') return fail(res, `Bill is ${sh.status}; only reviewed deliveries can be approved`, 400);
    if (!sh.invoice_url) return fail(res, 'Vendor invoice is missing', 400);

    const moved = await prisma.shipment.updateMany({
      where: { shipment_id: id, status: 'reviewed' },
      data: {
        status: 'bill_approved',
        bill_approved_by: req.user.user_id,
        bill_approved_at: new Date(),
        accountant_remarks: text(req.body.remarks, 1000) || null,
      },
    });
    if (!moved.count) return fail(res, 'This bill was already approved or sent back', 409);
    const updated = await prisma.shipment.findUnique({ where: { shipment_id: id }, include: INCLUDE });
    return ok(res, withTotals(updated), 'Bill approved');
  } catch (err) { next(err); }
});

// ── POST /:id/return — send a bill back with a reason ───────
// For a reviewed bill, or an approved one with no payment yet (approved by mistake).
// The vendor can upload a corrected invoice, or the HOD can resend it with a note;
// either puts it back to 'reviewed'. body: { reason }
router.post('/:id/return', requireAuth, requireRole('Accountant'), async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const sh = id && await prisma.shipment.findUnique({ where: { shipment_id: id }, include: INCLUDE });
    if (!sh) return fail(res, 'Bill not found', 404);
    const reason = text(req.body.reason, 1000);
    if (!reason) return fail(res, 'Say what is wrong so it can be fixed', 400);
    const unpaidApproved = sh.status === 'bill_approved' && sh.payments.length === 0;
    if (sh.status !== 'reviewed' && !unpaidApproved) {
      return fail(res, sh.payments.length ? 'A payment was already recorded on this bill; it cannot be sent back' : `A ${sh.status} bill cannot be sent back`, 400);
    }

    const updated = await prisma.$transaction(async (tx) => {
      // Lock the bill: a payment being recorded at the same moment either lands first
      // (then the bill cannot be sent back) or waits and finds it returned.
      const locked = await tx.$queryRaw`SELECT status FROM "Shipment" WHERE shipment_id = ${id} FOR UPDATE`;
      const paidCount = await tx.payment.count({ where: { shipment_id: id } });
      const st = locked[0]?.status;
      if (paidCount > 0) throw Object.assign(new Error('A payment was already recorded on this bill; it cannot be sent back'), { status: 409 });
      if (st !== 'reviewed' && st !== 'bill_approved') throw Object.assign(new Error(`A ${st} bill cannot be sent back`), { status: 409 });
      return tx.shipment.update({
        where: { shipment_id: id },
        data: {
          status: 'bill_returned', bill_returned_at: new Date(), bill_return_reason: reason,
          bill_approved_by: null, bill_approved_at: null, accountant_remarks: null,
        },
        include: INCLUDE,
      });
    });

    const v = sh.wo.vendor;
    notify([{ user_id: v.user_id || undefined, email: v.email }], {
      type: 'bill_returned',
      message: `Invoice ${sh.invoice_number} (${sh.shipment_number}) was sent back: ${reason}`,
      link: '/vendor-portal',
      email: {
        subject: `Invoice sent back: ${sh.invoice_number}`,
        heading: 'Your invoice needs a correction',
        intro: 'The accounts office could not approve this invoice. Upload a corrected invoice in the vendor portal so it can be paid.',
        rows: [['Invoice', sh.invoice_number], ['Delivery', sh.shipment_number], ['Work order', sh.wo.wo_number], ['Reason', reason]],
        cta: { label: 'Upload corrected invoice', url: `${FRONTEND_URL()}/vendor-portal` },
      },
    });
    notify(await hodsFor(requestDept(sh.wo.request)), {
      type: 'bill_returned',
      message: `Bill ${sh.shipment_number} (${v.vendor_name}) was sent back by the accountant: ${reason}`,
      link: '/work-orders',
    });
    return ok(res, withTotals(updated), 'Bill sent back. The vendor and the HOD were told.');
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
});

// ── POST /:id/pay — record a payment (full or part) ─────────
// body: { amount?, payment_date, payment_mode, payment_ref }   amount defaults to the balance
router.post('/:id/pay', requireAuth, requireRole('Accountant'), async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const sh = id && await prisma.shipment.findUnique({ where: { shipment_id: id }, include: INCLUDE });
    if (!sh) return fail(res, 'Bill not found', 404);
    if (sh.status !== 'bill_approved') return fail(res, 'Approve the bill before recording payment', 400);

    const { balance } = withTotals(sh);
    if (balance <= 0) return fail(res, 'This bill is already fully paid', 400);
    const amount = req.body.amount == null || req.body.amount === '' ? balance : moneyIn(req.body.amount, MAX_UNIT_PRICE * 100);
    if (amount == null) return fail(res, 'Enter an amount greater than 0 with at most 2 decimals', 400);
    if (amount > balance + 0.005) return fail(res, `Amount is more than the balance (${inr(balance)})`, 400);

    if (!req.body.payment_date) return fail(res, 'Payment date is required', 400);
    const date = dateIn(req.body.payment_date, { pastDays: 365, futureDays: 0 });
    if (!date || date > new Date()) return fail(res, 'Payment date must be within the last year and not in the future', 400);
    const mode = text(req.body.payment_mode, 20);
    if (!PAYMENT_MODES.includes(mode)) return fail(res, `Payment mode must be one of: ${PAYMENT_MODES.join(', ')}`, 400);
    const ref = text(req.body.payment_ref, 100);
    if (mode !== 'Cash' && !ref) return fail(res, 'Transaction / cheque reference is required', 400);

    const updated = await prisma.$transaction(async (tx) => {
      // Lock the bill row, then re-check the balance from the payments saved so far.
      // A second submit (double click, second tab) waits here and then sees the first
      // payment, so a bill can never be paid more than its amount.
      const locked = await tx.$queryRaw`
        SELECT shipment_id FROM "Shipment"
        WHERE shipment_id = ${id} AND status = 'bill_approved'
        FOR UPDATE`;
      if (!locked.length) throw Object.assign(new Error('This bill is no longer waiting for payment'), { status: 409 });
      const agg = await tx.payment.aggregate({ where: { shipment_id: id }, _sum: { amount: true } });
      const paidNow = round2(Number(agg._sum.amount || 0));
      const balanceNow = round2(Math.max(0, Number(sh.billable_amount || 0) - paidNow));
      if (amount > balanceNow + 0.005) {
        throw Object.assign(new Error(`Another payment was just recorded. The balance is now ${inr(balanceNow)}`), { status: 409 });
      }
      const fullyPaid = round2(paidNow + amount) >= round2(Number(sh.billable_amount || 0)) - 0.005;

      await tx.payment.create({
        data: { shipment_id: id, amount, paid_on: date, mode, ref: ref || null, paid_by: req.user.user_id },
      });
      // The shipment keeps the latest payment's details; 'paid' once the balance is cleared.
      return tx.shipment.update({
        where: { shipment_id: id },
        data: {
          ...(fullyPaid ? { status: 'paid' } : {}),
          paid_by: req.user.user_id, payment_date: date, payment_mode: mode, payment_ref: ref || null,
        },
        include: INCLUDE,
      });
    });
    const after = withTotals(updated);
    const fullyPaid = updated.status === 'paid';

    const v = sh.wo.vendor;
    notify([{ user_id: v.user_id || undefined, email: v.email }], {
      type: 'bill_paid',
      message: fullyPaid
        ? `Payment ${inr(amount)} released for ${sh.shipment_number} (fully paid)`
        : `Part payment ${inr(amount)} released for ${sh.shipment_number}, balance ${inr(after.balance)}`,
      email: {
        subject: `${fullyPaid ? 'Payment released' : 'Part payment released'}: ${sh.invoice_number}`,
        heading: fullyPaid ? 'Payment released' : 'Part payment released',
        rows: [
          ['Invoice', sh.invoice_number], ['Delivery', sh.shipment_number], ['Amount', inr(amount)],
          ['Paid so far', inr(after.paid_total)], ['Balance', fullyPaid ? null : inr(after.balance)],
          ['Mode', mode], ['Reference', ref], ['Date', date.toDateString()],
        ],
        cta: { label: 'Open vendor portal', url: `${FRONTEND_URL()}/vendor-portal` },
      },
    });
    notify(await hodsFor(requestDept(sh.wo.request)), {
      type: 'bill_paid',
      message: `${sh.shipment_number}: ${inr(amount)} paid${fullyPaid ? ' (fully paid)' : `, balance ${inr(after.balance)}`}`,
    });

    return ok(res, after, fullyPaid ? 'Payment recorded — bill fully paid' : `Part payment recorded — balance ${inr(after.balance)}`);
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
});

// ── GET /summary — accountant dashboard ─────────────────────
// Waiting approval, approved but unpaid (with ageing), paid this month vs last,
// balances by vendor, payment modes this month, latest payments.
// HOD with a department: own department only.
router.get('/summary', requireAuth, requireRole('Accountant', 'Admin'), async (req, res, next) => {
  try {
    const dept = req.user.role === 'Admin' && req.user.department ? { wo: { request: deptWhere(req.user.department) } } : {};
    const bills = await prisma.shipment.findMany({
      where: { status: { in: BILLING_STATES }, ...dept },
      include: INCLUDE,
    });
    const rows = bills.map(withTotals);
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const sum = (list, key) => round2(list.reduce((t, r) => t + Number(r[key] || 0), 0));

    const toApprove = rows.filter((r) => r.status === 'reviewed');
    const returned = rows.filter((r) => r.status === 'bill_returned');
    const unpaid = rows.filter((r) => r.status === 'bill_approved');
    const buckets = [
      { label: '0–15 days', max: 15 }, { label: '16–30 days', max: 30 },
      { label: '31–60 days', max: 60 }, { label: 'Over 60 days', max: Infinity },
    ].map((b) => ({ ...b, count: 0, amount: 0 }));
    for (const r of unpaid) {
      const age = Math.floor((now - new Date(r.bill_approved_at || r.reviewed_at || r.created_at)) / 864e5);
      const b = buckets.find((x) => age <= x.max);
      b.count += 1;
      b.amount = round2(b.amount + r.balance);
    }

    const byVendor = new Map();
    for (const r of unpaid) {
      const name = r.wo.vendor.vendor_name;
      const v = byVendor.get(name) || { vendor: name, bills: 0, balance: 0 };
      v.bills += 1;
      v.balance = round2(v.balance + r.balance);
      byVendor.set(name, v);
    }

    const payments = await prisma.payment.findMany({
      where: { paid_on: { gte: lastMonthStart }, shipment: dept },
      include: { payer: { select: { name: true } }, shipment: { select: { shipment_number: true, invoice_number: true, wo: { select: { vendor: { select: { vendor_name: true } } } } } } },
      orderBy: { paid_on: 'desc' },
    });
    const thisMonth = payments.filter((p) => p.paid_on >= monthStart);
    const lastMonth = payments.filter((p) => p.paid_on < monthStart);
    const modes = {};
    for (const p of thisMonth) modes[p.mode] = round2((modes[p.mode] || 0) + Number(p.amount));

    return ok(res, {
      to_approve: { count: toApprove.length, amount: sum(toApprove, 'billable_amount'), self_approved: toApprove.filter((r) => r.self_approved).length },
      returned: { count: returned.length },
      unpaid: { count: unpaid.length, balance: sum(unpaid, 'balance'), part_paid: unpaid.filter((r) => r.paid_total > 0).length },
      paid_this_month: { count: thisMonth.length, amount: sum(thisMonth, 'amount') },
      paid_last_month: { count: lastMonth.length, amount: sum(lastMonth, 'amount') },
      ageing: buckets.map(({ label, count, amount }) => ({ label, count, amount })),
      by_vendor: [...byVendor.values()].sort((a, b) => b.balance - a.balance).slice(0, 8),
      modes: Object.entries(modes).map(([mode, amount]) => ({ mode, amount })).sort((a, b) => b.amount - a.amount),
      recent_payments: thisMonth.slice(0, 8).map((p) => ({
        payment_id: p.payment_id, amount: Number(p.amount), paid_on: p.paid_on, mode: p.mode, ref: p.ref,
        by: p.payer?.name, shipment_number: p.shipment.shipment_number, invoice_number: p.shipment.invoice_number,
        vendor: p.shipment.wo.vendor.vendor_name,
      })),
    });
  } catch (err) { next(err); }
});

module.exports = router;
