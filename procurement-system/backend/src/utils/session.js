// Login sessions (v7): a signed token in an httpOnly cookie, never readable by page scripts.
//   * Idle limit: 30 minutes (watchman: 4 hours). Each foreground request slides it.
//     Background polls (header X-Background: 1) do not, so an open tab still times out.
//   * Absolute limit: 12 hours after login, whatever the activity.
//   * The token carries the user's token_version. Bumping it (password change, reset,
//     deactivation) ends every session of that user at the next request.
//   * Each login gets a random session id (sid). Logout stores it in RevokedSession, so
//     that one session ends on the server too, even if a copy of the cookie exists.
//     Other devices of the same user stay signed in.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../config/env');

const COOKIE = 'ps_sid';
const MINUTE = 60 * 1000;
const ABSOLUTE_MS = 12 * 60 * MINUTE;
const IDLE_MS = { default: 30 * MINUTE, Watchman: 4 * 60 * MINUTE };
// Re-sign at most once a minute, not on every request.
const REFRESH_AFTER_MS = MINUTE;

const idleFor = (role) => IDLE_MS[role] || IDLE_MS.default;

const secureCookies = () => process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === '1';

function cookieOptions(maxAge) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookies(),
    path: '/api',
    maxAge,
  };
}

const newSessionId = () => crypto.randomBytes(18).toString('base64url');

// user: { user_id, role, token_version }. started: ms timestamp of the login.
// sid: keep the same id when sliding or re-issuing a session; omit it for a new login.
function issueSession(res, user, started = Date.now(), sid = newSessionId()) {
  const left = Math.max(0, started + ABSOLUTE_MS - Date.now());
  const ttl = Math.min(idleFor(user.role), left);
  const token = jwt.sign(
    { user_id: user.user_id, tv: user.token_version || 0, st: started, sid },
    JWT_SECRET,
    { expiresIn: Math.max(1, Math.floor(ttl / 1000)) },
  );
  res.cookie(COOKIE, token, cookieOptions(ttl));
  return { idle_ms: idleFor(user.role), expires_at: new Date(started + ABSOLUTE_MS).toISOString() };
}

function clearSession(res) {
  const { maxAge, ...opts } = cookieOptions(0);
  res.clearCookie(COOKIE, opts);
}

function readCookie(req, name = COOKIE) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

module.exports = {
  COOKIE,
  ABSOLUTE_MS,
  REFRESH_AFTER_MS,
  idleFor,
  issueSession,
  clearSession,
  readCookie,
};
