// Report questions for the chatbot (v8). Answers come from the same code as the Reports page
// (reports.data.periodReport / todayView), with the same department scope:
//   * an HOD sees only their own department,
//   * the super admin (Admin with no department) and the accountant see all departments,
//     or one they name ("CSE report for October"),
//   * faculty get no report figures.
// Understood periods: today, this / last month, a month name ("October", "Oct 2026", "2026-10"),
// this / last quarter, Q1–Q4 (financial-year quarters), this / last financial year, "FY 2025-26".
const { periodReport, todayView } = require('../reports/reports.data');
const P = require('../reports/reports.period');
const { DEPARTMENTS, normalizeDepartment } = require('../../utils/departments');

const REPORT_ROLES = ['Admin', 'Accountant'];
const rs = (n) => `₹${Math.round(Number(n || 0)).toLocaleString('en-IN')}`;
const pct = (v) => (v == null ? '—' : `${v}%`);
const day = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }) : '—');
const clean = (t) => String(t).replace(/Rs\. /g, '₹');

const MONTHS = [
  ['jan', 'january'], ['feb', 'february'], ['mar', 'march'], ['apr', 'april'], ['may', 'may'], ['jun', 'june'],
  ['jul', 'july'], ['aug', 'august'], ['sep', 'sept', 'september'], ['oct', 'october'], ['nov', 'november'], ['dec', 'december'],
];
const MONTH_RE = new RegExp(`\\b(${MONTHS.flat().join('|')})\\b(?:\\s*,?\\s*(20\\d{2}))?`, 'i');

