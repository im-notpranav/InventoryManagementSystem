// "My tasks": what the signed-in person has to do next, grouped, with counts and links.
//   GET /api/tasks → { groups: [{ key, title, hint, tone, count, link, items: [{ id, title, meta, link, at }] }] }
// Every role gets only its own work, scoped like the rest of the API.
const express = require('express');
const prisma = require('../../config/db');
const { requireAuth } = require('../../middleware/auth.middleware');
const { ok } = require('../../utils/response');
const { requestScope, deptWhere, WO_LEDGER_INCLUDE, quantityLedger } = require('../../utils/orderCycle');

const router = express.Router();
const SHOW = 5; // items listed per group; the count covers all of them
const DAY = 864e5;

const daysSince = (d) => Math.max(0, Math.floor((Date.now() - new Date(d).getTime()) / DAY));
const ago = (d) => {
  const n = daysSince(d);
  return n === 0 ? 'today' : n === 1 ? '1 day ago' : `${n} days ago`;
};
const endOfToday = () => { const d = new Date(); d.setHours(23, 59, 59, 999); return d; };

function group(key, title, list, { hint, tone = 'brand', link, item }) {
  return { key, title, hint, tone, count: list.length, link, items: list.slice(0, SHOW).map(item) };
}

// Shipment scope by role (department snapshot for HODs).
function shipScope(user) {
  if (user.role === 'Department User') return { wo: { request: { requested_by: user.user_id } } };
  if (user.role === 'Admin' && user.department) return { wo: { request: deptWhere(user.department) } };
  if (user.role === 'Vendor') return { wo: { vendor_id: user.vendor_id || -1 } };
  return {};
}

const SHIP_SELECT = {
  shipment_id: true, shipment_number: true, status: true, invoice_number: true, vehicle_number: true,
  expected_arrival: true, received_at: true, reviewed_at: true, bill_returned_at: true, bill_return_reason: true,
  created_at: true, billable_amount: true,
  wo: { select: { wo_id: true, wo_number: true, vendor: { select: { vendor_name: true } }, request: { select: { request_id: true, pr_number: true } } } },
};

async function hodTasks(user) {
  const scope = requestScope(user);
  const ship = shipScope(user);
  const [pending, rfq, blocked, received, returned, late] = await Promise.all([
    prisma.purchaseRequest.findMany({
      where: { ...scope, status: 'pending' },
      select: { request_id: true, pr_number: true, requested_at: true, requested_by: true, user: { select: { name: true } }, _count: { select: { items: true } } },
      orderBy: { requested_at: 'asc' },
    }),
    prisma.purchaseRequest.findMany({
      where: { ...scope, status: 'rfq_sent' },
      select: { request_id: true, pr_number: true, rfq_closes_at: true, _count: { select: { quote_submissions: true, vendor_rfqs: true } } },
      orderBy: { rfq_closes_at: 'asc' },
    }),
    prisma.shipment.findMany({ where: { ...ship, status: 'gate_blocked' }, select: SHIP_SELECT, orderBy: { updated_at: 'asc' } }),
    prisma.shipment.findMany({ where: { ...ship, status: 'received' }, select: SHIP_SELECT, orderBy: { received_at: 'asc' } }),
    prisma.shipment.findMany({ where: { ...ship, status: 'bill_returned' }, select: SHIP_SELECT, orderBy: { bill_returned_at: 'asc' } }),
    prisma.workOrder.findMany({
      where: { status: { in: ['issued', 'in_delivery'] }, delivery_deadline: { lt: new Date() }, ...(user.department ? { request: deptWhere(user.department) } : {}) },
      select: { wo_id: true, wo_number: true, delivery_deadline: true, vendor: { select: { vendor_name: true } } },
      orderBy: { delivery_deadline: 'asc' },
    }),
  ]);
  const now = new Date();
  const withQuotes = rfq.filter((r) => r._count.quote_submissions > 0);
  const noQuotes = rfq.filter((r) => r._count.quote_submissions === 0 && r.rfq_closes_at && r.rfq_closes_at <= now);

  return [
    group('approve', 'Requests to approve', pending, {
      hint: 'Approve or reject', tone: 'amber', link: '/purchase-requests?status=pending',
      item: (p) => ({
        id: p.request_id, title: p.pr_number, at: p.requested_at, link: `/purchase-requests?id=${p.request_id}`,
        meta: `${p.user?.name || '—'}${p.requested_by === user.user_id ? ' (your own request)' : ''} · ${p._count.items} item(s) · ${ago(p.requested_at)}`,
      }),
    }),
    group('pick_quote', 'Quotes to compare', withQuotes, {
      hint: 'Pick the winning vendor', tone: 'brand', link: '/quotations',
      item: (r) => ({
        id: r.request_id, title: r.pr_number, link: `/quotations?id=${r.request_id}`,
        meta: `${r._count.quote_submissions} of ${r._count.vendor_rfqs} vendor(s) quoted · ${r.rfq_closes_at && r.rfq_closes_at <= now ? 'RFQ closed' : `closes ${new Date(r.rfq_closes_at).toDateString()}`}`,
      }),
    }),
    group('no_quotes', 'RFQs closed with no quotes', noQuotes, {
      hint: 'Extend the date or invite more vendors', tone: 'red', link: '/quotations',
      item: (r) => ({ id: r.request_id, title: r.pr_number, link: `/quotations?id=${r.request_id}`, meta: `Closed ${ago(r.rfq_closes_at)}` }),
    }),
    group('gate_blocked', 'Deliveries blocked at the gate', blocked, {
      hint: 'Allow a retry or cancel', tone: 'red', link: '/work-orders',
      item: (s) => ({ id: s.shipment_id, title: s.shipment_number, link: '/work-orders', meta: `${s.wo.vendor.vendor_name} · ${s.vehicle_number || ''}` }),
    }),
    group('review', 'Goods waiting for review', received, {
      hint: 'Count and accept the goods', tone: 'amber', link: '/goods-review',
      item: (s) => ({ id: s.shipment_id, title: s.shipment_number, at: s.received_at, link: '/goods-review', meta: `${s.wo.vendor.vendor_name} · arrived ${ago(s.received_at)}` }),
    }),
    group('bill_returned', 'Bills sent back by accounts', returned, {
      hint: 'Resend with a note, or wait for the vendor', tone: 'amber', link: '/work-orders',
      item: (s) => ({ id: s.shipment_id, title: s.shipment_number, link: '/work-orders', meta: s.bill_return_reason || s.wo.vendor.vendor_name }),
    }),
    group('overdue', 'Overdue work orders', late, {
      hint: 'Extend the deadline or cancel what is left', tone: 'red', link: '/work-orders',
      item: (w) => ({ id: w.wo_id, title: w.wo_number, link: '/work-orders', meta: `${w.vendor.vendor_name} · due ${ago(w.delivery_deadline)}` }),
    }),
  ];
}

