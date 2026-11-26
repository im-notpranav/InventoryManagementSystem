// Work orders (v4).
// A work order is created when the HOD selects a quotation (see quotations.routes.js).
// Deliveries against it are Shipments (see shipments.routes.js).
// HOD actions on a late order: extend the deadline, or cancel the qty not yet sent.
const express = require('express');
const prisma = require('../../config/db');
const { requireAuth, requireRole } = require('../../middleware/auth.middleware');
const { ok, fail } = require('../../utils/response');
const {
  quantityLedger, unitPriceMap, canViewRequest, canManageRequest, syncOrderStatus, notify, hodsFor, FRONTEND_URL, WO_LEDGER_INCLUDE, deptWhere, requestDept,
} = require('../../utils/orderCycle');
const { isOverdue } = require('../../utils/lateOrders');

const { dateIn, text } = require('../../utils/validate');

const router = express.Router();

const INCLUDE = {
  vendor: { select: { vendor_id: true, vendor_name: true, company_name: true, email: true, phone: true, address: true } },
  creator: { select: { name: true, department: true } },
  submission: { select: { submission_id: true, quotation_file_url: true, total_price: true, expected_delivery: true, items: true } },
  request: {
    select: {
      request_id: true, pr_number: true, requested_by: true, required_date: true, status: true, department: true,
      user: { select: { user_id: true, name: true, department: true } },
      items: { include: { product: { select: { product_id: true, name: true, unit: true } } } },
    },
  },
  shipments: {
    include: {
      items: true,
      gate_checks: { orderBy: { checked_at: 'desc' } },
      // Instalments, so the vendor sees part payments and the balance.
      payments: { select: { payment_id: true, amount: true, paid_on: true, mode: true, ref: true }, orderBy: { paid_on: 'asc' } },
    },
    orderBy: { created_at: 'asc' },
  },
};

function scope(user) {
  // The watchman works from the gate routes only (work orders carry prices).
  if (user.role === 'Watchman') return { wo_id: -1 };
  if (user.role === 'Vendor') return { vendor_id: user.vendor_id || -1 };
  if (user.role === 'Department User') return { request: { requested_by: user.user_id } };
  if (user.role === 'Admin' && user.department) {
    return { request: deptWhere(user.department) };
  }
  return {};
}

function decorate(wo, user) {
  const prices = unitPriceMap(wo);
  const out = {
    ...wo,
    overdue: isOverdue(wo),
    ledger: quantityLedger(wo).map((l) => ({ ...l, unit_price: prices.get(l.request_item_id) })),
    shipments: (wo.shipments || []).map((s) => {
      const r2 = (n) => Math.round(n * 100) / 100;
      const paid = r2((s.payments || []).reduce((n, p) => n + Number(p.amount), 0));
      const billable = s.billable_amount != null ? Number(s.billable_amount) : null;
      return { ...s, paid_total: paid, balance: billable != null ? r2(Math.max(0, billable - paid)) : null };
    }),
  };
  // Vendors do not need requester details; gate codes are only for the vendor & HOD.
  if (user.role === 'Vendor') out.request = { ...out.request, user: undefined, requested_by: undefined };
  if (!['Vendor', 'Admin'].includes(user.role)) {
    out.shipments = out.shipments.map((s) => ({ ...s, gate_code: undefined }));
  }
  return out;
}

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const where = scope(req.user);
    if (req.query.status) where.status = { in: String(req.query.status).split(',').slice(0, 20) };
    const data = await prisma.workOrder.findMany({ where, include: INCLUDE, orderBy: { created_at: 'desc' } });
    return ok(res, data.map((wo) => decorate(wo, req.user)));
  } catch (err) { next(err); }
});

router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) return fail(res, 'Invalid work order ID', 400);
    const wo = await prisma.workOrder.findUnique({ where: { wo_id: id }, include: INCLUDE });
    if (!wo) return fail(res, 'Work order not found', 404);
    const allowed = req.user.role === 'Vendor'
      ? wo.vendor_id === req.user.vendor_id
      : canViewRequest(req.user, { ...wo.request, user: wo.request.user });
    if (!allowed) return fail(res, 'Access denied', 403);
    return ok(res, decorate(wo, req.user));
  } catch (err) { next(err); }
});

// Load a work order the HOD may manage, or answer with an error and return null.
async function loadForHod(req, res) {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) { fail(res, 'Invalid work order ID', 400); return null; }
  const wo = await prisma.workOrder.findUnique({ where: { wo_id: id }, include: { ...WO_LEDGER_INCLUDE, vendor: true } });
  if (!wo) { fail(res, 'Work order not found', 404); return null; }
  if (!canManageRequest(req.user, wo.request)) { fail(res, 'This work order belongs to another department', 403); return null; }
  if (wo.status === 'completed') { fail(res, 'This work order is already completed', 400); return null; }
  if (wo.status === 'cancelled') { fail(res, 'This work order was cancelled', 400); return null; }
  return wo;
}

const vendorRecipient = (wo) => [{ user_id: wo.vendor.user_id || undefined, email: wo.vendor.email }];

