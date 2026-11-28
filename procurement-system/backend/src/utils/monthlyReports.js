// Monthly report emails (v5).
//
// Automatic (daily scheduler, days 1–7 of a month): last month's PDF report goes to
//   * each HOD: their own department's report,
//   * each super admin (Admin with no department) and each accountant: the all-departments report.
// Every email to every person is logged in MonthlyReportSend. A daily run only mails the people
// who have no successful send of that report made after the month ended, so a failure for one
// HOD is retried the next day without mailing the others again. MonthlyReport.emailed_at is set
// once everyone has it. Outside the 7-day window nothing is sent automatically.
//
// Manual (Reports page → Send now): mails the chosen report to its recipients right away and
// logs it the same way. A manual send of a month that has not ended yet does not count for
// the automatic month-end send.
const prisma = require('../config/db');
const { sendNotice } = require('./mailer');
const { FRONTEND_URL, sameDept } = require('./orderCycle');
const { monthlyReport, monthKey, shiftMonth, monthRange } = require('../modules/reports/reports.data');
const { renderMonthlyPdf } = require('../modules/reports/reports.pdf');

const CATCH_UP_DAYS = 7;

const toBuffer = (stream) => new Promise((resolve, reject) => {
  const chunks = [];
  stream.on('data', (c) => chunks.push(c));
  stream.on('end', () => resolve(Buffer.concat(chunks)));
  stream.on('error', reject);
});

const rs = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const fileName = (month, department) => `procurement-report-${month}${department ? `-${department.replace(/[^A-Za-z0-9]+/g, '')}` : ''}`;

// Day of the month in IST (the scheduler runs on IST).
const istDate = (d) => new Date(d.getTime() + 330 * 60e3).getUTCDate();

// People who receive a report. department null = the all-departments report.
async function recipientsFor(department) {
  const users = await prisma.user.findMany({
    where: { is_active: true, role: { role_name: { in: ['Admin', 'Accountant'] } } },
    select: { user_id: true, name: true, email: true, department: true, role: { select: { role_name: true } } },
  });
  return users.filter((u) => u.email && (department
    ? u.role.role_name === 'Admin' && u.department && sameDept(u.department, department)
    : u.role.role_name === 'Accountant' || !u.department));
}

// Departments that have an HOD, so each gets its own report.
async function hodDepartments() {
  const hods = await prisma.user.findMany({
    where: { is_active: true, role: { role_name: 'Admin' }, department: { not: null } },
    select: { department: true },
  });
  const seen = new Map();
  for (const h of hods) {
    const key = h.department.trim().toLowerCase();
    if (key && !seen.has(key)) seen.set(key, h.department.trim());
  }
  return [...seen.values()];
}

// Mail one report to `recipients` and log each attempt. Returns { sent, failed, results }.
async function deliver(month, department, recipients, { trigger, sentBy }) {
  const results = [];
  if (!recipients.length) return { sent: 0, failed: 0, results };

  const report = await monthlyReport(month, department || null);
  const pdf = await toBuffer(renderMonthlyPdf(report));
  const s = report.summary;
  const partial = report.as_of < monthRange(month).to;

  for (const u of recipients) {
    let r;
    try {
      r = await sendNotice({
        to: u.email,
        subject: `Procurement report ${report.label}${department ? ` · ${department}` : ''}${partial ? ' (so far)' : ''}`,
        heading: `Monthly procurement report: ${report.label}`,
        intro: `${department ? `Department ${department}.` : 'All departments.'}${partial ? ' The month is not over yet, so these are the figures so far.' : ''} The full report is attached as a PDF.`,
        rows: [
          ['Orders placed', s.orders_placed],
          ['Deliveries received', s.deliveries_received],
          ['Committed (work orders)', rs(s.committed)],
          ['Paid to vendors', rs(s.paid)],
          ['Subscriptions renewed', s.subscription_spend ? rs(s.subscription_spend) : null],
          ['Unpaid bills', rs(s.outstanding)],
          ['On-time deliveries', s.on_time_pct == null ? '—' : `${s.on_time_pct}%`],
          ['Overdue work orders', s.overdue_orders],
          ['Expiring next month', s.expiring_next_month ? `${s.expiring_next_month} subscription / warranty record(s)` : null],
        ],
        cta: { label: 'Open reports', url: `${FRONTEND_URL()}/reports?month=${month}${department ? `&department=${encodeURIComponent(department)}` : ''}` },
        attachments: [{ filename: `${fileName(month, department)}.pdf`, content: pdf, contentType: 'application/pdf' }],
      });
    } catch (err) {
      r = { success: false, error: err.message };
    }
    const ok = r?.success === true;
    const error = ok ? null : r?.stubbed ? 'SMTP is not configured; the email was only logged on the server' : String(r?.error || 'Unknown error').slice(0, 500);
    results.push({ email: u.email, name: u.name, ok, error });
    await prisma.monthlyReportSend.create({
      data: { month, department: department || '', email: u.email, user_id: u.user_id ?? null, trigger, sent_by: sentBy ?? null, ok, error },
    }).catch((err) => console.warn('[REPORTS] could not log send:', err.message));
  }
  const sent = results.filter((x) => x.ok).length;
  return { sent, failed: results.length - sent, results };
}

