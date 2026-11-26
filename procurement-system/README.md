# InventBot - Department Purchase & Inventory Management System

A full-stack, enterprise-grade web application for digitizing and automating the complete procurement and inventory lifecycle.

![Tech Stack](https://img.shields.io/badge/React-18-blue?logo=react) ![Node.js](https://img.shields.io/badge/Node.js-20-green?logo=node.js) ![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15-blue?logo=postgresql) ![Prisma](https://img.shields.io/badge/Prisma-6-2D3748?logo=prisma)

## Features

### Core Modules
- **🔐 Authentication & RBAC** - JWT-based auth with role-based access (Admin, Department User, Vendor, Watchman, Accountant)
- **📝 Purchase Requests** - Multi-item requests with approval workflows (custom formats e.g. PR-2026-IT-0001)
- **📦 Purchase Orders** - Auto-generated from approved requests (custom formats e.g. PO-2026-TCS-0001)
- **💸 RFQ & Quotations** - Vendor bidding with comparison workflows and PO selection
- **📋 Work Orders** - File-backed work orders linked to procurement flow
- **🚪 Gate Entry** - Watchman recording and work-order lookup at gate
- **🧾 Billing** - Billing documents with accountant verification, admin sign-off, watchman confirmation, and bill release
- **🚚 Goods Receipts** - Partial delivery handling with item condition tracking
- **💰 Invoices** - Three-way matching (PO vs GR vs Invoice)
- **📊 Inventory** - Real-time stock levels with low-stock alerts
- **🏢 Vendor Portal** - Dedicated vendor flows for quotations and PO fulfillment
- **🛡️ Warranties** - Expiry tracking with automated alerts
- **📅 Subscriptions** - Software/service subscription management
- **🔔 Notifications** - Email (Brevo API, SMTP fallback) + in-app
- **🤖 ProcureIQ AI Assistant** - OpenAI-powered (`gpt-4o-mini`) chatbot for natural-language queries and guided workflows

### Technical Highlights
- Three-way invoice matching with tolerance rules
- Automated scheduler for warranty, subscription, and low-stock alerts
- Immutable audit logging for compliance
- Real-time notification patterns for the UI

## Quick Start

### Prerequisites
- Node.js 18+
- PostgreSQL 15+
- npm or yarn

### Installation

```bash
# Clone and navigate
cd procurement-system

# Backend setup
cd backend
cp .env.example .env
# Edit .env: DATABASE_URL, JWT_SECRET, OPENAI_API_KEY (for chatbot), BREVO_API_KEY + MAIL_FROM_EMAIL (optional)

npm install
npx prisma generate
npx prisma migrate dev
npm run seed    # Optional: seed demo data (roles, users, vendor, sample products)
npm run dev

# Frontend setup (new terminal)
cd ../frontend
npm install
npm run dev
```

After the first install you can start both apps with one command from `procurement-system/`:

```bash
npm run dev   # API (nodemon) + web (Vite), prefixed logs, Ctrl+C stops both
```

The API listens on `http://localhost:5000` by default; the Vite app on `http://localhost:5173`. Set `FRONTEND_URL` in backend `.env` to match your dev URL for CORS.

### Database migrations

- **New database:** `npx prisma migrate dev` applies all migrations in `backend/prisma/migrations/` (including the baseline) and keeps `_prisma_migrations` in sync with `schema.prisma`.
- **Production / CI:** use `npx prisma migrate deploy` (no prompts).
- **Drift (schema exists but migration history is empty or wrong):** do not use `migrate reset` on a database you need to keep. Instead, add a baseline migration that matches the current `schema.prisma`, then mark it applied without re-running SQL, for example:
  ```bash
  npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script -o prisma/migrations/YYYYMMDDHHMMSS_baseline/migration.sql
  npx prisma migrate resolve --applied YYYYMMDDHHMMSS_baseline
  npx prisma migrate dev
  ```
  Remove placeholder or conflicting migration folders so only real migrations remain.

### Environment Variables

Copy `backend/.env.example` to `backend/.env`. Commonly required values:

**Backend (.env)**

```env
DATABASE_URL="postgresql://postgres:yourpassword@localhost:5432/inventbot?schema=public"
JWT_SECRET="use_a_long_random_secret"
PORT=5000
NODE_ENV=development
FRONTEND_URL="http://localhost:5173"

# Chatbot (OpenAI)
OPENAI_API_KEY="sk-..."

# Email (optional): Brevo HTTPS API. SMTP_* is a fallback when BREVO_API_KEY is empty.
BREVO_API_KEY=""
MAIL_FROM_EMAIL=""   # a sender verified in Brevo
MAIL_FROM_NAME="MLRIT Procurement"

# Seed overrides (optional; see prisma/seed.js)
# SEED_ADMIN_PASSWORD=...
```

See `.env.example` for inline comments, optional limits (`AUTH_RATE_LIMIT`, `GATE_RATE_LIMIT`), session settings (`COOKIE_SECURE`, `TRUST_PROXY`) and backup settings (`BACKUP_DIR`, `BACKUP_KEEP`, `PG_BIN`).

### Tests and backups

```bash
cd backend
npm test        # API tests (node:test) on a throwaway <db>_test database
npm run backup  # pg_dump of the real database to ~/procurement-backups (outside OneDrive)
```

`npm test` creates `<db>_test`, runs the migrations and the seed, and starts the API on port 5055.
Email (Brevo and SMTP) is blanked and the scheduler is off, so no email is sent. Then it runs `backend/tests/*.test.js`:
the whole order cycle, sessions, races, bad input, access rules and each workflow feature.
The test database is dropped at the end. Set `KEEP_TEST_DB=1` to keep it.
The real database is never touched.

Before `prisma migrate deploy` on a database you need to keep, run `npm run backup` first.
Restore with `pg_restore --clean -d <db> <file>.dump`.

### Hosting

The API serves the built frontend (`frontend/dist`) when it exists, so one service runs the whole app
on one address and the session cookie stays first-party. Do not split the frontend and the API across
two sites: the `SameSite=Lax` cookie would not be sent.

- Build: `cd frontend && npm ci --include=dev && npm run build && cd ../backend && npm ci --include=dev && npx prisma generate && npx prisma migrate deploy`
- Start: `cd backend && node server.js`
- Environment: `NODE_ENV=production`, `DATABASE_URL`, `JWT_SECRET`, `TRUST_PROXY=1`, `FRONTEND_URL` (the public https address),
  `BREVO_API_KEY`, `MAIL_FROM_EMAIL`.
- `--include=dev` is needed: with `NODE_ENV=production` npm skips Vite and the Prisma CLI.
- Pages get a strict Content-Security-Policy. The inline script and handler in `index.html` are allowed by hash,
  computed from `frontend/dist/index.html` at start-up.
- Uploads are written to `backend/uploads`. On a host with a temporary disk (Render free) they are lost on each restart.

### Demo accounts (after `npm run seed`)

Every demo account uses the password `demo1234`. The default department is CSM(AIML).

| Role                          | Email                    |
|-------------------------------|--------------------------|
| Super admin (all departments) | admin@mlrit.ac.in        |
| HOD · CSM(AIML)               | hod.csm@mlrit.ac.in      |
| Faculty · CSM(AIML)           | faculty.csm@mlrit.ac.in  |
| HOD · CSE                     | hod.cse@mlrit.ac.in      |
| Faculty · CSE                 | faculty.cse@mlrit.ac.in  |
| Watchman                      | watchman@mlrit.ac.in     |
| Accountant                    | accounts@mlrit.ac.in     |
| Vendor                        | vendor1@techsupply.com   |

An HOD sees and manages only their own department's faculty and stock.
The super admin sees every department.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Frontend (React + Vite)                  │
│  ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐ │
│  │Dashboard│ │Inventory│ │ Orders  │ │Vendors  │ │Chatbot  │ │
│  └─────────┘ └─────────┘ └─────────┘ └─────────┘ └─────────┘ │
│         Zustand state   │   Axios HTTP client                │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                  Backend (Express.js REST API)              │
│  ┌──────────────────────────────────────────────────────┐   │
│  │ Middleware: JWT auth → RBAC → rate limit → errors    │   │
│  └──────────────────────────────────────────────────────┘   │
│  ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐ │
│  │  Auth   │ │Products │ │Inventory│ │Invoices │ │Chatbot  │ │
│  │  Users  │ │Vendors  │ │   PO    │ │   GR    │ │ Notify  │ │
│  └─────────┘ └─────────┘ └─────────┘ └─────────┘ └─────────┘ │
│         Prisma ORM    │    Scheduler (node-cron)             │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                    PostgreSQL database                      │
│  Users, Roles, Products, Categories, Warehouses, Inventory, │
│  Vendors, PR/PO, RFQ, Quotations, Work orders, Gate entry,   │
│  Billing, Goods receipts, Invoices, Warranties, Subscriptions│
│  Notifications, Audits                                      │
└─────────────────────────────────────────────────────────────┘
```

## API Endpoints (overview)

| Module             | Base path / notes |
|--------------------|-------------------|
| Auth               | `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/change-password`, `POST /api/auth/forgot-password`, `GET/POST /api/auth/reset-password/:token`, `GET /api/auth/test-email` (Admin, email check) |
| My tasks           | `GET /api/tasks` (what the signed-in person must do next, per role) |
| Users              | `/api/users` |
| Roles              | `/api/roles` |
| Products           | `/api/products`, `/api/categories` |
| Warehouses         | `/api/warehouses` |
| Inventory          | `/api/inventory`, `POST /:id/issue`, `GET /:id/movements` |
| Vendors            | `/api/vendors` |
| Purchase requests  | `/api/purchase-requests` |
| Purchase orders    | `/api/purchase-orders` |
| RFQ                | `/api/rfq` |
| Quotations         | `/api/quotations` |
| Work orders        | `/api/work-orders` |
| Gate entry         | `/api/gate-entry` (lookup, check with code/QR proof, `POST /:id/exit`, `GET /inside`) |
| Billing            | `/api/billing`, `GET /summary` (accountant dashboard) |
| Goods receipts     | `/api/goods-receipts` |
| Invoices           | `/api/invoices` |
| Warranties         | `/api/warranties` |
| Subscriptions      | `/api/subscriptions` |
| Notifications      | `/api/notifications` |
| Chatbot            | `POST /api/chatbot/message` |

Protected routes need the session cookie (`ps_sid`, set by login) and the right role.
Every non-GET request must also send `X-Requested-With: XMLHttpRequest` (CSRF guard).
The frontend's axios client does both.

## Chatbot

Ask natural-language questions or trigger workflows, for example:
- Inventory and low-stock questions
- Purchase request / order status
- Warranties and subscriptions
- Vendor and product lookups

Requires `OPENAI_API_KEY` in `backend/.env`.

## Scheduled Jobs

| Job                    | Schedule | Description                        |
|------------------------|----------|------------------------------------|
| Warranty expiry check  | 8:00 AM  | Alerts for warranties under 30 days |
| Subscription expiry  | 8:30 AM  | Alerts for subscriptions under 30 days |
| Low stock check        | 9:00 AM  | Notifies admins of low inventory   |

## Tech Stack

| Layer          | Technology                    |
|----------------|-------------------------------|
| Frontend       | React 18, Vite, Tailwind CSS  |
| State          | Zustand                       |
| HTTP client    | Axios                         |
| Backend        | Node.js 20, Express.js        |
| ORM            | Prisma 6                      |
| Database       | PostgreSQL 15                 |
| Auth           | JWT + bcrypt                  |
| AI assistant   | OpenAI API (`gpt-4o-mini`)    |
| Email          | Brevo API (Nodemailer fallback) |
| Scheduler      | node-cron                     |
| UI motion      | React Bits (reactbits.dev) components, Motion (Framer), GSAP, OGL |

## Project structure

```
procurement-system/
├── backend/
│   ├── prisma/
│   │   ├── schema.prisma           # Database schema
│   │   ├── migrations/             # Prisma Migrate history
│   │   └── seed.js                 # Demo data
│   ├── src/
│   │   ├── config/                 # DB, env
│   │   ├── middleware/             # Auth, RBAC, errors
│   │   ├── modules/                # Feature routes (auth, billing, …)
│   │   └── utils/                  # Mailer, scheduler, uploads
│   └── server.js
└── frontend/
    ├── src/
    │   ├── api/                    # API clients
    │   ├── components/
    │   │   ├── ui/                 # Design system (Button, Modal, DataTable, Toast, Tabs…)
    │   │   ├── reactbits/          # React Bits components (installed from reactbits.dev registry)
    │   │   ├── chat/               # Shared chat message renderer
    │   │   └── navConfig.js        # Single source of truth for navigation / page titles
    │   ├── pages/                  # Screens (lazy-loaded per route)
    │   ├── lib/                    # utils (formatting, status map)
    │   ├── hooks/                  # reduced-motion, media query, dismiss, hotkeys
    │   └── store/                  # Zustand (chatbot widget state)
    └── vite.config.js
```

## Security

- Password hashing with bcrypt. Every failed login gives the same message and takes the same time.
- 5 wrong passwords lock the account for 15 minutes.
- Sessions are a signed httpOnly cookie (SameSite=Lax, path `/api`, Secure in production).
  - Idle limit: 30 minutes (watchman 4 hours). The app warns one minute before.
  - Absolute limit: 12 hours.
  - A password change, password reset, deactivation or admin reset ends every session of that user.
  - Logout ends that session on the server too, so a copied cookie stops working. Other devices stay signed in.
- Forgot password: a one-time link, valid for 30 minutes. Only a SHA-256 hash of the token is stored.
- CSRF guard: non-GET requests need `X-Requested-With`.
- RBAC and department scoping on every route. Prices are hidden from faculty and the watchman.
- Gate entry needs proof: the 6-digit code or the QR from the driver's pass. A double tap is refused.
- Status changes are guarded against races (conditional updates and row locks).
- Uploads: random names, extension and magic-byte checks, and the file is deleted when the request fails.
  Files are served only through `/api/files` after an access check.
- Input bounds on quantities, prices, dates and text length. 500 errors never show internals.
- Audit logging for logins and sensitive writes. Rate limits on login, reset and gate codes.
- Secrets only in environment variables — never commit `.env`

## License

MIT