// ── Cancel a whole work order (HOD) / decline it (vendor) ────
// Only before any goods passed the gate; afterwards use cancel-remaining.
// Shipments not yet through the gate are cancelled. Then either:
//   next = 'requote': the request goes back to quote selection. The quotes that lost to this
//                     one are open again, so the HOD can pick another vendor or extend the RFQ.
//   next = 'close':   the request is closed (status cancelled).
const PAST_GATE = ['received', 'reviewed', 'bill_approved', 'bill_returned', 'paid'];
const NOT_YET_AT_GATE = ['invoiced', 'dispatched', 'gate_blocked'];

async function cancelWorkOrder(wo, { by, reason, next }) {
  const pastGate = () => Object.assign(new Error('Goods from this work order already passed the gate. Cancel the remaining quantity instead.'), { status: 400 });
  if (wo.shipments.some((s) => PAST_GATE.includes(s.status))) throw pastGate();
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT wo_id FROM "WorkOrder" WHERE wo_id = ${wo.wo_id} FOR UPDATE`;
    const shipments = await tx.$queryRaw`SELECT status FROM "Shipment" WHERE wo_id = ${wo.wo_id} FOR UPDATE`;
    if (shipments.some((s) => PAST_GATE.includes(s.status))) throw pastGate();
    const claimed = await tx.workOrder.updateMany({
      where: { wo_id: wo.wo_id, status: { notIn: ['completed', 'cancelled'] } },
      data: { status: 'cancelled', cancelled_at: now, cancelled_by: by, cancel_reason: reason },
    });
    if (!claimed.count) throw Object.assign(new Error('This work order was already closed'), { status: 409 });
    await tx.shipment.updateMany({ where: { wo_id: wo.wo_id, status: { in: NOT_YET_AT_GATE } }, data: { status: 'cancelled' } });
    await tx.vendorQuoteSubmission.update({
      where: { submission_id: wo.submission_id },
      data: { status: 'cancelled', admin_remarks: `${by === 'vendor' ? 'Declined by vendor' : 'Work order cancelled'}: ${reason}` },
    });
    if (next === 'requote') {
      await tx.vendorQuoteSubmission.updateMany({
        where: { request_id: wo.request_id, status: 'rejected', admin_remarks: 'Another quotation was selected' },
        data: { status: 'pending', admin_remarks: null, reviewed_at: null, reviewed_by: null },
      });
    }
    await tx.purchaseRequest.update({
      where: { request_id: wo.request_id },
      data: { status: next === 'requote' ? 'rfq_sent' : 'cancelled' },
    });
  });
  return prisma.vendorQuoteSubmission.count({ where: { request_id: wo.request_id, status: 'pending' } });
}

// body: { reason, next: 'requote' | 'close' }
router.post('/:id/cancel', requireAuth, requireRole('Admin'), async (req, res, next) => {
  try {
    const wo = await loadForHod(req, res);
    if (!wo) return;
    const reason = text(req.body.reason, 1000);
    if (!reason) return fail(res, 'Give a reason for cancelling', 400);
    const then = req.body.next === 'close' ? 'close' : 'requote';
    const open = await cancelWorkOrder(wo, { by: 'hod', reason, next: then });

    notify(vendorRecipient(wo), {
      type: 'wo_cancelled',
      message: `${wo.wo_number} was cancelled: ${reason}`,
      link: '/vendor-portal',
      email: {
        subject: `Work order cancelled: ${wo.wo_number}`,
        heading: 'Your work order was cancelled',
        intro: 'Please do not deliver against this work order. Any invoice or gate pass you created for it is cancelled.',
        rows: [['Work order', wo.wo_number], ['Reason', reason]],
      },
    });
    notify([wo.request.user], {
      type: 'wo_cancelled',
      message: then === 'requote'
        ? `${wo.request.pr_number}: ${wo.vendor.vendor_name}'s work order was cancelled. The HOD is choosing another vendor.`
        : `${wo.request.pr_number}: the work order was cancelled and the request closed (${reason})`,
      link: `/purchase-requests?id=${wo.request_id}`,
    });
    return ok(res, { open_quotes: open }, then === 'requote'
      ? `${wo.wo_number} cancelled. ${open ? `${open} other quote(s) are open again — pick one or extend the RFQ.` : 'No other quote is open — extend the RFQ or invite more vendors.'}`
      : `${wo.wo_number} cancelled and the request closed`);
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
});

