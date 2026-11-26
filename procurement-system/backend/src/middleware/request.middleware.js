// Request hygiene shared by every API route.
const fs = require('fs');

// Longest text any form field needs (notes, reasons, terms). Longer values are refused
// instead of being stored, mailed and rendered.
const MAX_STRING = 5000;

function findHugeString(value, depth = 0) {
  if (depth > 6 || value == null) return null;
  if (typeof value === 'string') return value.length > MAX_STRING ? value : null;
  if (typeof value !== 'object') return null;
  for (const v of Object.values(value)) {
    if (findHugeString(v, depth + 1) != null) return v;
  }
  return null;
}

function rejectHugeStrings(req, res, next) {
  if (req.body && typeof req.body === 'object' && findHugeString(req.body) != null) {
    return res.status(400).json({ success: false, message: `A text field is too long (max ${MAX_STRING} characters)` });
  }
  return next();
}

// multer writes the file before the route checks status, rights and fields. When the
// request then fails, delete the file so refused uploads do not pile up on disk.
function cleanupFailedUploads(req, res, next) {
  res.on('finish', () => {
    if (res.statusCode < 400) return;
    const files = [req.file, ...(Array.isArray(req.files) ? req.files : Object.values(req.files || {}).flat())].filter(Boolean);
    for (const f of files) {
      if (f.path) fs.unlink(f.path, () => {});
    }
  });
  next();
}

module.exports = { rejectHugeStrings, cleanupFailedUploads, MAX_STRING };
