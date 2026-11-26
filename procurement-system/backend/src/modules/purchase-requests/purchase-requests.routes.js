// Purchase requests (v3)
//   faculty: create with principal letter → HOD (same department): approve / reject
//   HOD: send RFQ to registered vendors and/or any email (invite) with a closing date
const express = require('express');
const prisma = require('../../config/db');
const { requireAuth, requireRole } = require('../../middleware/auth.middleware');
const upload = require('../../utils/fileUpload');
const { ok, fail } = require('../../utils/response');
const { generatePRNumber } = require('../../utils/generateNumbers');
const {
  FRONTEND_URL, requestScope, canManageRequest, canViewRequest,
  hodsFor, notify, newInviteToken,
} = require('../../utils/orderCycle');

const { MAX_QTY, intIn, dateIn, text } = require('../../utils/validate');

const router = express.Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITE_DAYS = 30;
const MAX_ITEMS = 100;
const MAX_RFQ_RECIPIENTS = 50;

// An HOD (or the super admin) who raised a request and approved it themselves. Allowed,
// but flagged in the request, the billing trail and the reports.
const selfApproved = (pr) => (pr.approval_logs || []).some((l) => l.action === 'approved' && l.approver_id === pr.requested_by);

const LIST_INCLUDE = {
  user: { select: { user_id: true, name: true, email: true, department: true } },
  items: { include: { product: { select: { product_id: true, name: true, sku: true, unit: true } } } },
  approval_logs: { include: { approver: { select: { name: true } } }, orderBy: { acted_at: 'asc' } },
  _count: { select: { vendor_rfqs: true, quote_submissions: true } },
};

const DETAIL_INCLUDE = {
  ...LIST_INCLUDE,
  vendor_rfqs: {
    include: { vendor: { select: { vendor_id: true, vendor_name: true, email: true, status: true } } },
    orderBy: { sent_at: 'asc' },
  },
  quote_submissions: {
    include: {
      vendor: { select: { vendor_id: true, vendor_name: true, email: true } },
      items: true,
    },
    orderBy: { total_price: 'asc' },
  },
  // Newest first: after a cancelled / declined work order, [0] is the current one.
  work_orders: {
    include: {
      vendor: { select: { vendor_id: true, vendor_name: true, email: true } },
      shipments: { include: { items: true, gate_checks: { orderBy: { checked_at: 'desc' } } }, orderBy: { created_at: 'asc' } },
    },
    orderBy: { created_at: 'desc' },
  },
};

const parseId = (v) => {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};

const parseJson = (raw, fallback) => {
  if (Array.isArray(raw)) return raw;
  try { return JSON.parse(raw); } catch { return fallback; }
};

async function loadForManage(req, res) {
  const id = parseId(req.params.id);
  if (!id) { fail(res, 'Invalid request ID', 400); return null; }
  const pr = await prisma.purchaseRequest.findUnique({
    where: { request_id: id },
    include: { user: true, items: { include: { product: true } } },
  });
  if (!pr) { fail(res, 'Purchase request not found', 404); return null; }
  if (!canManageRequest(req.user, pr)) { fail(res, 'This request belongs to another department', 403); return null; }
  return pr;
}

// ── GET / — list (faculty: own, HOD: own department, accountant: all) ──
// Vendors and the watchman never list requests: they see their own RFQs / deliveries elsewhere.
router.get('/', requireAuth, requireRole('Department User', 'Admin', 'Accountant'), async (req, res, next) => {
  try {
    const where = { ...requestScope(req.user) };
    if (req.query.status) where.status = { in: String(req.query.status).split(',').slice(0, 20) };
    const data = await prisma.purchaseRequest.findMany({
      where, include: LIST_INCLUDE, orderBy: { requested_at: 'desc' },
    });
    return ok(res, data.map((pr) => ({ ...pr, self_approved: selfApproved(pr) })));
  } catch (err) { next(err); }
});

