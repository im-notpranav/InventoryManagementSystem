const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { rejectHugeStrings } = require('../middleware/request.middleware');

const UPLOAD_DIR = path.join(__dirname, '../../uploads');
const ALLOWED_EXTS = ['.pdf', '.jpg', '.jpeg', '.png'];

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    cb(null, UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    // Unguessable name: time + 16 random bytes. The extension is normalised to lower case.
    const unique = `${Date.now()}-${crypto.randomBytes(16).toString('hex')}`;
    cb(null, unique + path.extname(file.originalname).toLowerCase());
  },
});

const badFile = (message) => Object.assign(new Error(message), { status: 400 });

const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  if (!ALLOWED_EXTS.includes(ext)) return cb(badFile('Only PDF, JPG and PNG files are allowed'), false);
  // Some phone browsers send camera files as application/octet-stream. The content
  // check below (magic bytes) decides what the file really is.
  if (file.mimetype === 'application/pdf' || file.mimetype.startsWith('image/') || file.mimetype === 'application/octet-stream') return cb(null, true);
  return cb(badFile('Only PDF, JPG and PNG files are allowed'), false);
};

const engine = multer({
  storage,
  fileFilter,
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 50 },
});

// The extension and the browser's MIME type are claims. Check the first bytes of the
// stored file too, so an HTML or script file renamed to .pdf is refused.
const SIGNATURES = {
  '.pdf': [[0x25, 0x50, 0x44, 0x46]], // %PDF
  '.png': [[0x89, 0x50, 0x4e, 0x47]],
  '.jpg': [[0xff, 0xd8, 0xff]],
  '.jpeg': [[0xff, 0xd8, 0xff]],
};

function verifyContent(req, res, next) {
  if (!req.file) return next();
  const ext = path.extname(req.file.filename).toLowerCase();
  let head;
  try {
    const fd = fs.openSync(req.file.path, 'r');
    head = Buffer.alloc(8);
    fs.readSync(fd, head, 0, 8, 0);
    fs.closeSync(fd);
  } catch {
    return next(badFile('Could not read the uploaded file'));
  }
  const okSig = (SIGNATURES[ext] || []).some((sig) => sig.every((b, i) => head[i] === b));
  if (!okSig) return next(badFile('The file content does not match its type. Upload a real PDF, JPG or PNG.'));
  return next();
}

// Translate multer's own errors (too big, too many files) into clear 400 answers.
const wrap = (mw) => (req, res, next) => mw(req, res, (err) => {
  if (!err) return next();
  if (err instanceof multer.MulterError) {
    return next(badFile(err.code === 'LIMIT_FILE_SIZE' ? 'File is too large (max 10 MB)' : `Upload refused: ${err.message}`));
  }
  return next(err);
});

// Same call shape as multer: upload.single('field') → middleware chain.
module.exports = {
  single: (field) => [wrap(engine.single(field)), verifyContent, rejectHugeStrings],
  UPLOAD_DIR,
};
