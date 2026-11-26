// npm test — end-to-end API tests on a throwaway database.
//   1. Create <db>_test next to the real database (dropped first if it exists).
//   2. prisma migrate deploy + seed (demo accounts, password demo1234).
//   3. Start the API on TEST_PORT (default 5055) with SMTP blanked, so no real email is
//      ever sent, and with the scheduler off.
//   4. node --test tests/   5. Stop the API and drop the test database (KEEP_TEST_DB=1 keeps it).
// The real database is never touched: every step uses the _test URL.
require('dotenv').config();
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = process.env.TEST_PORT || '5055';

function pgBin(exe) {
  if (process.env.PG_BIN) return path.join(process.env.PG_BIN, exe);
  if (process.platform === 'win32') {
    const root = 'C:\\Program Files\\PostgreSQL';
    if (fs.existsSync(root)) {
      const v = fs.readdirSync(root).filter((x) => /^\d+$/.test(x)).sort((a, b) => b - a)[0];
      if (v) return path.join(root, v, 'bin', `${exe}.exe`);
    }
  }
  return exe;
}

const real = new URL(process.env.DATABASE_URL);
const testName = `${real.pathname.replace(/^\//, '')}_test`;
const testUrl = new URL(real); testUrl.pathname = `/${testName}`;
const admin = new URL(real); admin.pathname = '/postgres'; admin.searchParams.delete('schema');

if (testUrl.toString() === real.toString()) throw new Error('Refusing to test against the real database');

const env = {
  ...process.env,
  DATABASE_URL: testUrl.toString(),
  SMTP_USER: '', SMTP_PASS: '', SMTP_HOST: '', BREVO_API_KEY: '', MAIL_FROM_EMAIL: '',
  DISABLE_SCHEDULER: '1',
  AUTH_RATE_LIMIT: '100000',
  GATE_RATE_LIMIT: '100000',
  NODE_ENV: 'test',
  PORT,
  FRONTEND_URL: 'http://localhost:5173',
};

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, env, stdio: opts.quiet ? 'pipe' : 'inherit', shell: opts.shell || false });
  if (r.status !== 0) {
    if (opts.quiet) process.stderr.write(`${r.stdout || ''}${r.stderr || ''}`);
    throw new Error(`${cmd} ${args.join(' ')} failed (${r.status})`);
  }
}

const sql = (q) => run(pgBin('psql'), [admin.toString(), '-q', '-v', 'ON_ERROR_STOP=1', '-c', q], { quiet: true });

async function waitForServer(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('API did not start');
}

(async () => {
  let server;
  let code = 1;
  try {
    console.log(`[test] fresh database ${testName}`);
    sql(`DROP DATABASE IF EXISTS "${testName}" WITH (FORCE)`);
    sql(`CREATE DATABASE "${testName}"`);
    run('npx', ['prisma', 'migrate', 'deploy'], { quiet: true, shell: true });
    run('node', ['prisma/seed.js'], { quiet: true });

    console.log(`[test] API on port ${PORT}`);
    server = spawn('node', ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const log = fs.createWriteStream(path.join(ROOT, 'tests', '.server.log'));
    server.stdout.pipe(log);
    server.stderr.pipe(log);
    await waitForServer();

    const files = process.argv.slice(2).length ? process.argv.slice(2) : ['tests/*.test.js'];
    const t = spawnSync('node', ['--test', '--test-concurrency=1', ...files], {
      cwd: ROOT, stdio: 'inherit', env: { ...env, API_URL: `http://127.0.0.1:${PORT}/api` },
    });
    code = t.status;
  } catch (err) {
    console.error('[test]', err.message);
  } finally {
    if (server) server.kill();
    await new Promise((r) => setTimeout(r, 500));
    if (process.env.KEEP_TEST_DB !== '1') {
      try { sql(`DROP DATABASE IF EXISTS "${testName}" WITH (FORCE)`); } catch (e) { console.error('[test] could not drop test DB:', e.message); }
    }
    process.exit(code);
  }
})();
