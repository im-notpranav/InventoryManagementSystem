// Gate verification (v7)
//   Driver shows the gate pass (QR or 6-digit code).
//   Watchman: GET  /lookup/:code  → sees expected vehicle, packages, items
//             GET  /delivery/:id  → same, opened from today's list (no code yet)
//             POST /:id/check     → match needs proof: the pass code, typed or scanned.
//                                   mismatch (HOD decides retry) needs a reason.
//             POST /:id/exit      → the vehicle left (gate-out time)
//             GET  /inside        → vehicles that came in and have not left
// An HOD may use the gate too, but only for their own department's deliveries.
const express = require('express');
const rateLimit = require('express-rate-limit');
const prisma = require('../../config/db');
const { requireAuth, requireRole } = require('../../middleware/auth.middleware');
const upload = require('../../utils/fileUpload');
const { ok, fail } = require('../../utils/response');
const { text } = require('../../utils/validate');
const {
  FRONTEND_URL, hodsFor, notify, requestDept, canManageRequest, deptWhere,
} = require('../../utils/orderCycle');

const router = express.Router();
const GATE_ROLES = ['Watchman', 'Admin'];
const AT_GATE = ['dispatched', 'gate_blocked'];
const PROOFS = ['code', 'qr'];

// Gate codes are 6 digits. Limit look-ups per signed-in user so codes cannot be guessed.
const codeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: parseInt(process.env.GATE_RATE_LIMIT || '30', 10),
  keyGenerator: (req) => `gate:${req.user?.user_id || req.ip}`,
  message: { success: false, message: 'Too many code attempts. Wait a minute and try again.' },
  standardHeaders: true,
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
});

const INCLUDE = {
  wo: {
    select: {
      wo_number: true,
      vendor: { select: { vendor_name: true } },
      request: { select: { pr_number: true, requested_by: true, department: true, user: { select: { user_id: true, name: true, email: true, department: true } } } },
    },
  },
  items: { include: { request_item: { include: { product: { select: { name: true, unit: true } } } } } },
  gate_checks: { include: { checker: { select: { name: true } } }, orderBy: { checked_at: 'desc' } },
  gate_out_user: { select: { name: true } },
};

// HOD with a department: own department only. Watchman / super admin: every delivery.
const gateScope = (user) => (user.role === 'Admin' && user.department ? { wo: { request: deptWhere(user.department) } } : {});
const mayUse = (user, sh) => user.role !== 'Admin' || canManageRequest(user, sh.wo.request);

// What the watchman needs — nothing more (no prices, no gate code).
const gateView = (sh) => ({
  shipment_id: sh.shipment_id,
  shipment_number: sh.shipment_number,
  status: sh.status,
  wo_number: sh.wo.wo_number,
  vendor_name: sh.wo.vendor.vendor_name,
  department: requestDept(sh.wo.request),
  vehicle_number: sh.vehicle_number,
  num_packages: sh.num_packages,
  expected_arrival: sh.expected_arrival,
  invoice_number: sh.invoice_number,
  gate_in_at: sh.received_at,
  gate_out_at: sh.gate_out_at,
  gate_out_by: sh.gate_out_user?.name || null,
  items: sh.items.map((i) => ({ name: i.request_item.product.name, unit: i.request_item.product.unit, qty: i.qty_shipped })),
  last_check: sh.gate_checks[0]
    ? { result: sh.gate_checks[0].result, reason: sh.gate_checks[0].reason, at: sh.gate_checks[0].checked_at, by: sh.gate_checks[0].checker?.name }
    : null,
});

const cleanCode = (v) => String(v || '').replace(/\D/g, '');