async function facultyTasks(user) {
  const ship = shipScope(user);
  const [rejected, received, waiting] = await Promise.all([
    prisma.purchaseRequest.findMany({
      where: { requested_by: user.user_id, status: 'rejected' },
      select: { request_id: true, pr_number: true, admin_remarks: true },
      orderBy: { requested_at: 'desc' },
    }),
    prisma.shipment.findMany({ where: { ...ship, status: 'received' }, select: SHIP_SELECT, orderBy: { received_at: 'asc' } }),
    prisma.purchaseRequest.findMany({
      where: { requested_by: user.user_id, status: 'pending' },
      select: { request_id: true, pr_number: true, requested_at: true },
      orderBy: { requested_at: 'asc' },
    }),
  ]);
  return [
    group('review', 'Goods to check', received, {
      hint: 'Your goods passed the gate. Count them and record what you accept.', tone: 'amber', link: '/goods-review',
      item: (s) => ({ id: s.shipment_id, title: s.shipment_number, link: '/goods-review', meta: `${s.wo.vendor.vendor_name} · arrived ${ago(s.received_at)}` }),
    }),
    group('fix_rejected', 'Rejected requests to fix', rejected, {
      hint: 'Correct and resubmit, or withdraw', tone: 'red', link: '/purchase-requests?status=rejected',
      item: (p) => ({ id: p.request_id, title: p.pr_number, link: `/purchase-requests?id=${p.request_id}`, meta: p.admin_remarks || 'See the HOD remarks' }),
    }),
    group('waiting', 'Waiting for HOD approval', waiting, {
      hint: 'Nothing to do yet', tone: 'slate', link: '/purchase-requests?status=pending',
      item: (p) => ({ id: p.request_id, title: p.pr_number, link: `/purchase-requests?id=${p.request_id}`, meta: `Sent ${ago(p.requested_at)}` }),
    }),
  ];
}

