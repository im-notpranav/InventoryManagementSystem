// Reports (v5, periods v8)
//   GET  /dashboard                          HOD dashboard numbers (spend, today's arrivals, cycle tracker, delays)
//   GET  /today?department=                  what arrives / arrived today, work orders due today, spend this month
//   GET  /monthly?period=…&department=       report as JSON (Reports page). period: see reports.period.js
//                                            (month, FY quarter, financial year or date range); ?month=YYYY-MM still works
//   GET  /monthly/pdf?period=…&department=   the same report as a PDF download
//   GET  /monthly/xlsx?period=…&department=  the same report as an Excel workbook
//   POST /monthly/send { month, department }  email a month's report to its recipients now
//   POST /monthly/send-me { month, department }  email a month's report to the signed-in user only (chatbot)
//   GET  /monthly/sends?month=…&department=  who was sent which report, when, and whether it worked
// HODs only ever see their own department. The super admin (Admin with no department)
// and the accountant can pick a department or leave it empty for all departments.
const express = require('express');
const { requireAuth, requireRole } = require('../../middleware/auth.middleware');
const { ok, fail } = require('../../utils/response');
const { normalizeDepartment } = require('../../utils/departments');
const { periodReport, dashboard, todayView, monthKey, shiftMonth, isMonth } = require('./reports.data');
const { periodFrom } = require('./reports.period');
const { renderMonthlyPdf } = require('./reports.pdf');
const { renderMonthlyXlsx } = require('./reports.xlsx');
const { sendNow, sendToUser, sendHistory, fileName } = require('../../utils/monthlyReports');

const router = express.Router();

// Department this user may see: own department for an HOD, else the requested one (or all).
function deptFor(req, source = req.query) {
  if (req.user.role === 'Admin' && req.user.department) return req.user.department;
  const wanted = String(source.department || '').trim();
  return wanted ? normalizeDepartment(wanted) : null;
}

const monthFrom = (req, source = req.query) => {
  const m = String(source.month || '');
  return isMonth(m) ? m : shiftMonth(monthKey(new Date()), -1); // default: last full month
};

// The period asked for, or a 400 if it is invalid or has not started.
function periodOr400(req, res) {
  const period = periodFrom(req.query);
  if (!period) { fail(res, 'Pick a valid month, quarter, financial year or date range (at most 366 days)', 400); return null; }
  if (period.from > new Date()) { fail(res, 'That period has not started yet', 400); return null; }
  return period;
}

router.get('/today', requireAuth, requireRole('Admin', 'Accountant'), async (req, res, next) => {
  try {
    return ok(res, await todayView(deptFor(req)));
  } catch (err) { next(err); }
});

router.get('/dashboard', requireAuth, requireRole('Admin', 'Accountant'), async (req, res, next) => {
  try {
    return ok(res, await dashboard(deptFor(req)));
  } catch (err) { next(err); }
});

router.get('/monthly', requireAuth, requireRole('Admin', 'Accountant'), async (req, res, next) => {
  try {
    const period = periodOr400(req, res);
    if (!period) return undefined;
    return ok(res, await periodReport(period, deptFor(req)));
  } catch (err) { next(err); }
});

router.get('/monthly/pdf', requireAuth, requireRole('Admin', 'Accountant'), async (req, res, next) => {
  try {
    const period = periodOr400(req, res);
    if (!period) return undefined;
    const dept = deptFor(req);
    const report = await periodReport(period, dept);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName(period.key, dept)}.pdf"`);
    renderMonthlyPdf(report).pipe(res);
  } catch (err) { next(err); }
});

router.get('/monthly/xlsx', requireAuth, requireRole('Admin', 'Accountant'), async (req, res, next) => {
  try {
    const period = periodOr400(req, res);
    if (!period) return undefined;
    const dept = deptFor(req);
    const buf = await renderMonthlyXlsx(await periodReport(period, dept));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName(period.key, dept)}.xlsx"`);
    return res.send(Buffer.from(buf));
  } catch (err) { next(err); }
});

router.post('/monthly/send', requireAuth, requireRole('Admin', 'Accountant'), async (req, res, next) => {
  try {
    const month = monthFrom(req, req.body || {});
    if (month > monthKey(new Date())) return fail(res, 'That month has not started yet', 400);
    const dept = deptFor(req, req.body || {});
    const r = await sendNow(month, dept, req.user.user_id);
    const msg = r.failed
      ? `Sent to ${r.sent} of ${r.sent + r.failed}. ${r.results.filter((x) => !x.ok).map((x) => `${x.email}: ${x.error}`).join('; ')}`
      : `Report emailed to ${r.sent} recipient(s)`;
    return ok(res, r, msg);
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
});

router.post('/monthly/send-me', requireAuth, requireRole('Admin', 'Accountant'), async (req, res, next) => {
  try {
    const month = monthFrom(req, req.body || {});
    if (month > monthKey(new Date())) return fail(res, 'That month has not started yet', 400);
    const dept = deptFor(req, req.body || {});
    const r = await sendToUser(month, dept, req.user.user_id);
    if (!r.sent) return fail(res, `Could not email the report: ${r.results[0]?.error || 'unknown error'}`, 502);
    return ok(res, r, `Report emailed to ${r.results[0].email}`);
  } catch (err) {
    if (err.status) return fail(res, err.message, err.status);
    next(err);
  }
});

router.get('/monthly/sends', requireAuth, requireRole('Admin', 'Accountant'), async (req, res, next) => {
  try {
    const month = isMonth(req.query.month) ? String(req.query.month) : undefined;
    // HOD: own department only. Others: one report if a department (or 'all') is given, else every report.
    let department;
    if (req.user.role === 'Admin' && req.user.department) department = req.user.department;
    else if (req.query.department === 'all') department = null;
    else if (req.query.department) department = normalizeDepartment(String(req.query.department));
    return ok(res, await sendHistory({ month, department }));
  } catch (err) { next(err); }
});

module.exports = router;