// ── GET /lookup/:code ────────────────────────────────────────
router.get('/lookup/:code', requireAuth, requireRole(...GATE_ROLES), codeLimiter, async (req, res, next) => {
  try {
    const code = cleanCode(req.params.code);
    if (code.length !== 6) return fail(res, 'Enter the 6-digit gate code', 400);
    const matches = await prisma.shipment.findMany({
      where: { gate_code: code, status: { in: AT_GATE }, ...gateScope(req.user) },
      include: INCLUDE,
    });
    if (!matches.length) return fail(res, 'No delivery is expected with this code', 404);
    if (matches.length > 1) return fail(res, 'Code is ambiguous — ask the HOD to check', 409);
    return ok(res, gateView(matches[0]));
  } catch (err) { next(err); }
});

// ── GET /delivery/:id — open a delivery from the "expected" list ──
// Opening is allowed without the code; letting the truck in (Match) still needs it.
router.get('/delivery/:id', requireAuth, requireRole(...GATE_ROLES), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) return fail(res, 'Invalid delivery', 400);
    const sh = await prisma.shipment.findFirst({
      where: { shipment_id: id, status: { in: AT_GATE }, ...gateScope(req.user) },
      include: INCLUDE,
    });
    if (!sh) return fail(res, 'This delivery is not expected at the gate', 404);
    return ok(res, gateView(sh));
  } catch (err) { next(err); }
});

// ── POST /:id/check — match | mismatch ──────────────────────
// multipart: result, code + proof ('code' | 'qr', required on match), reason (required on mismatch), photo?
router.post('/:id/check', requireAuth, requireRole(...GATE_ROLES), codeLimiter, upload.single('photo'), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const sh = Number.isInteger(id) && id > 0 && await prisma.shipment.findUnique({ where: { shipment_id: id }, include: INCLUDE });
    if (!sh) return fail(res, 'Delivery not found', 404);
    if (!mayUse(req.user, sh)) return fail(res, 'This delivery belongs to another department', 403);
    if (sh.status === 'gate_blocked') return fail(res, 'This delivery is blocked. The HOD must allow a retry first.', 400);
    if (sh.status !== 'dispatched') return fail(res, `This delivery is ${sh.status}; it is not waiting at the gate`, 400);

    const result = req.body.result;
    if (!['match', 'mismatch'].includes(result)) return fail(res, 'Result must be match or mismatch', 400);
    const reason = text(req.body.reason, 1000) || null;
    if (result === 'mismatch' && !reason) return fail(res, 'Say what did not match', 400);

    // Proof: the driver's pass. Tapping a truck in the list is not enough to let it in.
    let proof = null;
    if (result === 'match') {
      proof = PROOFS.includes(req.body.proof) ? req.body.proof : 'code';
      const code = cleanCode(req.body.code);
      if (code.length !== 6) return fail(res, "Scan the driver's gate pass or type its 6-digit code to let the truck in", 400);
      if (code !== sh.gate_code) return fail(res, 'This code does not belong to this delivery. Check the pass, or tap Mismatch.', 400);
    }

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      // Claim the delivery first. A double tap, or Match and Mismatch sent together,
      // finds it no longer 'dispatched' and stops: one check per gate visit.
      const claimed = await tx.shipment.updateMany({
        where: { shipment_id: id, status: 'dispatched' },
        data: result === 'match' ? { status: 'received', received_at: now } : { status: 'gate_blocked' },
      });
      if (!claimed.count) throw Object.assign(new Error('This delivery was just checked. Reload the list.'), { status: 409 });
      await tx.gateCheck.create({
        data: {
          shipment_id: id, checked_by: req.user.user_id, result, reason, proof,
          photo_url: req.file ? `/uploads/${req.file.filename}` : null,
        },
      });
    });

    const pr = sh.wo.request;
    const hods = await hodsFor(requestDept(pr));
    if (result === 'match') {
      notify([pr.user, ...hods], {
        type: 'goods_arrived',
        message: `${sh.shipment_number} arrived at the gate — please review the goods`,
        link: '/goods-review',
        email: {
          subject: `Goods arrived: ${sh.shipment_number}`,
          heading: 'Goods passed the gate — review needed',
          intro: 'Check the items and record the accepted quantity.',
          rows: [['Delivery', sh.shipment_number], ['Request', pr.pr_number], ['Vendor', sh.wo.vendor.vendor_name]],
          cta: { label: 'Review goods', url: `${FRONTEND_URL()}/goods-review` },
        },
      });
    } else {
      notify(hods, {
        type: 'gate_blocked',
        message: `${sh.shipment_number} blocked at gate: ${reason}`,
        link: '/work-orders',
        email: {
          subject: `Gate blocked: ${sh.shipment_number}`,
          heading: 'Delivery blocked at the gate',
          rows: [['Delivery', sh.shipment_number], ['Vendor', sh.wo.vendor.vendor_name], ['Vehicle', sh.vehicle_number], ['Reason', reason], ['Checked by', req.user.name]],
          cta: { label: 'Decide', url: `${FRONTEND_URL()}/work-orders` },
        },
      });
    }

    return ok(res, { ...gateView(sh), status: result === 'match' ? 'received' : 'gate_blocked', gate_in_at: result === 'match' ? now : null },
      result === 'match' ? 'Entry allowed — goods sent for review' : 'Entry blocked — HOD notified');
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
});

