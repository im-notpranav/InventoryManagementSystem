// Inventory — one stock row per product per department.
//   HOD / faculty: their own department only.
//   Super admin (Admin without department), watchman, accountant: all departments,
//   optionally narrowed with ?department=.
// Accepted goods are added automatically by the goods review (shipments.routes.js).
const express = require('express');
const prisma = require('../../config/db');
const { requireAuth, requireRole } = require('../../middleware/auth.middleware');
const { ok, fail } = require('../../utils/response');
const { inventoryScope, normalizeDepartment, isSuperAdmin } = require('../../utils/departments');

const { intIn, text } = require('../../utils/validate');

const router = express.Router();

// Internal staff only. Vendors and the watchman must not read stock, warranties,
// subscriptions or the catalogue (it holds internal prices and every department's data).
const STAFF_ROLES = ['Admin', 'Department User', 'Accountant'];

const scoped = (req) => inventoryScope(req.user, req.query.department);
const int = (v, d) => (v != null && v !== '' ? parseInt(v, 10) : d);

router.get('/', requireAuth, requireRole(...STAFF_ROLES), async (req, res, next) => {
  try {
    const data = await prisma.inventory.findMany({
      where: scoped(req),
      include: { product: { include: { category: true } } },
      orderBy: [{ department: 'asc' }, { inventory_id: 'asc' }],
    });
    return ok(res, data);
  } catch (err) {
    next(err);
  }
});

router.get('/low-stock', requireAuth, requireRole(...STAFF_ROLES), async (req, res, next) => {
  try {
    const all = await prisma.inventory.findMany({ where: scoped(req), include: { product: true } });
    return ok(res, all.filter((i) => i.quantity_available <= i.reorder_point));
  } catch (err) {
    next(err);
  }
});