// ── GET /:id — full order trail ──────────────────────────────
router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return fail(res, 'Invalid request ID', 400);
    const pr = await prisma.purchaseRequest.findUnique({ where: { request_id: id }, include: DETAIL_INCLUDE });
    if (!pr) return fail(res, 'Purchase request not found', 404);
    if (!canViewRequest(req.user, pr)) return fail(res, 'Access denied', 403);
    pr.self_approved = selfApproved(pr);
    // Faculty sees only the chosen vendor: no competing quotes, no invited-vendor list, no prices.
    if (req.user.role === 'Department User') {
      pr.vendor_rfqs = [];
      pr.quote_submissions = [];
      for (const wo of pr.work_orders || []) delete wo.agreed_price;
    }
    return ok(res, pr);
  } catch (err) { next(err); }
});

// Validates items + required-by date from the form. Returns { items, requiredDate } or { error }.
function readRequestForm(body) {
  const items = parseJson(body.items, null);
  if (!Array.isArray(items) || items.length === 0) return { error: 'Add at least one item' };
  if (items.length > MAX_ITEMS) return { error: `A request can hold at most ${MAX_ITEMS} items` };

  if (!body.required_date) return { error: 'Required-by date is required' };
  const requiredDate = dateIn(body.required_date, { futureDays: 3 * 365 });
  if (!requiredDate) return { error: 'Required-by date must be between today and 3 years ahead' };

  const seen = new Set();
  for (const [i, item] of items.entries()) {
    if (!item || typeof item !== 'object') return { error: `Item ${i + 1} is not valid` };
    const qty = intIn(item.quantity, 1, MAX_QTY);
    if (qty == null) return { error: `Item ${i + 1}: quantity must be a whole number from 1 to ${MAX_QTY.toLocaleString('en-IN')}` };
    const pid = parseId(item.product_id);
    const newName = text(item.new_product?.name, 200);
    if (!pid && !newName) return { error: `Item ${i + 1}: pick a product or enter a new product name` };
    const key = pid ? `p${pid}` : `n${newName.toLowerCase()}`;
    if (seen.has(key)) return { error: `Item ${i + 1} repeats an earlier item. Combine them into one line.` };
    seen.add(key);
  }
  return { items, requiredDate };
}

// Item rows for PurchaseRequestItem; new product names become products in "General".
async function buildItemRows(tx, items) {
  let general = null;
  const rows = [];
  for (const item of items) {
    let productId = parseId(item.product_id);
    if (productId) {
      const exists = await tx.product.findUnique({ where: { product_id: productId }, select: { product_id: true } });
      if (!exists) throw Object.assign(new Error('Selected product not found'), { status: 400 });
    } else {
      if (!general) {
        general = await tx.category.findFirst({ where: { name: 'General' } })
          || await tx.category.create({ data: { name: 'General', description: 'Items added from requests' } });
      }
      const created = await tx.product.create({
        data: {
          category_id: general.category_id,
          sku: `PROD-${Date.now().toString(36).toUpperCase()}-${rows.length}`,
          name: text(item.new_product.name, 200),
          unit: text(item.new_product.unit, 30) || 'piece',
          unit_price: 0,
        },
      });
      productId = created.product_id;
    }
    rows.push({ product_id: productId, quantity: intIn(item.quantity, 1, MAX_QTY), notes: text(item.notes, 500) || null });
  }
  return rows;
}