async function vendorTasks(user) {
  const vendorId = user.vendor_id || -1;
  const now = new Date();
  const [rfqs, wos, invoiced, returned] = await Promise.all([
    prisma.vendorRFQ.findMany({
      where: { vendor_id: vendorId, request: { status: 'rfq_sent', OR: [{ rfq_closes_at: null }, { rfq_closes_at: { gt: now } }] } },
      select: { request: { select: { request_id: true, pr_number: true, rfq_closes_at: true, quote_submissions: { where: { vendor_id: vendorId }, select: { submission_id: true } } } } },
    }),
    prisma.workOrder.findMany({ where: { vendor_id: vendorId, status: { in: ['issued', 'in_delivery'] } }, include: WO_LEDGER_INCLUDE }),
    prisma.shipment.findMany({ where: { wo: { vendor_id: vendorId }, status: 'invoiced' }, select: SHIP_SELECT }),
    prisma.shipment.findMany({ where: { wo: { vendor_id: vendorId }, status: 'bill_returned' }, select: SHIP_SELECT }),
  ]);
  const seen = new Set();
  const toQuote = rfqs.map((r) => r.request)
    .filter((r) => !r.quote_submissions.length && !seen.has(r.request_id) && seen.add(r.request_id));
  const toShip = wos.map((w) => ({ w, left: quantityLedger(w).reduce((t, l) => t + l.remaining, 0) })).filter((x) => x.left > 0);

  return [
    group('quote', 'RFQs to quote', toQuote, {
      hint: 'Send your price before the closing time', tone: 'brand', link: '/vendor-portal',
      item: (r) => ({ id: r.request_id, title: r.pr_number, link: '/vendor-portal', meta: r.rfq_closes_at ? `Closes ${new Date(r.rfq_closes_at).toLocaleString('en-IN')}` : 'Open' }),
    }),
    group('invoice', 'Work orders to deliver', toShip, {
      hint: 'Upload the invoice for the next delivery', tone: 'amber', link: '/vendor-portal',
      item: ({ w, left }) => ({ id: w.wo_id, title: w.wo_number, link: '/vendor-portal', meta: `${left} unit(s) still to send · due ${new Date(w.delivery_deadline).toDateString()}` }),
    }),
    group('dispatch', 'Invoices waiting for dispatch details', invoiced, {
      hint: 'Add the vehicle and get the gate pass', tone: 'amber', link: '/vendor-portal',
      item: (s) => ({ id: s.shipment_id, title: s.shipment_number, link: '/vendor-portal', meta: `Invoice ${s.invoice_number}` }),
    }),
    group('bill_returned', 'Invoices sent back', returned, {
      hint: 'Upload a corrected invoice', tone: 'red', link: '/vendor-portal',
      item: (s) => ({ id: s.shipment_id, title: s.invoice_number, link: '/vendor-portal', meta: s.bill_return_reason || s.shipment_number }),
    }),
  ];
}

async function accountantTasks() {
  const [toApprove, toPay] = await Promise.all([
    prisma.shipment.findMany({ where: { status: 'reviewed' }, select: SHIP_SELECT, orderBy: { reviewed_at: 'asc' } }),
    prisma.shipment.findMany({ where: { status: 'bill_approved' }, select: SHIP_SELECT, orderBy: { reviewed_at: 'asc' } }),
  ]);
  const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
  return [
    group('approve_bill', 'Bills to approve', toApprove, {
      hint: 'Check the order trail, then approve or send back', tone: 'amber', link: '/billing',
      item: (s) => ({ id: s.shipment_id, title: s.shipment_number, link: '/billing', meta: `${s.wo.vendor.vendor_name} · ${inr(s.billable_amount)} · waiting ${ago(s.reviewed_at)}` }),
    }),
    group('pay', 'Approved bills to pay', toPay, {
      hint: 'Record the payment (part payments allowed)', tone: 'brand', link: '/billing',
      item: (s) => ({ id: s.shipment_id, title: s.shipment_number, link: '/billing', meta: `${s.wo.vendor.vendor_name} · ${inr(s.billable_amount)}` }),
    }),
  ];
}

async function watchmanTasks() {
  const [expected, inside] = await Promise.all([
    prisma.shipment.findMany({
      where: { status: 'dispatched', OR: [{ expected_arrival: null }, { expected_arrival: { lte: endOfToday() } }] },
      select: SHIP_SELECT, orderBy: { expected_arrival: 'asc' },
    }),
    prisma.shipment.findMany({ where: { received_at: { not: null }, gate_out_at: null }, select: SHIP_SELECT, orderBy: { received_at: 'asc' } }),
  ]);
  return [
    group('expected', 'Trucks expected today', expected, {
      hint: 'Check the gate pass and the load', tone: 'brand', link: '/gate-entry',
      item: (s) => ({ id: s.shipment_id, title: s.vehicle_number || s.shipment_number, link: '/gate-entry', meta: s.wo.vendor.vendor_name }),
    }),
    group('inside', 'Vehicles inside the campus', inside, {
      hint: 'Record the exit when they leave', tone: 'amber', link: '/gate-entry',
      item: (s) => ({ id: s.shipment_id, title: s.vehicle_number || s.shipment_number, link: '/gate-entry', meta: `${s.wo.vendor.vendor_name} · in since ${new Date(s.received_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` }),
    }),
  ];
}

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const u = req.user;
    const groups = u.role === 'Admin' ? await hodTasks(u)
      : u.role === 'Department User' ? await facultyTasks(u)
        : u.role === 'Vendor' ? await vendorTasks(u)
          : u.role === 'Accountant' ? await accountantTasks()
            : u.role === 'Watchman' ? await watchmanTasks()
              : [];
    const open = groups.filter((g) => g.count > 0);
    const total = open.filter((g) => g.tone !== 'slate').reduce((t, g) => t + g.count, 0);
    return ok(res, { total, groups: open });
  } catch (err) { next(err); }
});

module.exports = router;
