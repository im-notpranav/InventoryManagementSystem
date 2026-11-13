const express = require('express');
const prisma = require('../../config/db');
const { requireAuth, requireRole } = require('../../middleware/auth.middleware');
const { ok } = require('../../utils/response');

const router = express.Router();

// Internal staff only. Vendors and the watchman must not read stock, warranties,
// subscriptions or the catalogue (it holds internal prices and every department's data).
const STAFF_ROLES = ['Admin', 'Department User', 'Accountant'];

router.get('/', requireAuth, requireRole(...STAFF_ROLES), async (req, res, next) => {
  try {
    const cats = await prisma.category.findMany();
    return ok(res, cats);
  } catch (err) { next(err); }
});

module.exports = router;