// ── POST / — faculty creates request (letter mandatory) ──────
// multipart: letter (file), items (JSON: [{ product_id | new_product:{name,unit}, quantity, notes }]), required_date
router.post('/', requireAuth, requireRole('Department User', 'Admin'), upload.single('letter'), async (req, res, next) => {
  try {
    if (!req.file) return fail(res, "Upload the principal's letter (PDF or image)", 400);
    const form = readRequestForm(req.body);
    if (form.error) return fail(res, form.error, 400);
    const { requiredDate } = form;

    const pr = await prisma.$transaction(async (tx) => {
      const rows = await buildItemRows(tx, form.items);
      return tx.purchaseRequest.create({
        data: {
          pr_number: await generatePRNumber(req.user.department),
          requested_by: req.user.user_id,
          department: req.user.department || null,
          letter_url: `/uploads/${req.file.filename}`,
          required_date: requiredDate,
          status: 'pending',
          items: { create: rows },
        },
        include: LIST_INCLUDE,
      });
    });

    const hods = await hodsFor(req.user.department);
    notify(hods, {
      type: 'pr_submitted',
      message: `${pr.pr_number} from ${req.user.name} is waiting for approval`,
      email: {
        subject: `Approval needed: ${pr.pr_number}`,
        heading: 'New purchase request',
        rows: [
          ['Request', pr.pr_number],
          ['Requested by', `${req.user.name}${req.user.department ? ` (${req.user.department})` : ''}`],
          ['Items', pr.items.map((i) => `${i.product.name} × ${i.quantity}`).join(', ')],
          ['Required by', requiredDate.toDateString()],
        ],
        cta: { label: 'Review request', url: `${FRONTEND_URL()}/purchase-requests?id=${pr.request_id}` },
      },
    });

    return ok(res, pr, `Request ${pr.pr_number} submitted`, 201);
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
});

// ── PUT /:id — requester edits a pending request, or fixes a rejected one and resubmits ──
// multipart: letter? (file; the old letter is kept if none is sent), items JSON, required_date, comments?
router.put('/:id', requireAuth, requireRole('Department User', 'Admin'), upload.single('letter'), async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return fail(res, 'Invalid request ID', 400);
    const pr = await prisma.purchaseRequest.findUnique({ where: { request_id: id }, include: { user: true } });
    if (!pr) return fail(res, 'Purchase request not found', 404);
    if (pr.requested_by !== req.user.user_id) return fail(res, 'Only the person who raised the request can change it', 403);
    if (!['pending', 'rejected'].includes(pr.status)) return fail(res, 'Only a pending or rejected request can be changed', 400);

    const form = readRequestForm(req.body);
    if (form.error) return fail(res, form.error, 400);
    const letter = req.file ? `/uploads/${req.file.filename}` : pr.letter_url;
    if (!letter) return fail(res, "Upload the principal's letter (PDF or image)", 400);
    const resubmit = pr.status === 'rejected';
    const comments = String(req.body.comments || '').trim() || null;

    // A pending or rejected request has no quotes or deliveries yet, so its items can be replaced.
    const updated = await prisma.$transaction(async (tx) => {
      // Claim the request: if the HOD approved it a moment ago, stop instead of replacing
      // the items of an approved request.
      const still = await tx.purchaseRequest.updateMany({ where: { request_id: id, status: pr.status }, data: { status: pr.status } });
      if (!still.count) throw Object.assign(new Error('The request changed while you were editing. Reload and try again.'), { status: 409 });
      const rows = await buildItemRows(tx, form.items);
      await tx.purchaseRequestItem.deleteMany({ where: { request_id: id } });
      if (resubmit) {
        await tx.approvalLog.create({ data: { request_id: id, approver_id: req.user.user_id, action: 'resubmitted', comments } });
      }
      return tx.purchaseRequest.update({
        where: { request_id: id },
        data: { letter_url: letter, required_date: form.requiredDate, status: 'pending', ...(resubmit ? { admin_remarks: null } : {}), items: { create: rows } },
        include: LIST_INCLUDE,
      });
    });

    notify(await hodsFor(pr.department || pr.user?.department), {
      type: resubmit ? 'pr_resubmitted' : 'pr_updated',
      message: `${pr.pr_number} was ${resubmit ? 'corrected and resubmitted' : 'updated'} by ${req.user.name}`,
      link: `/purchase-requests?id=${id}`,
      ...(resubmit ? {
        email: {
          subject: `Resubmitted for approval: ${pr.pr_number}`,
          heading: 'A rejected request was corrected and resubmitted',
          rows: [
            ['Request', pr.pr_number],
            ['Requested by', req.user.name],
            ['Items', updated.items.map((i) => `${i.product.name} × ${i.quantity}`).join(', ')],
            ['Required by', form.requiredDate.toDateString()],
            ['Note', comments],
          ],
          cta: { label: 'Review request', url: `${FRONTEND_URL()}/purchase-requests?id=${id}` },
        },
      } : {}),
    });

    return ok(res, updated, resubmit ? `${pr.pr_number} resubmitted for approval` : `${pr.pr_number} updated`);
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
});

