require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const bootStart = Date.now();
const prisma = require('./src/config/db');
// Open the DB connection while the routes load, so the first request after a
// restart does not pay for it (~0.5 s).
const dbReady = prisma.$connect().catch((err) => console.error('[DB] Connection failed:', err.message));

const routes = require('./src/routes/index');
const { errorMiddleware } = require('./src/middleware/error.middleware');
const { requireAjaxHeader } = require('./src/middleware/auth.middleware');
const { cleanupFailedUploads, rejectHugeStrings } = require('./src/middleware/request.middleware');
const { startScheduler } = require('./src/utils/scheduler');

const app = express();
const PORT = process.env.PORT || 5000;
app.disable('x-powered-by');
// The API sits behind the Vite dev server (or a reverse proxy) on the same machine.
// Trust X-Forwarded-For only from loopback, so rate limits see the real device address.
// On a host such as Render, set TRUST_PROXY=1: a number is a count of proxy hops
// (Express reads the text "1" as an IP address, so it is converted here).
const trustProxy = process.env.TRUST_PROXY || 'loopback';
app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);

// The built frontend (npm run build in frontend/) is served from here too, so the
// app and the API share one address and the session cookie stays first-party.
// Set SERVE_FRONTEND=0 to turn it off.
const DIST = path.join(__dirname, '..', 'frontend', 'dist');
const DIST_INDEX = path.join(DIST, 'index.html');
const serveFrontend = process.env.SERVE_FRONTEND !== '0' && fs.existsSync(DIST_INDEX);

// index.html carries one inline script (theme before first paint) and one inline
// onload handler (fonts). Allow exactly those by hash instead of 'unsafe-inline'.
function inlineHashes() {
  if (!serveFrontend) return { scripts: [], handlers: [] };
  // The HTML parser turns CRLF into LF before the browser hashes a script, so hash
  // the same text (a Windows checkout has CRLF on disk).
  const html = fs.readFileSync(DIST_INDEX, 'utf8').replace(/\r\n?/g, '\n');
  const hash = (code) => `'sha256-${crypto.createHash('sha256').update(code, 'utf8').digest('base64')}'`;
  return {
    scripts: [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => hash(m[1])),
    handlers: [...html.matchAll(/\son[a-z]+="([^"]*)"/gi)].map((m) => hash(m[1])),
  };
}
const inline = inlineHashes();

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      'script-src': ["'self'", ...inline.scripts, ...(inline.handlers.length ? ["'unsafe-hashes'", ...inline.handlers] : [])],
      // Handlers fall back to script-src above (Safari support for -attr is patchy).
      'script-src-attr': null,
      'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
      'img-src': ["'self'", 'data:', 'blob:'],
      'media-src': ["'self'", 'blob:'],
      'connect-src': ["'self'"],
      'frame-ancestors': ["'none'"],
      'object-src': ["'none'"],
      // Every asset is same-origin; upgrading would break a plain-http local run.
      'upgrade-insecure-requests': null,
    },
  },
}));

app.use(cors({
  origin: (origin, callback) => {
    const allowed = [
      (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, ''),
      'http://localhost:3000',
    ];
    // In development Vite moves to the next free port (5174, 5175, …) when 5173 is
    // taken, so accept any localhost port outside production. Also accept private
    // network addresses: the gate phone opens the app as http://<this PC's IP>:5173.
    const isLocalDev = process.env.NODE_ENV !== 'production'
      && /^https?:\/\/(localhost|127\.0\.0\.1|10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2})(:\d+)?$/.test(origin || '');
    if (!origin || allowed.includes(origin) || isLocalDev) callback(null, true);
    else callback(new Error(`CORS blocked: ${origin}`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'X-Requested-With', 'X-Background'],
}));

// One page view fires 5-8 calls (data + sidebar badge + notifications), so a
// low cap turned quick navigation into 429 errors. Login has its own limiter.
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Rate limit exceeded.' }
});

app.use('/api/', apiLimiter);

app.use(express.json({ limit: '200kb' }));
app.use(express.urlencoded({ extended: true, limit: '200kb' }));
// CSRF guard for cookie sessions, a cap on text field length, and removal of files
// uploaded with a request that then failed.
app.use('/api', requireAjaxHeader, cleanupFailedUploads, rejectHugeStrings);
// Uploads are NOT public: they are served by GET /api/files/:name after an access check.

app.use('/api', routes);

// Uptime check (e.g. UptimeRobot): 200 when the server and the database answer, 503 when the
// database does not answer within 5 s. Public, so it never shows error details.
app.get('/health', async (req, res) => {
  const started = Date.now();
  let timer;
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 5000); }),
    ]);
    res.set('Cache-Control', 'no-store');
    return res.json({ status: 'ok', db: 'ok', db_ms: Date.now() - started, timestamp: new Date().toISOString() });
  } catch (err) {
    console.error('[HEALTH] database check failed:', err.message);
    res.set('Cache-Control', 'no-store');
    return res.status(503).json({ status: 'error', db: 'down', timestamp: new Date().toISOString() });
  } finally {
    clearTimeout(timer);
  }
});

if (serveFrontend) {
  // Hashed files under /assets never change, so browsers may keep them a year.
  // index.html is always revalidated, so a new deploy shows at the next load.
  app.use(express.static(DIST, {
    index: false,
    maxAge: '1h',
    setHeaders: (res, file) => {
      if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    },
  }));
  // Every other GET outside /api is a page of the app (React Router). A missing
  // file (a path with an extension, e.g. an old hashed asset) gets a plain 404, not
  // index.html, so the browser does not run HTML as a script.
  app.get(/^\/(?!api(\/|$)|health$).*/, (req, res) => {
    if (/\.[a-z0-9]+$/i.test(req.path)) return res.status(404).type('text').send('Not found');
    res.sendFile(DIST_INDEX, { headers: { 'Cache-Control': 'no-cache' } });
  });
}

app.use(errorMiddleware);

app.listen(PORT, async () => {
  await dbReady;
  console.log(`Backend running on http://localhost:${PORT} (ready in ${Date.now() - bootStart} ms)${serveFrontend ? ', serving frontend/dist' : ''}`);
  // Tests run with DISABLE_SCHEDULER=1 so no reminder or report job fires mid-test.
  if (process.env.DISABLE_SCHEDULER !== '1') startScheduler();
});