/** Period key named in the text, or null. `now` is for tests. */
function detectPeriod(text, now = new Date()) {
  const t = String(text || '').toLowerCase();
  let m = t.match(/\b(20\d{2})-(0[1-9]|1[0-2])\b/);
  if (m) return `${m[1]}-${m[2]}`;

  const fyMatch = t.match(/\bfy\s*'?(20\d{2})(?:\s*[-/]\s*\d{2,4})?\b/);
  const fy = fyMatch ? Number(fyMatch[1]) : null;
  m = t.match(/\bq([1-4])\b/);
  if (m) return `FY${fy ?? P.fyOf(now)}-Q${m[1]}`;
  if (/\b(this|current)\s+quarter\b/.test(t)) return P.thisQuarterKey(now);
  if (/\b(last|previous)\s+quarter\b/.test(t)) return P.lastQuarterKey(now);
  if (fy != null) return `FY${fy}`;
  if (/\b(last|previous)\s+(financial\s+|fiscal\s+|academic\s+)?year\b|\blast\s+fy\b/.test(t)) return `FY${P.fyOf(now) - 1}`;
  if (/\b(this|current)\s+(financial\s+|fiscal\s+|academic\s+)?year\b|\bthis\s+fy\b|\bytd\b|\byear to date\b/.test(t)) return P.thisFyKey(now);

  if (/\b(this|current)\s+month\b|\bso far\b|\bmonth to date\b/.test(t)) return P.thisMonthKey(now);
  if (/\b(last|previous|past)\s+month\b/.test(t)) return P.lastMonthKey(now);
  m = t.match(MONTH_RE);
  if (m) {
    const idx = MONTHS.findIndex((names) => names.includes(m[1].toLowerCase()));
    const cur = P.ist(now);
    let year = m[2] ? Number(m[2]) : cur.getUTCFullYear();
    if (!m[2] && idx > cur.getUTCMonth()) year -= 1; // "December" in November means last December
    return `${year}-${String(idx + 1).padStart(2, '0')}`;
  }
  return null;
}

/** Department named in the message (super admin / accountant only), or null. */
function detectDepartment(message) {
  const raw = String(message || '');
  for (const d of DEPARTMENTS) {
    // "it" and "hs" are ordinary words: match them only in capitals.
    const short = d.code === 'IT' || d.code === 'HS';
    const names = [...new Set([d.name, d.code])].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(^|[^A-Za-z0-9])(${names.join('|')})(?=$|[^A-Za-z0-9])`, short ? '' : 'i');
    if (re.test(raw)) return d.name;
  }
  if (/\b(aiml|ai\s*&?\s*ml)\b/i.test(raw)) return normalizeDepartment('AIML');
  return null;
}

/** Which report question the message asks, or null if it is not a report question. */
function detectReportKind(message) {
  const t = String(message || '').toLowerCase();
  const report = /\breports?\b/.test(t) && !/\bdaily report\b/.test(t);
  if (/\b(e-?mail|mail|send)\b/.test(t) && report) return 'email';
  if (/\b(download|pdf|excel|xlsx|spreadsheet)\b/.test(t) && (report || /\b(month|quarter|year|fy)\b/.test(t))) return 'download';
  if (/\btoday\b/.test(t) && /\b(arriv\w*|deliver\w*|coming|expected|due|reach\w*|incoming)\b/.test(t) && !/\b(buy|purchase|procure|need)\b/.test(t)) return 'today';
  if (/\b(arrivals?|deliveries) (for |of )?today\b|\btoday'?s (arrivals|deliveries)\b/.test(t)) return 'today';
  if (/\b(top|best|biggest|main|leading|worst)\s+(vendors?|suppliers?)\b|\b(vendor|supplier) performance\b/.test(t)) return 'vendors';
  if (/\b(slowest|bottlenecks?|stage times?|time per stage|stuck|longest step)\b/.test(t)) return 'stages';
  if (/\bon[- ]time\b/.test(t)) return 'on_time';
  if (/\b(overdue|delayed|late)\b/.test(t) && /\b(orders?|work orders?|deliver\w*|wos?|vendors?)\b/.test(t)) return 'overdue';
  if (/\bexpir\w*\b/.test(t) && /\bnext month\b/.test(t)) return 'expiring';
  if (/\b(issued|consum\w*|used)\b/.test(t) && /\b(stock|items?|units?)\b/.test(t)) return 'stock';
  if (/\b(spend|spent|spending|expenditure|expenses?|payments? made|paid to vendors|how much (did|have) (we|i))\b/.test(t)
    && !/\b(worth|inventory value|stock value)\b/.test(t)) return 'spend';
  if (report || /\b(monthly|quarterly|yearly|annual)\s+(summary|report|figures)\b|\b(summary|figures|numbers) (for|of)\b/.test(t)) return 'summary';
  return null;
}

// Period used when the message names none: completed reports default to last month (as on the
// Reports page and in the email); questions default to this month.
const DEFAULT_LAST_MONTH = ['summary', 'download', 'email'];

const openUrl = (key, dept) => `/reports?period=${encodeURIComponent(key)}${dept ? `&department=${encodeURIComponent(dept)}` : ''}`;
const links = (report, extra = {}) => ({
  type: 'REPORT_LINKS',
  period: report.period.key,
  period_kind: report.period.kind,
  label: report.label,
  department: report.department,
  url: openUrl(report.period.key, report.department),
  ...extra,
});
const scopeLabel = (dept) => (dept ? dept : 'All departments');
const soFar = (report) => (new Date(report.as_of) < new Date(report.period.to) ? ' (so far)' : '');

const SUGGEST = ['Report for last month', 'What did we spend this month?', 'What arrives today?', 'Top vendors this quarter'];

function summaryText(r) {
  const s = r.summary;
  const lines = [
    `**Report: ${r.label}${soFar(r)}** · ${scopeLabel(r.department)}`,
    `- Orders placed: ${s.orders_placed}`,
    `- Deliveries received: ${s.deliveries_received}${s.on_time_pct != null ? ` (${s.on_time_pct}% on time)` : ''}`,
    `- Committed (work orders): ${rs(s.committed)}`,
    `- Paid to vendors: ${rs(s.paid)}${s.change_pct != null ? ` (${s.change_pct >= 0 ? '+' : ''}${s.change_pct}% vs ${r.period.prev})` : ''}`,
    `- Unpaid bills: ${rs(s.outstanding)}`,
    `- Overdue work orders: ${s.overdue_orders}`,
    `- Average request to arrival: ${s.avg_cycle_days == null ? '—' : `${s.avg_cycle_days} days`}`,
  ];
  if (r.stock) lines.push(`- Stock now: ${r.stock.out_count} out, ${r.stock.low_count} low · ${r.stock.issued_units} unit(s) issued`);
  const hl = r.insights.slice(0, 4).map((x) => `- ${clean(x)}`);
  return `${lines.join('\n')}\n\n### Highlights\n${hl.join('\n')}`;
}

function spendText(r) {
  const s = r.summary;
  const vendors = r.spending.by_vendor.slice(0, 3);
  return [
    `**Spending: ${r.label}${soFar(r)}** · ${scopeLabel(r.department)}`,
    `- Paid to vendors: ${rs(s.paid)} (${r.period.prev}: ${rs(s.paid_prev)}${s.change_pct != null ? `, ${s.change_pct >= 0 ? '+' : ''}${s.change_pct}%` : ''})`,
    `- Committed (work orders issued): ${rs(s.committed)}`,
    `- Subscriptions renewed or started: ${rs(s.subscription_spend)}`,
    `- Unpaid bills: ${rs(s.outstanding)}`,
    vendors.length ? `\n### Paid most to\n${vendors.map((v) => `- ${v.name}: ${rs(v.amount)}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}

function vendorsText(r) {
  const rows = r.vendors.slice(0, 5);
  if (!rows.length) return `No vendor activity ${r.period.noun} (${r.label}).`;
  return `**Vendor performance: ${r.label}** · ${scopeLabel(r.department)}\n${rows.map((v) => `- **${v.vendor}**: paid ${rs(v.paid)} · won ${v.won} of ${v.quoted} quote(s) · on time ${pct(v.on_time_rate)} · rejected ${pct(v.rejection_rate)}${v.mismatches ? ` · ${v.mismatches} gate mismatch(es)` : ''}`).join('\n')}`;
}

function stagesText(r) {
  const done = r.stages.filter((x) => x.count);
  if (!done.length) return `No step of the order cycle was finished ${r.period.noun} (${r.label}).`;
  const slowest = [...done].sort((a, b) => b.avg_days - a.avg_days)[0];
  return `**Time per stage: ${r.label}** · ${scopeLabel(r.department)}\nSlowest: **${slowest.label}**, ${slowest.avg_days} day(s) on average.\n\n${done.map((x) => `- ${x.label}: avg ${x.avg_days} d, longest ${x.max_days} d (${x.slowest}) · ${x.count} finished`).join('\n')}`;
}

function overdueText(r) {
  const when = new Date(r.as_of) < new Date(r.period.to) ? 'right now' : `at the end of ${r.label}`;
  if (!r.overdue.length) return `No work order was overdue ${when}.`;
  const shown = r.overdue.slice(0, 8);
  return `**${r.overdue.length} work order(s) overdue ${when}** · ${scopeLabel(r.department)}\n${shown.map((o) => `- ${o.wo_number} · ${o.vendor} · ${o.days_late} day(s) late · open: ${o.open}`).join('\n')}${r.overdue.length > shown.length ? `\n- …and ${r.overdue.length - shown.length} more` : ''}`;
}

function onTimeText(r) {
  const late = r.deliveries.filter((d) => !d.on_time);
  if (!r.deliveries.length) return `No deliveries arrived ${r.period.noun} (${r.label}).`;
  return `**On-time deliveries: ${r.label}** · ${pct(r.summary.on_time_pct)} of ${r.deliveries.length}\n${late.length ? `Late:\n${late.slice(0, 8).map((d) => `- ${d.shipment_number} · ${d.vendor} · arrived ${day(d.received_at)}, due ${day(d.deadline)}`).join('\n')}` : 'Every delivery arrived on or before the deadline first agreed.'}`;
}

function expiringText(r) {
  const t = r.tracker;
  const subs = t.expiring_subscriptions;
  const ws = t.expiring_warranties;
  if (!subs.length && !ws.length) return `Nothing expires in ${t.next_month_label}.`;
  return `**Expiring in ${t.next_month_label}** · ${scopeLabel(r.department)}\n${[
    ...subs.map((x) => `- Subscription: ${x.service}${x.provider ? ` (${x.provider})` : ''} · ${day(x.expiry_date)}${x.auto_renew ? ' · auto-renews' : ''}`),
    ...ws.map((x) => `- Warranty: ${x.product}${x.serial_number ? ` · SN ${x.serial_number}` : ''} · ${day(x.end_date)}`),
  ].slice(0, 12).join('\n')}`;
}

function stockText(r) {
  const st = r.stock;
  const lines = [`**Stock: ${r.label}** · ${scopeLabel(r.department)}`,
    `- Issued: ${st.issued_units} unit(s) · received: ${st.received_units} unit(s)${st.adjustments ? ` · ${st.adjustments} correction(s)` : ''}`,
    `- Right now: ${st.out_count} item(s) out of stock, ${st.low_count} low`];
  if (st.issued_by_product.length) lines.push(`\n### Issued most\n${st.issued_by_product.slice(0, 5).map((x) => `- ${x.name}: ${x.quantity}`).join('\n')}`);
  if (st.issued_to.length && st.issued_to[0].name !== '—') lines.push(`\n### Issued to\n${st.issued_to.slice(0, 5).map((x) => `- ${x.name}: ${x.quantity}`).join('\n')}`);
  return lines.join('\n');
}

function todayText(t) {
  const lines = [`**Today** · ${scopeLabel(t.department)}`];
  lines.push(t.expected.length
    ? `\n### Expected at the gate (${t.expected.length})\n${t.expected.slice(0, 10).map((s) => `- ${s.shipment_number} · ${s.vendor}${s.status === 'gate_blocked' ? ' · **blocked at gate**' : s.late ? ' · **late**' : ''}${s.items ? ` · ${s.items}` : ''}`).join('\n')}`
    : '\nNo delivery is expected at the gate today.');
  if (t.arrived.length) lines.push(`\n### Arrived today (${t.arrived.length})\n${t.arrived.slice(0, 10).map((s) => `- ${s.shipment_number} · ${s.vendor}${s.items ? ` · ${s.items}` : ''}`).join('\n')}`);
  if (t.due_today.length) lines.push(`\n### Due today, not dispatched yet (${t.due_today.length})\n${t.due_today.slice(0, 10).map((w) => `- ${w.wo_number} · ${w.vendor} · ${w.open}`).join('\n')}`);
  lines.push(`\n### ${t.month.label} so far\n- Paid to vendors: ${rs(t.month.paid)} (last month ${rs(t.month.paid_last_month)})\n- Committed: ${rs(t.month.committed)}\n- Unpaid bills now: ${rs(t.month.unpaid_now)}`);
  return lines.join('\n');
}

/**
 * Answer a report question, or return null if the message is not one (the normal intents run).
 * who: { prisma, userId, userRole, userDept, message }
 */
async function handleReportQuestion({ prisma, userId, userRole, userDept, message, now = new Date() }) {
  const kind = detectReportKind(message);
  if (!kind) return null;
  const intent = `REPORT_${kind.toUpperCase()}`;

  if (!REPORT_ROLES.includes(userRole)) {
    // Faculty: only clear report requests are answered here; anything else goes to the normal intents.
    if (!['summary', 'spend', 'email', 'download', 'vendors', 'stages'].includes(kind)) return null;
    return {
      intent,
      text: 'Reports are available to HODs, the super admin and the accountant. Your HOD can share the figures with you.',
      suggestions: ['Show my requests', 'Show low stock', 'Help'],
    };
  }

  const dept = userRole === 'Admin' && userDept ? userDept : detectDepartment(message);

  if (kind === 'today') {
    const t = await todayView(dept);
    return {
      intent, text: todayText(t),
      actionResult: { type: 'REPORT_LINKS', url: `/reports${dept ? `?department=${encodeURIComponent(dept)}` : ''}`, label: 'Today', department: dept, today: true },
      suggestions: ['What did we spend this month?', 'Overdue orders', 'Report for last month'],
    };
  }

  let key = detectPeriod(message, now);
  if (/\btoday\b/i.test(message) && kind === 'spend') key = P.customKey(now, now);
  if (!key) key = DEFAULT_LAST_MONTH.includes(kind) ? P.lastMonthKey(now) : P.thisMonthKey(now);
  const period = P.parsePeriod(key);
  if (!period) return { intent, text: 'I could not work out that period. Try "October", "last month", "Q2" or "this financial year".', suggestions: SUGGEST };
  if (period.from > now) return { intent, text: `${period.label} has not started yet.`, suggestions: SUGGEST };

  const report = await periodReport(period, dept);

  if (kind === 'email') {
    if (period.kind !== 'month') {
      return {
        intent,
        text: `I can email single months only. You can download the ${report.label} report instead, or ask me to email a month such as "email me the October report".`,
        actionResult: links(report),
        suggestions: ['Email me last month\'s report', 'Report for this quarter'],
      };
    }
    const me = await prisma.user.findUnique({ where: { user_id: userId }, select: { email: true } });
    if (!me?.email) return { intent, text: 'Your account has no email address, so I cannot email the report. You can download it instead.', actionResult: links(report) };
    return {
      intent,
      text: `Send the **${report.label}** report${report.department ? ` for ${report.department}` : ' (all departments)'} as a PDF to **${me.email}**?`,
      actionResult: links(report, { confirm_email: me.email, month: period.key }),
      suggestions: ['Report for last month', 'What did we spend this month?'],
    };
  }

  const text = {
    summary: summaryText, download: summaryText, spend: spendText, vendors: vendorsText, stages: stagesText,
    overdue: overdueText, on_time: onTimeText, expiring: expiringText, stock: stockText,
  }[kind](report);
  return {
    intent,
    text,
    actionResult: links(report),
    suggestions: kind === 'summary' || kind === 'download'
      ? [`Top vendors ${period.kind === 'month' ? 'in ' + report.label : 'this quarter'}`, 'Overdue orders', 'What arrives today?', 'Slowest stage this month']
      : SUGGEST,
  };
}

module.exports = { handleReportQuestion, detectPeriod, detectDepartment, detectReportKind, REPORT_ROLES };
