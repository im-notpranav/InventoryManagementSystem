// Background jobs. Registered once from server.js after the server is listening.
//   * Daily 08:00 IST: warranty + subscription reminders (30 / 7 / 1 day, expiry)
//     and auto-renew roll-over. See src/utils/tracker.js.
//   * Once shortly after boot, to catch reminders missed while the server was off.
//     Delayed so it never competes with the first page loads.
//   * Daily 08:00 IST: late work orders (vendor reminders 3 / 1 day before the
//     deadline, overdue alert to the HOD). See src/utils/lateOrders.js.
//   * Daily 08:00 IST, days 1–7 of a month: last month's PDF report to each HOD, the
//     super admin and the accountant; failed recipients are retried. See src/utils/monthlyReports.js.
//   * Daily 08:00 IST: digests for approvals waiting, goods not reviewed and bills waiting.
//   * Hourly: RFQ closing within a day (vendors) and RFQ closed (HOD). See src/utils/reminders.js.
const cron = require('node-cron');
const { runReminders } = require('./tracker');
const { runLateOrders } = require('./lateOrders');
const { runMonthlyReports } = require('./monthlyReports');
const { runDailyReminders, rfqChecks } = require('./reminders');

const STARTUP_DELAY_MS = 15000;

async function run(label) {
  try {
    const r = await runReminders();
    if (r.warranties || r.subscriptions || r.auto_renewed) {
      console.log(`[SCHEDULER] ${label}: ${r.warranties} warranty, ${r.subscriptions} subscription reminder(s), ${r.auto_renewed} auto-renewed`);
    }
  } catch (err) {
    console.error(`[SCHEDULER] ${label} failed:`, err.message);
  }
  try {
    const l = await runLateOrders();
    if (l.reminders || l.overdue) {
      console.log(`[SCHEDULER] ${label}: ${l.reminders} deadline reminder(s), ${l.overdue} overdue alert(s)`);
    }
  } catch (err) {
    console.error(`[SCHEDULER] ${label} late orders failed:`, err.message);
  }
  try {
    const m = await runMonthlyReports();
    if (m.sent || m.failed) console.log(`[SCHEDULER] ${label}: ${m.sent} monthly report email(s) for ${m.month} sent, ${m.failed || 0} failed`);
  } catch (err) {
    console.error(`[SCHEDULER] ${label} monthly reports failed:`, err.message);
  }
  try {
    const d = await runDailyReminders();
    if (d.approvals || d.reviews || d.bills) {
      console.log(`[SCHEDULER] ${label}: reminders to ${d.approvals} HOD(s) for approvals, ${d.reviews} person(s) for goods review, ${d.bills} accountant(s) for bills`);
    }
  } catch (err) {
    console.error(`[SCHEDULER] ${label} reminders failed:`, err.message);
  }
  await runRfq(label);
}

async function runRfq(label) {
  try {
    const r = await rfqChecks();
    if (r.soon || r.closed) console.log(`[SCHEDULER] ${label}: ${r.soon} RFQ closing reminder(s), ${r.closed} RFQ closed notice(s)`);
  } catch (err) {
    console.error(`[SCHEDULER] ${label} RFQ checks failed:`, err.message);
  }
}

function startScheduler() {
  cron.schedule('0 8 * * *', () => run('Daily check'), { timezone: 'Asia/Kolkata' });
  cron.schedule('15 * * * *', () => runRfq('Hourly RFQ check'), { timezone: 'Asia/Kolkata' });
  setTimeout(() => run('Startup check'), STARTUP_DELAY_MS).unref();
}

module.exports = { startScheduler, runReminders: () => run('Manual check') };
