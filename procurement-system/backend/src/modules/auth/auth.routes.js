require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const bcrypt = require('../../utils/password'); // lazy-loads bcrypt
const prisma = require('../../config/db');
const { JWT_SECRET } = require('../../config/env');
const { ok, fail } = require('../../utils/response');
const { requireAuth, requireRole } = require('../../middleware/auth.middleware');
const { sendMail, sendNotice } = require('../../utils/mailer');
const { issueSession, clearSession, idleFor, readCookie, ABSOLUTE_MS } = require('../../utils/session');
const { FRONTEND_URL } = require('../../utils/orderCycle');

const router = express.Router();

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error('[SECURITY] JWT_SECRET must be at least 32 characters');
  process.exit(1);
}

const MAX_FAILED = 5;
const LOCK_MS = 15 * 60 * 1000;
const RESET_MS = 30 * 60 * 1000;
const INVALID = 'Invalid email or password';

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.AUTH_RATE_LIMIT || '50', 10),
  message: { success: false, message: 'Too many attempts from this device. Please wait 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Compared against when the email is unknown, so a missing account takes as long to
// answer as a wrong password (no timing hint about which emails exist).
let dummyHash = null;
const getDummyHash = async () => dummyHash || (dummyHash = await bcrypt.hash('not-a-real-password', 12));

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

// Password rules shared by change, reset and invite. bcrypt reads only 72 bytes.
function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Password must be at least 8 characters';
  if (Buffer.byteLength(pw) > 72) return 'Password is too long (max 72 bytes)';
  return null;
}

const PROFILE_INCLUDE = { role: true, vendor: { select: { vendor_id: true } } };

const profileOf = (user) => ({
  user_id: user.user_id,
  name: user.name,
  email: user.email,
  role: user.role.role_name,
  role_id: user.role_id,
  department: user.department,
  vendor_id: user.vendor?.vendor_id || null,
});

async function audit(userId, action, value) {
  try {
    await prisma.auditLog.create({ data: { user_id: userId, table_name: 'Auth', action, new_value: value } });
  } catch (err) {
    console.error('[AUDIT LOG ERROR]', err.message);
  }
}

// ── POST /login ──────────────────────────────────────────────
// Every failure answers "Invalid email or password", except a locked account, which says
// when to try again. 5 wrong passwords lock the account for 15 minutes.
router.post('/login', authLimiter, async (req, res, next) => {
  try {
    const email = str(req.body?.email, 254).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password) return fail(res, 'Email and password are required');

    const user = await prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      include: PROFILE_INCLUDE,
    });
    const now = new Date();

    if (user?.locked_until && user.locked_until > now) {
      const mins = Math.ceil((user.locked_until - now) / 60000);
      return fail(res, `Too many wrong passwords. Try again in ${mins} minute${mins === 1 ? '' : 's'}, or use "Forgot password".`, 423);
    }

    const match = await bcrypt.compare(password.slice(0, 200), user?.password || await getDummyHash());
    if (!user || !match || !user.is_active) {
      if (user && !match) {
        const failed = (user.failed_logins || 0) + 1;
        const lock = failed >= MAX_FAILED;
        await prisma.user.update({
          where: { user_id: user.user_id },
          data: lock ? { failed_logins: 0, locked_until: new Date(now.getTime() + LOCK_MS) } : { failed_logins: failed },
        });
        await audit(user.user_id, lock ? 'LOGIN_LOCKED' : 'LOGIN_FAILED', { failed });
        if (lock) return fail(res, 'Too many wrong passwords. Try again in 15 minutes, or use "Forgot password".', 423);
      }
      return fail(res, INVALID, 401);
    }

    if (user.failed_logins || user.locked_until) {
      await prisma.user.update({ where: { user_id: user.user_id }, data: { failed_logins: 0, locked_until: null } });
    }
    const profile = profileOf(user);
    const session = issueSession(res, { ...profile, token_version: user.token_version });
    await audit(user.user_id, 'LOGIN', { role: profile.role });
    return ok(res, { user: profile, session }, 'Login successful');
  } catch (err) {
    next(err);
  }
});

// ── POST /logout ─────────────────────────────────────────────
// Ends this session on the server as well (RevokedSession), then clears the cookie.
// An expired or broken cookie is simply cleared. Old revocations are pruned here.
router.post('/logout', async (req, res, next) => {
  try {
    const token = readCookie(req);
    let claims = null;
    if (token) {
      try { claims = jwt.verify(token, JWT_SECRET); } catch { claims = null; }
    }
    if (claims?.sid && claims.st) {
      await prisma.revokedSession.upsert({
        where: { sid: claims.sid },
        create: { sid: claims.sid, user_id: claims.user_id, expires_at: new Date(claims.st + ABSOLUTE_MS) },
        update: {},
      });
      await prisma.revokedSession.deleteMany({ where: { expires_at: { lt: new Date() } } });
    }
    clearSession(res);
    return ok(res, null, 'Signed out');
  } catch (err) {
    return next(err);
  }
});