// ── POST /:id/withdraw — requester withdraws before a work order is issued ──
// body: { reason? }. Open quotes are rejected and invited vendors are told the RFQ is closed.
const WITHDRAWABLE = ['pending', 'approved', 'rfq_sent'];
router.post('/:id/withdraw', requireAuth, requireRole('Department User', 'Admin'), async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return fail(res, 'Invalid request ID', 400);
    const pr = await prisma.purchaseRequest.findUnique({
      where: { request_id: id },
      include: { user: true, vendor_rfqs: { include: { vendor: { select: { vendor_id: true, user_id: true, email: true } } } } },
    });
    if (!pr) return fail(res, 'Purchase request not found', 404);
    if (pr.requested_by !== req.user.user_id) return fail(res, 'Only the person who raised the request can withdraw it', 403);
    if (!WITHDRAWABLE.includes(pr.status)) {
      return fail(res, pr.status === 'withdrawn' ? 'This request is already withdrawn'
        : ['wo_issued', 'in_delivery'].includes(pr.status) ? 'A work order is already issued. Ask the HOD to cancel it.'
          : `A ${pr.status} request cannot be withdrawn`, 400);
    }
    const reason = text(req.body.reason, 1000) || null;
    await closeRequest(pr, { status: 'withdrawn', by: req.user, reason, from: WITHDRAWABLE, remark: 'The request was withdrawn' });

    notify(await hodsFor(pr.department || pr.user?.department), {
      type: 'pr_withdrawn',
      message: `${pr.pr_number} was withdrawn by ${req.user.name}${reason ? `: ${reason}` : ''}`,
      link: `/purchase-requests?id=${id}`,
    });
    if (pr.status === 'rfq_sent') tellVendorsRfqCancelled(pr);
    return ok(res, null, `${pr.pr_number} withdrawn`);
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
});

// Close a request that has no work order yet: guarded, so it cannot race an approval,
// an RFQ send or a quote selection. Open quotes are rejected.
async function closeRequest(pr, { status, by, reason, from, remark }) {
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.purchaseRequest.updateMany({
      where: { request_id: pr.request_id, status: { in: from } },
      data: { status, ...(status === 'withdrawn' ? { withdrawn_at: now } : {}), ...(pr.rfq_closes_at && pr.rfq_closes_at > now ? { rfq_closes_at: now } : {}) },
    });
    if (!claimed.count) throw Object.assign(new Error('The request changed a moment ago. Reload to see its current status.'), { status: 409 });
    await tx.vendorQuoteSubmission.updateMany({
      where: { request_id: pr.request_id, status: 'pending' },
      data: { status: 'rejected', admin_remarks: remark, reviewed_at: now },
    });
    await tx.approvalLog.create({ data: { request_id: pr.request_id, approver_id: by.user_id, action: status, comments: reason } });
  });
}

function tellVendorsRfqCancelled(pr) {
  const vendors = [...new Map(pr.vendor_rfqs.map((r) => [r.vendor.vendor_id, r.vendor])).values()];
  for (const v of vendors) {
    notify([{ user_id: v.user_id || undefined, email: v.email }], {
      type: 'rfq_closed',
      message: `The RFQ for ${pr.pr_number} was cancelled`,
      link: '/vendor-portal',
      email: {
        subject: `RFQ cancelled: ${pr.pr_number}`,
        heading: 'This request for quotation was cancelled',
        intro: 'The department cancelled the request, so no vendor will be selected. Thank you for your interest.',
        rows: [['Reference', pr.pr_number]],
      },
    });
  }
}

// ── POST /:id/cancel — HOD closes a stuck request (approved / RFQ sent, no work order) ──
// For when the faculty member is away or has left. body: { reason }
const HOD_CANCELLABLE = ['approved', 'rfq_sent'];
router.post('/:id/cancel', requireAuth, requireRole('Admin'), async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return fail(res, 'Invalid request ID', 400);
    const pr = await prisma.purchaseRequest.findUnique({
      where: { request_id: id },
      include: { user: true, vendor_rfqs: { include: { vendor: { select: { vendor_id: true, user_id: true, email: true } } } } },
    });
    if (!pr) return fail(res, 'Purchase request not found', 404);
    if (!canManageRequest(req.user, pr)) return fail(res, 'This request belongs to another department', 403);
    if (!HOD_CANCELLABLE.includes(pr.status)) {
      return fail(res, pr.status === 'pending' ? 'Reject a pending request instead of cancelling it'
        : ['wo_issued', 'in_delivery'].includes(pr.status) ? 'A work order is issued. Cancel the work order instead.'
          : `A ${pr.status} request cannot be cancelled`, 400);
    }
    const reason = text(req.body.reason, 1000);
    if (!reason) return fail(res, 'Give a reason so the requester knows why', 400);

    await closeRequest(pr, { status: 'cancelled', by: req.user, reason, from: HOD_CANCELLABLE, remark: 'The request was cancelled by the HOD' });
    notify([pr.user], {
      type: 'pr_cancelled',
      message: `${pr.pr_number} was cancelled by ${req.user.name}: ${reason}`,
      link: `/purchase-requests?id=${id}`,
      email: {
        subject: `${pr.pr_number} cancelled`,
        heading: 'Your request was cancelled',
        rows: [['Request', pr.pr_number], ['By', req.user.name], ['Reason', reason]],
        cta: { label: 'Open request', url: `${FRONTEND_URL()}/purchase-requests?id=${id}` },
      },
    });
    if (pr.status === 'rfq_sent') tellVendorsRfqCancelled(pr);
    return ok(res, null, `${pr.pr_number} cancelled`);
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
});