// Automatic month-end send of one report: only to people who do not have it yet.
async function autoSend(month, department) {
  const key = department || '';
  const done = await prisma.monthlyReport.findUnique({ where: { month_department: { month, department: key } } });
  if (done?.emailed_at) return { sent: 0, failed: 0 };

  const recipients = await recipientsFor(department);
  if (!recipients.length) return { sent: 0, failed: 0 };
  const okSends = await prisma.monthlyReportSend.findMany({
    where: { month, department: key, ok: true, sent_at: { gte: monthRange(month).to } },
    select: { email: true },
  });
  const have = new Set(okSends.map((x) => x.email.toLowerCase()));
  const todo = recipients.filter((u) => !have.has(u.email.toLowerCase()));

  const result = todo.length ? await deliver(month, department, todo, { trigger: 'auto' }) : { sent: 0, failed: 0 };
  const everyone = result.failed === 0;
  await prisma.monthlyReport.upsert({
    where: { month_department: { month, department: key } },
    create: { month, department: key, emailed_at: everyone ? new Date() : null },
    update: { generated_at: new Date(), ...(everyone ? { emailed_at: new Date() } : {}) },
  });
  return result;
}

async function runMonthlyReports(now = new Date()) {
  if (istDate(now) > CATCH_UP_DAYS) return { sent: 0 };
  const month = shiftMonth(monthKey(now), -1);
  let sent = 0;
  let failed = 0;
  for (const dept of [null, ...(await hodDepartments())]) {
    try {
      const r = await autoSend(month, dept);
      sent += r.sent;
      failed += r.failed;
    } catch (err) {
      console.error(`[REPORTS] ${month} ${dept || 'all departments'} failed:`, err.message);
    }
  }
  return { sent, failed, month };
}

// Send now (Reports page). Mails every recipient of that report.
async function sendNow(month, department, sentBy) {
  const recipients = await recipientsFor(department);
  if (!recipients.length) {
    const who = department ? `No active HOD has department ${department}` : 'No super admin or accountant has an email address';
    throw Object.assign(new Error(who), { status: 400 });
  }
  return deliver(month, department, recipients, { trigger: 'manual', sentBy });
}

// Email one report to one user (chatbot "email me the report"), logged like a manual send.
async function sendToUser(month, department, userId) {
  const u = await prisma.user.findUnique({ where: { user_id: userId }, select: { user_id: true, name: true, email: true } });
  if (!u?.email) throw Object.assign(new Error('Your account has no email address'), { status: 400 });
  return deliver(month, department, [u], { trigger: 'manual', sentBy: userId });
}

// Send history for the Reports page. department undefined = every report of that month.
async function sendHistory({ month, department }) {
  const where = {};
  if (month) where.month = month;
  if (department !== undefined) where.department = department || '';
  const rows = await prisma.monthlyReportSend.findMany({ where, orderBy: { sent_at: 'desc' }, take: 200 });
  const ids = [...new Set(rows.map((r) => r.sent_by).filter(Boolean))];
  const names = new Map((ids.length ? await prisma.user.findMany({ where: { user_id: { in: ids } }, select: { user_id: true, name: true } }) : []).map((u) => [u.user_id, u.name]));
  return rows.map((r) => ({ ...r, department: r.department || null, sent_by_name: r.sent_by ? names.get(r.sent_by) || null : null }));
}

module.exports = { runMonthlyReports, sendNow, sendToUser, sendHistory, recipientsFor, fileName };
