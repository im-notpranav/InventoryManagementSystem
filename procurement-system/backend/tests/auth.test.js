// Login, sessions, CSRF, lockout, password reset.
const { test } = require('node:test');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { assert, prisma, Client, as, USERS, PASSWORD } = require('./helpers');

const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

test('login and session cookie', async (t) => {
  await t.test('cookie is httpOnly, SameSite=Lax, scoped to /api; no token in the body', async () => {
    const c = new Client();
    const r = await c.login(USERS.hodCsm);
    assert.equal(r.status, 200);
    assert.equal(r.data.token, undefined);
    assert.match(c.lastSetCookie, /HttpOnly/i);
    assert.match(c.lastSetCookie, /SameSite=Lax/i);
    assert.match(c.lastSetCookie, /Path=\/api/i);
    assert.equal(r.data.session.idle_ms, 30 * 60 * 1000);
  });

  await t.test('watchman gets the longer 4-hour idle limit', async () => {
    const c = new Client();
    const r = await c.login(USERS.watchman);
    assert.equal(r.data.session.idle_ms, 4 * 60 * 60 * 1000);
  });

  await t.test('email is case-insensitive and trimmed', async () => {
    const r = await new Client().login(`  ${USERS.hodCse.toUpperCase()} `);
    assert.equal(r.status, 200, r.message);
  });

  await t.test('unknown email and wrong password give the same answer', async () => {
    const a = await new Client().login('nobody@nowhere.example', 'whatever12');
    const b = await new Client().login(USERS.facultyCse, 'wrong-password');
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.equal(a.message, b.message);
    await prisma.user.update({ where: { email: USERS.facultyCse }, data: { failed_logins: 0 } });
  });

  await t.test('non-string credentials are refused cleanly (no 500)', async () => {
    const r = await new Client().post('/auth/login', { json: { email: { $ne: '' }, password: ['x'] } });
    assert.equal(r.status, 400);
  });

  await t.test('no cookie → 401; garbage cookie → 401 and the cookie is cleared', async () => {
    let r = await new Client().get('/auth/me');
    assert.equal(r.status, 401);
    const c = new Client();
    c.cookie = 'ps_sid=not.a.jwt';
    r = await c.get('/auth/me');
    assert.equal(r.status, 401);
    assert.equal(c.cookie, null, 'server cleared the cookie');
  });

  await t.test('a Bearer token is no longer accepted (cookie only)', async () => {
    const c = await as('hodCsm');
    const token = c.cookie.split('=')[1];
    const r = await new Client().get('/auth/me', { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(r.status, 401);
  });

  await t.test('logout clears the session', async () => {
    const c = await as('hodCsm');
    await c.post('/auth/logout', { json: {} });
    assert.equal(c.cookie, null);
    const r = await c.get('/auth/me');
    assert.equal(r.status, 401);
  });

  await t.test('logout ends that session on the server: a copied cookie stops working', async () => {
    const c = await as('hodCsm');
    const copy = c.cookie;
    const other = await as('hodCsm'); // the same user on a second device
    await c.post('/auth/logout', { json: {} });
    const thief = new Client();
    thief.cookie = copy;
    const r = await thief.get('/auth/me');
    assert.equal(r.status, 401);
    assert.match(r.message, /signed out/);
    const o = await other.get('/auth/me');
    assert.equal(o.status, 200, 'the other device stays signed in');
  });

  await t.test('each login gets its own session id', async () => {
    const a = await as('hodCsm');
    const b = await as('hodCsm');
    const sa = jwt.decode(a.cookie.split('=')[1]).sid;
    const sb = jwt.decode(b.cookie.split('=')[1]).sid;
    assert.ok(sa && sb && sa !== sb);
  });

  await t.test('a token without a session id is refused', async () => {
    const user = await prisma.user.findUnique({ where: { email: USERS.hodCsm } });
    const token = jwt.sign({ user_id: user.user_id, tv: user.token_version, st: Date.now() }, process.env.JWT_SECRET, { expiresIn: 600 });
    const c = new Client();
    c.cookie = `ps_sid=${token}`;
    assert.equal((await c.get('/auth/me')).status, 401);
  });
});

test('CSRF: state-changing calls need X-Requested-With', async () => {
  const c = await as('hodCsm');
  const r = await c.post('/auth/logout', { json: {}, csrf: false });
  assert.equal(r.status, 403);
  const g = await c.get('/auth/me', { csrf: false });
  assert.equal(g.status, 200, 'GET is fine without the header');
});

test('session limits', async (t) => {
  const user = await prisma.user.findUnique({ where: { email: USERS.hodCsm } });

  await t.test('12-hour absolute limit', async () => {
    const old = Date.now() - 13 * 3600 * 1000;
    const token = jwt.sign({ user_id: user.user_id, tv: user.token_version, st: old }, process.env.JWT_SECRET, { expiresIn: 600 });
    const c = new Client();
    c.cookie = `ps_sid=${token}`;
    const r = await c.get('/auth/me');
    assert.equal(r.status, 401);
    assert.match(r.message, /12-hour/);
  });

  await t.test('idle timeout (expired token)', async () => {
    const token = jwt.sign({ user_id: user.user_id, tv: user.token_version, st: Date.now(), exp: Math.floor(Date.now() / 1000) - 5 }, process.env.JWT_SECRET);
    const c = new Client();
    c.cookie = `ps_sid=${token}`;
    const r = await c.get('/auth/me');
    assert.equal(r.status, 401);
    assert.match(r.message, /inactivity/);
  });

  await t.test('foreground requests slide the idle window; background polls do not', async () => {
    const st = Date.now();
    const iat = Math.floor(Date.now() / 1000) - 120; // issued 2 minutes ago
    const sid = crypto.randomBytes(18).toString('base64url');
    const token = jwt.sign({ user_id: user.user_id, tv: user.token_version, st, iat, sid }, process.env.JWT_SECRET, { expiresIn: 1800 });
    const c = new Client();
    c.cookie = `ps_sid=${token}`;
    await c.get('/notifications', { background: true });
    assert.equal(c.cookie, `ps_sid=${token}`, 'background poll did not refresh');
    await c.get('/auth/me');
    assert.notEqual(c.cookie, `ps_sid=${token}`, 'real activity refreshed the cookie');
    const claims = jwt.decode(c.cookie.split('=')[1]);
    assert.equal(claims.st, st, 'session start is kept, so the 12-hour limit still applies');
    assert.equal(claims.sid, sid, 'the session id is kept, so logout can still end it');
  });
});

test('password change ends other sessions, keeps this one', async () => {
  const email = USERS.facultyCse;
  const a = await as('facultyCse');
  const b = await as('facultyCse');
  let r = await a.put('/auth/change-password', { json: { current_password: PASSWORD, new_password: 'NewPassw0rd!' } });
  assert.equal(r.status, 200, r.message);
  assert.equal((await a.get('/auth/me')).status, 200, 'this device stays signed in');
  assert.equal((await b.get('/auth/me')).status, 401, 'other device signed out');
  r = await a.put('/auth/change-password', { json: { current_password: 'NewPassw0rd!', new_password: PASSWORD } });
  assert.equal(r.status, 200, r.message);
  assert.equal((await new Client().login(email)).status, 200);
});

test('admin reset and deactivation end the user\'s sessions', async () => {
  const admin = await as('admin');
  const target = await prisma.user.findUnique({ where: { email: USERS.facultyCse } });
  const victim = await as('facultyCse');
  let r = await admin.put(`/users/${target.user_id}/reset-password`, { json: { new_password: PASSWORD } });
  assert.equal(r.status, 200, r.message);
  assert.equal((await victim.get('/auth/me')).status, 401);

  const again = await as('facultyCse');
  r = await admin.put(`/users/${target.user_id}`, { json: { is_active: false } });
  assert.equal(r.status, 200, r.message);
  assert.equal((await again.get('/auth/me')).status, 401);
  assert.equal((await new Client().login(USERS.facultyCse)).status, 401, 'inactive account cannot log in');
  r = await admin.put(`/users/${target.user_id}`, { json: { is_active: true } });
  assert.equal(r.status, 200, r.message);
});

test('lockout after 5 wrong passwords', async () => {
  const email = USERS.facultyCse;
  for (let i = 0; i < 4; i += 1) {
    const r = await new Client().login(email, 'bad-password');
    assert.equal(r.status, 401);
  }
  let r = await new Client().login(email, 'bad-password');
  assert.equal(r.status, 423, 'fifth failure locks');
  r = await new Client().login(email);
  assert.equal(r.status, 423, 'even the right password waits while locked');
  await prisma.user.update({ where: { email }, data: { locked_until: null, failed_logins: 0 } });
  r = await new Client().login(email);
  assert.equal(r.status, 200);
});

test('forgot password and one-time reset link', async (t) => {
  const email = USERS.facultyCse;

  await t.test('same answer for known and unknown emails', async () => {
    const a = await new Client().post('/auth/forgot-password', { json: { email } });
    const b = await new Client().post('/auth/forgot-password', { json: { email: 'ghost@nowhere.example' } });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(a.message, b.message);
    const u = await prisma.user.findUnique({ where: { email } });
    assert.ok(u.reset_token_hash && u.reset_token_hash.length === 64, 'only a hash is stored');
  });

  await t.test('link works once, ends old sessions, clears a lockout', async () => {
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.user.update({
      where: { email },
      data: { reset_token_hash: sha256(token), reset_expires_at: new Date(Date.now() + 600000), locked_until: new Date(Date.now() + 600000) },
    });
    const old = new Client();
    const u = await prisma.user.findUnique({ where: { email } });
    old.cookie = `ps_sid=${jwt.sign({ user_id: u.user_id, tv: u.token_version, st: Date.now(), sid: crypto.randomBytes(18).toString('base64url') }, process.env.JWT_SECRET, { expiresIn: 600 })}`;
    assert.equal((await old.get('/auth/me')).status, 200);

    let r = await new Client().get(`/auth/reset-password/${token}`);
    assert.equal(r.status, 200);
    assert.match(r.data.email, /\*\*\*/, 'email is masked');
    r = await new Client().post(`/auth/reset-password/${token}`, { json: { password: 'short' } });
    assert.equal(r.status, 400);
    r = await new Client().post(`/auth/reset-password/${token}`, { json: { password: PASSWORD } });
    assert.equal(r.status, 200, r.message);
    r = await new Client().post(`/auth/reset-password/${token}`, { json: { password: PASSWORD } });
    assert.equal(r.status, 404, 'second use refused');
    assert.equal((await old.get('/auth/me')).status, 401, 'old session ended');
    assert.equal((await new Client().login(email)).status, 200, 'lockout cleared');
  });

  await t.test('expired link refused', async () => {
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.user.update({ where: { email }, data: { reset_token_hash: sha256(token), reset_expires_at: new Date(Date.now() - 1000) } });
    const r = await new Client().post(`/auth/reset-password/${token}`, { json: { password: PASSWORD } });
    assert.equal(r.status, 404);
  });
});
