require('dotenv').config();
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
app.set('trust proxy', process.env.TRUST_PROXY || 'loopback');

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));

app.use(cors({
  origin: (origin, callback) => {
    const allowed = [
      process.env.FRONTEND_URL || 'http://localhost:5173',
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

app.get('/health', (req, res) =>
  res.json({ status: 'ok', timestamp: new Date().toISOString() }));

app.use(errorMiddleware);

app.listen(PORT, async () => {
  await dbReady;
  console.log(`Backend running on http://localhost:${PORT} (ready in ${Date.now() - bootStart} ms)`);
  // Tests run with DISABLE_SCHEDULER=1 so no reminder or report job fires mid-test.
  if (process.env.DISABLE_SCHEDULER !== '1') startScheduler();
});