// Vendor declines a work order it cannot deliver. body: { reason }
router.post('/:id/decline', requireAuth, requireRole('Vendor'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const wo = Number.isInteger(id) && await prisma.workOrder.findUnique({ where: { wo_id: id }, include: { ...WO_LEDGER_INCLUDE, vendor: true } });
    if (!wo || wo.vendor_id !== req.user.vendor_id) return fail(res, 'Work order not found', 404);
    if (['completed', 'cancelled'].includes(wo.status)) return fail(res, `This work order is already ${wo.status}`, 400);
    const reason = text(req.body.reason, 1000);
    if (!reason) return fail(res, 'Tell the department why you cannot deliver', 400);
    const open = await cancelWorkOrder(wo, { by: 'vendor', reason, next: 'requote' });

    notify(await hodsFor(requestDept(wo.request)), {
      type: 'wo_declined',
      message: `${wo.vendor.vendor_name} declined ${wo.wo_number}: ${reason}`,
      link: `/quotations?id=${wo.request_id}`,
      email: {
        subject: `Work order declined: ${wo.wo_number}`,
        heading: 'A vendor declined the work order',
        intro: open
          ? `The request is back at quote selection with ${open} other quote(s) open. Pick another vendor or extend the RFQ.`
          : 'The request is back at quote selection, but no other quote is open. Extend the RFQ or invite more vendors.',
        rows: [['Work order', wo.wo_number], ['Request', wo.request.pr_number], ['Vendor', wo.vendor.vendor_name], ['Reason', reason]],
        cta: { label: 'Open quotations', url: `${FRONTEND_URL()}/quotations?id=${wo.request_id}` },
      },
    });
    notify([wo.request.user], {
      type: 'wo_declined',
      message: `${wo.request.pr_number}: ${wo.vendor.vendor_name} could not deliver. The HOD is choosing another vendor.`,
      link: `/purchase-requests?id=${wo.request_id}`,
    });
    return ok(res, null, `${wo.wo_number} declined. The department has been told.`);
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
});

// ── POST /:id/extend — new delivery deadline ────────────────
// body: { deadline: ISO date, note? }
router.post('/:id/extend', requireAuth, requireRole('Admin'), async (req, res, next) => {
  try {
    const wo = await loadForHod(req, res);
    if (!wo) return;
    if (!req.body.deadline) return fail(res, 'Pick the new deadline', 400);
    const deadline = dateIn(req.body.deadline, { futureDays: 2 * 365 });
    if (!deadline) return fail(res, 'The new deadline must be between today and 2 years ahead', 400);
    const note = text(req.body.note, 1000) || null;

    const updated = await prisma.workOrder.update({
      where: { wo_id: wo.wo_id },
      data: {
        delivery_deadline: deadline,
        original_deadline: wo.original_deadline || wo.delivery_deadline,
        last_reminder: null,
        overdue_notified_at: null,
      },
    });
    notify(vendorRecipient(wo), {
      type: 'wo_extended',
      message: `${wo.wo_number}: new deadline ${deadline.toDateString()}`,
      link: '/vendor-portal',
      email: {
        subject: `New deadline: ${wo.wo_number}`,
        heading: 'Your delivery deadline was extended',
        rows: [['Work order', wo.wo_number], ['New deadline', deadline.toDateString()], ['Note', note]],
        cta: { label: 'Open vendor portal', url: `${FRONTEND_URL()}/vendor-portal` },
      },
    });
    return ok(res, updated, `Deadline moved to ${deadline.toDateString()}`);
  } catch (err) { next(err); }
});

// ── POST /:id/cancel-remaining — stop waiting for unsent qty ─
// Goods already invoiced / on the way / under review are not touched.
// body: { reason }
router.post('/:id/cancel-remaining', requireAuth, requireRole('Admin'), async (req, res, next) => {
  try {
    const wo = await loadForHod(req, res);
    if (!wo) return;
    const reason = text(req.body.reason, 1000);
    if (!reason) return fail(res, 'Give a reason for cancelling', 400);
    let open = [];

    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT wo_id FROM "WorkOrder" WHERE wo_id = ${wo.wo_id} FOR UPDATE`;
      const fresh = await tx.workOrder.findUnique({ where: { wo_id: wo.wo_id }, include: WO_LEDGER_INCLUDE });
      open = quantityLedger(fresh).filter((l) => l.remaining > 0);
      if (!open.length) throw Object.assign(new Error('Nothing is left to cancel; the rest is already sent'), { status: 400 });
      for (const l of open) {
        await tx.purchaseRequestItem.update({
          where: { item_id: l.request_item_id },
          data: { qty_cancelled: { increment: l.remaining } },
        });
      }
      return syncOrderStatus(tx, wo.wo_id);
    });

    const text = open.map((l) => `${l.product?.name || 'Item'} × ${l.remaining}`).join(', ');
    notify(vendorRecipient(wo), {
      type: 'wo_cancelled_qty',
      message: `${wo.wo_number}: remaining quantity cancelled (${text})`,
      link: '/vendor-portal',
      email: {
        subject: `Quantity cancelled: ${wo.wo_number}`,
        heading: 'Part of your work order was cancelled',
        intro: 'Do not send these items. Deliveries already invoiced are not affected.',
        rows: [['Work order', wo.wo_number], ['Cancelled', text], ['Reason', reason]],
      },
    });
    notify([wo.request.user], {
      type: 'wo_cancelled_qty',
      message: `${wo.request.pr_number}: ${text} cancelled on ${wo.wo_number} (${reason})`,
    });
    return ok(res, result, `Cancelled ${text}`);
  } catch (err) { next(err); }
});

module.exports = router;