// ── GET /me — who is signed in, and the session limits ───────
router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { user_id: req.user.user_id }, include: PROFILE_INCLUDE });
    if (!user) return fail(res, 'User not found', 404);
    return ok(res, {
      ...profileOf(user),
      session: {
        idle_ms: idleFor(req.user.role),
        expires_at: new Date(req.user.session_started + ABSOLUTE_MS).toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/test-email', requireAuth, requireRole('Admin'), async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { user_id: req.user.user_id } });
    if (!user) return fail(res, 'User not found', 404);
    const html = '<p style="font-family:Arial">This is a test email from the MLRIT procurement system. If you received this, email is working.</p>';
    const result = await sendMail(user.email, 'Procurement — email test', html);
    if (result.success === false) {
      return res.status(500).json({ success: false, message: 'Failed to send email. Check BREVO_API_KEY and MAIL_FROM_EMAIL (or the SMTP settings).' });
    }
    return res.json({
      success: true,
      message: result.stubbed
        ? 'Email is not configured. Delivery was stubbed.'
        : 'Test email sent successfully.',
      result: { ...result, to: user.email },
    });
  } catch (err) {
    next(err);
  }
});

// ── PUT /change-password — ends every other session ─────────
router.put('/change-password', requireAuth, async (req, res, next) => {
  try {
    const current = typeof req.body?.current_password === 'string' ? req.body.current_password : '';
    const next_ = req.body?.new_password;
    const problem = passwordProblem(next_);
    if (problem) return fail(res, problem, 400);
    if (current === next_) return fail(res, 'New password must be different from current password', 400);

    const user = await prisma.user.findUnique({ where: { user_id: req.user.user_id } });
    if (!user) return fail(res, 'User not found', 404);
    if (!(await bcrypt.compare(current, user.password))) return fail(res, 'Current password is incorrect', 400);

    const updated = await prisma.user.update({
      where: { user_id: user.user_id },
      data: { password: await bcrypt.hash(next_, 12), token_version: { increment: 1 } },
    });
    // Keep this device signed in; every other session ends.
    issueSession(res, { ...req.user, token_version: updated.token_version }, req.user.session_started, req.user.session_id);
    await audit(user.user_id, 'PASSWORD_CHANGED', {});
    return ok(res, null, 'Password changed. Other devices were signed out.');
  } catch (err) {
    next(err);
  }
});

// ── Forgot password ──────────────────────────────────────────
// POST /forgot-password { email } always gives the same answer, so it cannot be used to
// find out which emails have accounts. The emailed link works once, for 30 minutes.
// Only a SHA-256 of the token is stored.
router.post('/forgot-password', authLimiter, async (req, res, next) => {
  try {
    const email = str(req.body?.email, 254).toLowerCase();
    const answer = 'If an account exists for this email, a reset link is on its way. It works for 30 minutes.';
    if (!email) return fail(res, 'Enter your email', 400);
    const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, is_active: true } });
    if (user) {
      const token = crypto.randomBytes(32).toString('hex');
      await prisma.user.update({
        where: { user_id: user.user_id },
        data: { reset_token_hash: sha256(token), reset_expires_at: new Date(Date.now() + RESET_MS) },
      });
      sendNotice({
        to: user.email,
        subject: 'Reset your password',
        heading: 'Reset your password',
        intro: 'Someone asked to reset the password for this account. If it was not you, ignore this email: your password stays the same.',
        rows: [['Account', user.email], ['Link valid for', '30 minutes, one use']],
        cta: { label: 'Choose a new password', url: `${FRONTEND_URL()}/reset-password/${token}` },
      }).catch((err) => console.warn('[RESET] email failed:', err.message));
      await audit(user.user_id, 'PASSWORD_RESET_REQUESTED', {});
    }
    return ok(res, null, answer);
  } catch (err) { next(err); }
});

async function findReset(token) {
  if (!/^[a-f0-9]{64}$/.test(String(token || ''))) return null;
  const user = await prisma.user.findUnique({ where: { reset_token_hash: sha256(token) } });
  if (!user || !user.is_active || !user.reset_expires_at || user.reset_expires_at < new Date()) return null;
  return user;
}

