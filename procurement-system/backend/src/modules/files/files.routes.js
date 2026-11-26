// Uploaded files (principal letters, quotations, invoices, gate photos, warranty and
// subscription documents) are served only through this route, never as public static files.
// GET /api/files/:name → the file, if the signed-in user may see a record that references it.
const express = require('express');
const path = require('path');
const fs = require('fs');
const prisma = require('../../config/db');
const { requireAuth } = require('../../middleware/auth.middleware');
const { fail } = require('../../utils/response');
const { canManageRequest, sameDept } = require('../../utils/orderCycle');

const router = express.Router();

const UPLOAD_DIR = path.join(__dirname, '../../../uploads');
// Names written by utils/fileUpload.js: "<timestamp>-<random>.<ext>". No paths.
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const REQUEST_SELECT = { requested_by: true, department: true, user: { select: { department: true } } };

// Who may open a file attached to a purchase request's order cycle.
// pr: { requested_by, user: { department } }; vendorId: the vendor the file belongs to, if any.
function orderFileAllowed(user, pr, { vendorId = null, faculty = false, watchman = false } = {}) {
  if (!pr) return false;
  switch (user.role) {
    case 'Admin': return canManageRequest(user, pr);
    case 'Accountant': return true;
    case 'Vendor': return vendorId != null && user.vendor_id === vendorId;
    case 'Department User': return faculty && pr.requested_by === user.user_id;
    case 'Watchman': return watchman;
    default: return false;
  }
}

// Warranty and subscription documents belong to a department.
function departmentFileAllowed(user, department) {
  if (user.role === 'Accountant') return true;
  if (user.role === 'Admin') return !user.department || sameDept(user.department, department);
  if (user.role === 'Department User') return sameDept(user.department, department);
  return false;
}

async function canOpen(user, name) {
  // Older rows may store the path with or without the leading slash.
  const urls = { in: [`/uploads/${name}`, `uploads/${name}`] };
  const [letters, quotes, invoices, photos, warranties, subs] = await Promise.all([
    prisma.purchaseRequest.findMany({ where: { letter_url: urls }, select: REQUEST_SELECT }),
    prisma.vendorQuoteSubmission.findMany({
      where: { quotation_file_url: urls },
      select: { vendor_id: true, request: { select: REQUEST_SELECT } },
    }),
    prisma.shipment.findMany({
      where: { invoice_url: urls },
      select: { wo: { select: { vendor_id: true, request: { select: REQUEST_SELECT } } } },
    }),
    prisma.gateCheck.findMany({
      where: { photo_url: urls },
      select: { shipment: { select: { wo: { select: { request: { select: REQUEST_SELECT } } } } } },
    }),
    prisma.warranty.findMany({ where: { document_url: urls }, select: { department: true } }),
    prisma.subscription.findMany({ where: { document_url: urls }, select: { department: true } }),
  ]);

  // Faculty never see prices, so they may open their own letter and gate photos,
  // but not quotations or invoices.
  return letters.some((pr) => orderFileAllowed(user, pr, { faculty: true }))
    || quotes.some((q) => orderFileAllowed(user, q.request, { vendorId: q.vendor_id }))
    || invoices.some((s) => orderFileAllowed(user, s.wo.request, { vendorId: s.wo.vendor_id }))
    || photos.some((g) => orderFileAllowed(user, g.shipment.wo.request, { faculty: true, watchman: true }))
    || warranties.some((w) => departmentFileAllowed(user, w.department))
    || subs.some((s) => departmentFileAllowed(user, s.department));
}

router.get('/:name', requireAuth, async (req, res, next) => {
  try {
    const name = String(req.params.name || '');
    if (!SAFE_NAME.test(name) || name.includes('..')) return fail(res, 'File not found', 404);
    // Same answer for "not yours" and "missing", so file names cannot be probed.
    if (!(await canOpen(req.user, name))) return fail(res, 'File not found', 404);

    const file = path.join(UPLOAD_DIR, name);
    if (!fs.existsSync(file)) return fail(res, 'File not found', 404);
    res.set({
      'Cache-Control': 'private, max-age=300',
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.sendFile(file);
  } catch (err) { next(err); }
});

module.exports = router;