// ── PUT /:id/approve | /:id/reject — HOD of the department ──
async function decide(req, res, next, action) {
  try {
    const pr = await loadForManage(req, res);
    if (!pr) return;
    if (pr.status !== 'pending') return fail(res, `Request is already ${pr.status}`, 400);

    const comments = text(req.body.comments || req.body.reason, 1000) || null;
    if (action === 'rejected' && !comments) return fail(res, 'Give a reason for rejection', 400);

    await prisma.$transaction(async (tx) => {
      // Guarded: a second HOD tab, or the requester withdrawing at the same moment, loses.
      const claimed = await tx.purchaseRequest.updateMany({
        where: { request_id: pr.request_id, status: 'pending' },
        data: { status: action, admin_remarks: comments },
      });
      if (!claimed.count) throw Object.assign(new Error('This request was already decided or withdrawn'), { status: 409 });
      await tx.approvalLog.create({
        data: { request_id: pr.request_id, approver_id: req.user.user_id, action, comments },
      });
    });
    const self = action === 'approved' && pr.requested_by === req.user.user_id;

    notify([pr.user], {
      type: `pr_${action}`,
      message: `${pr.pr_number} was ${action}${comments ? `: ${comments}` : ''}`,
      email: {
        subject: `${pr.pr_number} ${action}`,
        heading: `Your request was ${action}`,
        rows: [['Request', pr.pr_number], ['By', req.user.name], ['Remarks', comments]],
        cta: { label: 'Open request', url: `${FRONTEND_URL()}/purchase-requests?id=${pr.request_id}` },
      },
    });

    return ok(res, null, self ? 'Request approved (self-approved, flagged in the trail)' : `Request ${action}`);
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
}

router.put('/:id/approve', requireAuth, requireRole('Admin'), (req, res, next) => decide(req, res, next, 'approved'));
router.put('/:id/reject', requireAuth, requireRole('Admin'), (req, res, next) => decide(req, res, next, 'rejected'));

// ── POST /:id/rfq — send product details to vendors ─────────
// body: { vendor_ids: [int], emails: [string], closes_at: ISO date }
// Unknown emails get a vendor record + invite link (instant access).
// Can be called again while the RFQ is open to add more vendors / extend the date.
router.post('/:id/rfq', requireAuth, requireRole('Admin'), async (req, res, next) => {
  try {
    const pr = await loadForManage(req, res);
    if (!pr) return;
    if (!['approved', 'rfq_sent'].includes(pr.status)) return fail(res, 'Only approved requests can be sent to vendors', 400);

    const closesAt = new Date(req.body.closes_at);
    if (!req.body.closes_at || Number.isNaN(closesAt.getTime())) return fail(res, 'Set a closing date for quotations', 400);
    if (closesAt <= new Date()) return fail(res, 'Closing date must be in the future', 400);
    if (closesAt.getTime() > Date.now() + 365 * 864e5) return fail(res, 'Closing date must be within a year', 400);

    const list = (v) => (Array.isArray(v) ? v : []);
    const vendorIds = [...new Set(list(req.body.vendor_ids).map(parseId).filter(Boolean))];
    const emails = [...new Set(list(req.body.emails).map((e) => text(e, 254).toLowerCase()).filter(Boolean))];
    const badEmail = emails.find((e) => !EMAIL_RE.test(e));
    if (badEmail) return fail(res, `Invalid email: ${badEmail}`, 400);
    if (!vendorIds.length && !emails.length) return fail(res, 'Pick at least one vendor or enter an email', 400);
    if (vendorIds.length + emails.length > MAX_RFQ_RECIPIENTS) return fail(res, `Send to at most ${MAX_RFQ_RECIPIENTS} vendors at a time`, 400);
    // Staff accounts cannot be invited as vendors (their login would be blocked).
    if (emails.length) {
      const staff = await prisma.user.findFirst({
        where: { email: { in: emails, mode: 'insensitive' }, role: { role_name: { not: 'Vendor' } } },
        select: { email: true },
      });
      if (staff) return fail(res, `${staff.email} belongs to a college account, not a vendor`, 400);
    }

    const vendors = [];
    for (const id of vendorIds) {
      const v = await prisma.vendor.findUnique({ where: { vendor_id: id } });
      if (!v) return fail(res, `Vendor ${id} not found`, 404);
      if (v.is_blacklisted) return fail(res, `${v.vendor_name} is blacklisted`, 400);
      vendors.push(v);
    }
    for (const email of emails) {
      let v = await prisma.vendor.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
      if (v?.is_blacklisted) return fail(res, `${email} is blacklisted`, 400);
      if (!v) {
        v = await prisma.vendor.create({
          data: { vendor_name: email.split('@')[0], email, status: 'invited' },
        });
      }
      if (!vendors.some((x) => x.vendor_id === v.vendor_id)) vendors.push(v);
    }

    // Claim the request before any email goes out. Guarded, so a withdrawal or a quote
    // selection that landed meanwhile is not undone by flipping the status back.
    const claimed = await prisma.purchaseRequest.updateMany({
      where: { request_id: pr.request_id, status: { in: ['approved', 'rfq_sent'] } },
      data: { status: 'rfq_sent', rfq_closes_at: closesAt },
    });
    if (!claimed.count) return fail(res, 'The request changed a moment ago (withdrawn or a vendor was chosen). Reload it.', 409);

    const sent = [];
    for (const v of vendors) {
      const existing = await prisma.vendorRFQ.findFirst({ where: { request_id: pr.request_id, vendor_id: v.vendor_id } });
      if (!existing) {
        await prisma.vendorRFQ.create({
          data: { request_id: pr.request_id, vendor_id: v.vendor_id, sent_by: req.user.user_id },
        });
      }

      // Vendors without a login get an invite link. A still-valid link is reused (and its
      // expiry extended), so the links in earlier RFQ emails keep working (C1).
      let link = `${FRONTEND_URL()}/vendor-portal`;
      if (!v.user_id) {
        const valid = v.invite_token && v.invite_expires_at && v.invite_expires_at > new Date();
        const token = valid ? v.invite_token : newInviteToken();
        await prisma.vendor.update({
          where: { vendor_id: v.vendor_id },
          data: { invite_token: token, invite_expires_at: new Date(Date.now() + INVITE_DAYS * 864e5) },
        });
        link = `${FRONTEND_URL()}/vendor-invite/${token}`;
      }

      notify([{ user_id: v.user_id || undefined, email: v.email }], {
        type: 'rfq_received',
        message: `Quotation requested for ${pr.pr_number} (closes ${closesAt.toDateString()})`,
        email: {
          subject: `Request for quotation: ${pr.pr_number}`,
          heading: 'Request for quotation',
          intro: 'Please quote a price per item and your expected delivery date.',
          rows: [
            ['Reference', pr.pr_number],
            ['Items', pr.items.map((i) => `${i.product.name} × ${i.quantity} ${i.product.unit}${i.notes ? ` (${i.notes})` : ''}`).join('; ')],
            ['Needed by', pr.required_date ? pr.required_date.toDateString() : null],
            ['Quotes close', closesAt.toString()],
          ],
          cta: { label: v.user_id ? 'Submit quotation' : 'Accept invite and quote', url: link },
        },
      });
      sent.push({ vendor_id: v.vendor_id, vendor_name: v.vendor_name, email: v.email, invited: !v.user_id, new: !existing });
    }

    return ok(res, sent, `RFQ sent to ${sent.length} vendor(s)`);
  } catch (err) { next(err); }
});

module.exports = router;
