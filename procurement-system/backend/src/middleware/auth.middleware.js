const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../config/env');
const prisma = require('../config/db');
const {
  ABSOLUTE_MS, REFRESH_AFTER_MS, issueSession, clearSession, readCookie,
} = require('../utils/session');

const denied = (res, message) => {
  clearSession(res);
  return res.status(401).json({ success: false, message, code: 'SESSION_ENDED' });
};

// The session token lives in an httpOnly cookie (utils/session.js). Role, department and
// vendor link are read from the database on every request, so a role change, department
// move or deactivation applies at once, without a new login.
const requireAuth = async (req, res, next) => {
  const token = readCookie(req);
  if (!token) return res.status(401).json({ success: false, message: 'Please log in', code: 'NO_SESSION' });

  let claims;
  try {
    claims = jwt.verify(token, JWT_SECRET);
  } catch (err) {
    return denied(res, err.name === 'TokenExpiredError'
      ? 'You were signed out after a period of inactivity. Please log in again.'
      : 'Your session is not valid. Please log in again.');
  }
  if (!claims.st || Date.now() - claims.st > ABSOLUTE_MS) {
    return denied(res, 'Your session reached its 12-hour limit. Please log in again.');
  }
  // Tokens from before session ids existed cannot be revoked: make them log in once more.
  if (!claims.sid) return denied(res, 'Your session is not valid. Please log in again.');

  try {
    const [current, revoked] = await Promise.all([prisma.user.findUnique({
      where: { user_id: claims.user_id },
      select: {
        user_id: true, name: true, email: true, role_id: true, department: true, is_active: true, token_version: true,
        role: { select: { role_name: true } },
        vendor: { select: { vendor_id: true } },
      },
    }), prisma.revokedSession.findUnique({ where: { sid: claims.sid }, select: { sid: true } })]);
    if (revoked) return denied(res, 'You signed out. Please log in again.');
    if (!current || !current.is_active) return denied(res, 'Account is inactive. Please contact the administrator.');
    if ((current.token_version || 0) !== (claims.tv || 0)) {
      return denied(res, 'Your password or access changed. Please log in again.');
    }

    req.user = {
      user_id: current.user_id,
      name: current.name,
      email: current.email,
      role: current.role?.role_name,
      role_id: current.role_id,
      department: current.department,
      vendor_id: current.vendor?.vendor_id || null,
      token_version: current.token_version || 0,
      session_started: claims.st,
      session_id: claims.sid,
    };

    // Slide the idle window on real activity only. Background polls leave it alone.
    const background = req.headers['x-background'] === '1';
    if (!background && Date.now() - claims.iat * 1000 > REFRESH_AFTER_MS) {
      issueSession(res, req.user, claims.st, claims.sid);
    }
    return next();
  } catch (err) {
    return next(err);
  }
};

const requireRole = (...roles) => (req, res, next) => {
  if (!req.user)
    return res.status(401).json({ success: false, message: 'Not authenticated' });
  if (!roles.includes(req.user.role))
    return res.status(403).json({
      success: false,
      message: 'You do not have access to this action',
    });
  next();
};

// Cookie sessions need CSRF protection. Every state-changing API call must carry
// X-Requested-With: XMLHttpRequest. A cross-site form cannot set that header, and a
// cross-site script cannot send it without a CORS preflight, which the CORS allowlist refuses.
const requireAjaxHeader = (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.headers['x-requested-with'] !== 'XMLHttpRequest') {
    return res.status(403).json({ success: false, message: 'Request blocked (missing CSRF header)' });
  }
  return next();
};

module.exports = { requireAuth, requireRole, requireAjaxHeader };