const maskEmail = (e) => e.replace(/^(.{1,2})[^@]*(@.*)$/, (_, a, b) => `${a}***${b}`);

router.get('/reset-password/:token', authLimiter, async (req, res, next) => {
  try {
    const user = await findReset(req.params.token);
    if (!user) return fail(res, 'This reset link is invalid or has expired. Ask for a new one.', 404);
    return ok(res, { email: maskEmail(user.email) });
  } catch (err) { next(err); }
});

router.post('/reset-password/:token', authLimiter, async (req, res, next) => {
  try {
    const user = await findReset(req.params.token);
    if (!user) return fail(res, 'This reset link is invalid or has expired. Ask for a new one.', 404);
    const problem = passwordProblem(req.body?.password);
    if (problem) return fail(res, problem, 400);
    // Single use: the guarded update succeeds only while the token is still stored.
    const done = await prisma.user.updateMany({
      where: { user_id: user.user_id, reset_token_hash: sha256(req.params.token) },
      data: {
        password: await bcrypt.hash(req.body.password, 12),
        reset_token_hash: null, reset_expires_at: null,
        failed_logins: 0, locked_until: null,
        token_version: { increment: 1 },
      },
    });
    if (!done.count) return fail(res, 'This reset link was already used. Ask for a new one.', 409);
    await audit(user.user_id, 'PASSWORD_RESET', {});
    return ok(res, null, 'Password changed. You can log in now.');
  } catch (err) { next(err); }
});

// ── Vendor invite (RFQ sent to an unregistered email) ────────
// The invite link gives instant access: set name + password, then quote.
async function findInvite(token) {
  if (!/^[a-f0-9]{64}$/.test(String(token || ''))) return null;
  const vendor = await prisma.vendor.findUnique({ where: { invite_token: token } });
  if (!vendor || vendor.user_id) return null;
  if (vendor.invite_expires_at && vendor.invite_expires_at < new Date()) return null;
  return vendor;
}

router.get('/vendor-invite/:token', authLimiter, async (req, res, next) => {
  try {
    const vendor = await findInvite(req.params.token);
    if (!vendor) return fail(res, 'This invite link is invalid or has expired', 404);
    const rfqs = await prisma.vendorRFQ.count({ where: { vendor_id: vendor.vendor_id } });
    return ok(res, { email: vendor.email, vendor_name: vendor.vendor_name, open_rfqs: rfqs });
  } catch (err) { next(err); }
});

router.post('/vendor-invite/:token', authLimiter, async (req, res, next) => {
  try {
    const vendor = await findInvite(req.params.token);
    if (!vendor) return fail(res, 'This invite link is invalid or has expired', 404);

    const name = str(req.body?.name, 120);
    const company = str(req.body?.company_name, 200);
    const phone = str(req.body?.phone, 20);
    const { password } = req.body || {};
    if (!name) return fail(res, 'Contact name is required', 400);
    if (!company) return fail(res, 'Company name is required', 400);
    const problem = passwordProblem(password);
    if (problem) return fail(res, problem, 400);
    if (await prisma.user.findFirst({ where: { email: { equals: vendor.email, mode: 'insensitive' } } })) {
      return fail(res, 'An account with this email already exists. Please log in.', 400);
    }
    const vendorRole = await prisma.role.findUnique({ where: { role_name: 'Vendor' } });
    if (!vendorRole) return fail(res, 'Vendor role not configured', 500);

    const hash = await bcrypt.hash(password, 12);
    const user = await prisma.$transaction(async (tx) => {
      // Claim the invite: a second submit of the same link finds the token gone.
      const claimed = await tx.vendor.updateMany({
        where: { vendor_id: vendor.vendor_id, invite_token: req.params.token, user_id: null },
        data: { invite_token: null, invite_expires_at: null },
      });
      if (!claimed.count) throw Object.assign(new Error('This invite link was already used. Please log in.'), { status: 409 });
      const created = await tx.user.create({
        data: { role_id: vendorRole.role_id, name, email: vendor.email.toLowerCase(), password: hash, phone: phone || null },
      });
      await tx.vendor.update({
        where: { vendor_id: vendor.vendor_id },
        data: { user_id: created.user_id, vendor_name: company, company_name: company, phone: phone || vendor.phone, status: 'active' },
      });
      return created;
    });

    const profile = {
      user_id: user.user_id,
      name: user.name,
      email: user.email,
      role: 'Vendor',
      role_id: user.role_id,
      department: null,
      vendor_id: vendor.vendor_id,
    };
    const session = issueSession(res, { ...profile, token_version: 0 });
    return ok(res, { user: profile, session }, 'Account ready');
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
});

module.exports = router;