// ── POST /:id/exit — the vehicle left the campus ─────────────
router.post('/:id/exit', requireAuth, requireRole(...GATE_ROLES), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const sh = Number.isInteger(id) && id > 0 && await prisma.shipment.findUnique({ where: { shipment_id: id }, include: INCLUDE });
    if (!sh) return fail(res, 'Delivery not found', 404);
    if (!mayUse(req.user, sh)) return fail(res, 'This delivery belongs to another department', 403);
    if (!sh.received_at) return fail(res, 'This vehicle never came in through the gate', 400);
    const done = await prisma.shipment.updateMany({
      where: { shipment_id: id, received_at: { not: null }, gate_out_at: null },
      data: { gate_out_at: new Date(), gate_out_by: req.user.user_id },
    });
    if (!done.count) return fail(res, 'Exit was already recorded for this vehicle', 409);
    const fresh = await prisma.shipment.findUnique({ where: { shipment_id: id }, include: INCLUDE });
    return ok(res, gateView(fresh), `${sh.vehicle_number || sh.shipment_number} left the campus`);
  } catch (err) { next(err); }
});

// ── GET /inside — vehicles in the campus now ─────────────────
router.get('/inside', requireAuth, requireRole(...GATE_ROLES), async (req, res, next) => {
  try {
    const rows = await prisma.shipment.findMany({
      where: { received_at: { not: null }, gate_out_at: null, ...gateScope(req.user) },
      include: INCLUDE,
      orderBy: { received_at: 'asc' },
    });
    return ok(res, rows.map(gateView));
  } catch (err) { next(err); }
});

// ── GET /expected — deliveries on the way (no codes) ────────
router.get('/expected', requireAuth, requireRole(...GATE_ROLES), async (req, res, next) => {
  try {
    const rows = await prisma.shipment.findMany({
      where: { status: { in: AT_GATE }, ...gateScope(req.user) },
      include: INCLUDE,
      orderBy: { expected_arrival: 'asc' },
    });
    return ok(res, rows.map(gateView));
  } catch (err) { next(err); }
});

// ── GET /history — recent gate checks and exits ──────────────
router.get('/history', requireAuth, requireRole(...GATE_ROLES), async (req, res, next) => {
  try {
    const scope = gateScope(req.user);
    const rows = await prisma.gateCheck.findMany({
      where: scope.wo ? { shipment: scope } : {},
      take: 100,
      orderBy: { checked_at: 'desc' },
      include: {
        checker: { select: { name: true } },
        shipment: {
          select: {
            shipment_number: true, vehicle_number: true, received_at: true, gate_out_at: true,
            wo: { select: { vendor: { select: { vendor_name: true } } } },
          },
        },
      },
    });
    return ok(res, rows);
  } catch (err) { next(err); }
});

module.exports = router;