router.get('/stats', requireAuth, requireRole(...STAFF_ROLES), async (req, res, next) => {
  try {
    const all = await prisma.inventory.findMany({ where: scoped(req), include: { product: true } });
    const lowStock = all.filter((i) => i.quantity_available <= i.reorder_point);
    return ok(res, {
      totalItems: all.reduce((sum, i) => sum + i.quantity_available, 0),
      totalProducts: all.length,
      lowStockCount: lowStock.length,
      lowStockItems: lowStock,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/summary', requireAuth, requireRole(...STAFF_ROLES), async (req, res, next) => {
  try {
    const inv = await prisma.inventory.findMany({ where: scoped(req), include: { product: true } });
    let total_value = 0;
    let low_stock_count = 0;
    let out_of_stock_count = 0;
    for (const row of inv) {
      total_value += row.quantity_available * parseFloat(row.product?.unit_price || 0);
      if (row.quantity_available <= 0) out_of_stock_count += 1;
      else if (row.quantity_available <= row.reorder_point) low_stock_count += 1;
    }
    return ok(res, { total_products: inv.length, total_value, low_stock_count, out_of_stock_count });
  } catch (err) {
    next(err);
  }
});

// Stock levels are whole numbers within these bounds.
const MAX_STOCK = 10_000_000;
const qtyOrNull = (v) => intIn(v, 0, MAX_STOCK);

// HOD of the row's department, or the super admin.
async function loadOwnRow(req, res) {
  const id = parseInt(req.params.id, 10);
  const row = Number.isInteger(id) && id > 0 && await prisma.inventory.findUnique({ where: { inventory_id: id }, include: { product: true } });
  if (!row) { fail(res, 'Inventory row not found', 404); return null; }
  if (req.user.department && row.department !== req.user.department) {
    fail(res, 'This stock belongs to another department', 403);
    return null;
  }
  return row;
}

// POST — HOD adds a stock row for their department; super admin picks the department.
// An opening quantity is logged as an 'adjust' movement with the given reason.
router.post('/', requireAuth, requireRole('Admin'), async (req, res, next) => {
  try {
    const productId = intIn(req.body.product_id, 1, 2_147_483_647);
    if (!productId) return fail(res, 'product_id is required', 400);
    const department = isSuperAdmin(req.user) ? normalizeDepartment(req.body.department) : req.user.department;
    if (!department) return fail(res, 'Choose the department this stock belongs to', 400);

    const fields = {
      quantity_available: req.body.quantity_available ?? 0,
      reorder_point: req.body.reorder_point ?? 0,
      min_stock: req.body.min_stock ?? 0,
      max_stock: req.body.max_stock ?? 999999,
    };
    const data = {};
    for (const [k, v] of Object.entries(fields)) {
      const n = qtyOrNull(v);
      if (n == null) return fail(res, `${k.replace(/_/g, ' ')} must be a whole number from 0 to ${MAX_STOCK.toLocaleString('en-IN')}`, 400);
      data[k] = n;
    }
    const reason = text(req.body.reason, 500) || 'Opening stock';

    const row = await prisma.$transaction(async (tx) => {
      const before = await tx.inventory.findUnique({ where: { product_id_department: { product_id: productId, department } } });
      const saved = await tx.inventory.upsert({
        where: { product_id_department: { product_id: productId, department } },
        update: data,
        create: { ...data, product_id: productId, department },
        include: { product: true },
      });
      const change = saved.quantity_available - (before?.quantity_available || 0);
      if (change !== 0) {
        await tx.stockMovement.create({
          data: { inventory_id: saved.inventory_id, kind: 'adjust', change, qty_after: saved.quantity_available, reason, created_by: req.user.user_id },
        });
      }
      return saved;
    });
    return ok(res, row, 'Inventory saved');
  } catch (err) {
    if (err.code === 'P2003') return fail(res, 'Product not found', 400);
    next(err);
  }
});

// PUT — edit levels. Changing the quantity needs a reason and is logged (D2).
router.put('/:id', requireAuth, requireRole('Admin'), async (req, res, next) => {
  try {
    const row = await loadOwnRow(req, res);
    if (!row) return;
    const data = {};
    for (const k of ['quantity_available', 'reorder_point', 'min_stock', 'max_stock']) {
      if (req.body[k] == null || req.body[k] === '') continue;
      const n = qtyOrNull(req.body[k]);
      if (n == null) return fail(res, `${k.replace(/_/g, ' ')} must be a whole number from 0 to ${MAX_STOCK.toLocaleString('en-IN')}`, 400);
      data[k] = n;
    }
    if (!Object.keys(data).length) return fail(res, 'Nothing to change', 400);
    const qtyChanges = data.quantity_available != null && data.quantity_available !== row.quantity_available;
    const reason = text(req.body.reason, 500);
    if (qtyChanges && !reason) return fail(res, 'Say why the quantity is being corrected (e.g. stock count, damaged)', 400);

    const updated = await prisma.$transaction(async (tx) => {
      // Lock the row so a goods receipt or an issue at the same moment is not overwritten blindly.
      const [locked] = await tx.$queryRaw`SELECT quantity_available FROM "Inventory" WHERE inventory_id = ${row.inventory_id} FOR UPDATE`;
      const saved = await tx.inventory.update({ where: { inventory_id: row.inventory_id }, data, include: { product: true } });
      const change = saved.quantity_available - locked.quantity_available;
      if (change !== 0) {
        await tx.stockMovement.create({
          data: { inventory_id: row.inventory_id, kind: 'adjust', change, qty_after: saved.quantity_available, reason: reason || 'Correction', created_by: req.user.user_id },
        });
      }
      return saved;
    });
    return ok(res, updated, 'Inventory updated');
  } catch (err) {
    next(err);
  }
});

// POST /:id/issue — stock leaves the store (D1). body: { qty, issued_to, reason }
router.post('/:id/issue', requireAuth, requireRole('Admin'), async (req, res, next) => {
  try {
    const row = await loadOwnRow(req, res);
    if (!row) return;
    const qty = intIn(req.body.qty, 1, MAX_STOCK);
    if (qty == null) return fail(res, 'Enter how many to issue (a whole number, at least 1)', 400);
    const issuedTo = text(req.body.issued_to, 200);
    if (!issuedTo) return fail(res, 'Say who or which lab receives the stock', 400);
    const reason = text(req.body.reason, 500) || null;

    const result = await prisma.$transaction(async (tx) => {
      // Guarded decrement: never below zero, even with two issues at the same moment.
      const done = await tx.inventory.updateMany({
        where: { inventory_id: row.inventory_id, quantity_available: { gte: qty } },
        data: { quantity_available: { decrement: qty } },
      });
      if (!done.count) {
        const now = await tx.inventory.findUnique({ where: { inventory_id: row.inventory_id } });
        throw Object.assign(new Error(`Only ${now.quantity_available} ${row.product?.unit || 'unit'}(s) in stock`), { status: 400 });
      }
      const after = await tx.inventory.findUnique({ where: { inventory_id: row.inventory_id }, include: { product: true } });
      await tx.stockMovement.create({
        data: { inventory_id: row.inventory_id, kind: 'issue', change: -qty, qty_after: after.quantity_available, issued_to: issuedTo, reason, created_by: req.user.user_id },
      });
      return after;
    });
    const low = result.quantity_available <= result.reorder_point;
    return ok(res, result, `Issued ${qty} to ${issuedTo}. ${result.quantity_available} left${low ? ' (at or below the reorder point)' : ''}.`);
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
});

// GET /:id/movements — stock history (newest first)
router.get('/:id/movements', requireAuth, requireRole(...STAFF_ROLES), async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const row = Number.isInteger(id) && id > 0 && await prisma.inventory.findFirst({ where: { inventory_id: id, ...scoped(req) }, include: { product: true } });
    if (!row) return fail(res, 'Inventory row not found', 404);
    const moves = await prisma.stockMovement.findMany({
      where: { inventory_id: id },
      include: { user: { select: { name: true } } },
      orderBy: { created_at: 'desc' },
      take: 200,
    });
    return ok(res, { inventory: row, movements: moves });
  } catch (err) { next(err); }
});

module.exports = router;
