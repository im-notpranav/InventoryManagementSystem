// Report periods and IST calendar helpers, shared by the Reports page, PDF / Excel and the chatbot.
//
// A period key names the span a report covers:
//   '2026-10'                 one month (October 2026)
//   'FY2026-Q1'               a quarter of financial year 2026-27: Q1 Apr–Jun 2026 … Q4 Jan–Mar 2027
//   'FY2026'                  financial year 2026-27: 1 Apr 2026 to 31 Mar 2027
//   '2026-10-05_2026-11-12'   any range of whole days, both days included (at most 366 days)
// All boundaries are IST midnights whatever the server's time zone.
const DAY = 864e5;
const IST = 330 * 60e3; // UTC+05:30
const MAX_CUSTOM_DAYS = 366;
const pad = (n) => String(n).padStart(2, '0');

const ist = (d) => new Date(new Date(d).getTime() + IST); // read the result with getUTC*()
const istMidnight = (y, m, day = 1) => new Date(Date.UTC(y, m, day) - IST); // m is 0-based, may overflow
const istDayStart = (d) => { const x = ist(d); return istMidnight(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()); };
const dayAfter = (d) => new Date(istDayStart(d).getTime() + DAY); // first instant after day d ends

const monthKey = (d) => { const x = ist(d); return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}`; };
const parseMonth = (month) => String(month).split('-').map(Number);
const monthRange = (month) => {
  const [y, m] = parseMonth(month);
  return { from: istMidnight(y, m - 1), to: istMidnight(y, m) };
};
const shiftMonth = (month, by) => {
  const [y, m] = parseMonth(month);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
};
const isMonth = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || ''));
const monthLabel = (month, short = false) => {
  const [y, m] = parseMonth(month);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleString('en-IN', short ? { month: 'short', timeZone: 'UTC' } : { month: 'long', year: 'numeric', timeZone: 'UTC' });
};
// Months from `first` to `last`, both included.
const monthsBetween = (first, last) => {
  const out = [];
  for (let m = first; m <= last && out.length < 60; m = shiftMonth(m, 1)) out.push(m);
  return out;
};

// Financial year (Apr–Mar) that a date falls in, as its starting calendar year.
const fyOf = (d = new Date()) => { const x = ist(d); return x.getUTCMonth() >= 3 ? x.getUTCFullYear() : x.getUTCFullYear() - 1; };
// FY quarter of a date: 1 = Apr–Jun … 4 = Jan–Mar.
const fyQuarterOf = (d = new Date()) => Math.floor(((ist(d).getUTCMonth() + 9) % 12) / 3) + 1;
const fyLabel = (y) => `FY ${y}-${String(y + 1).slice(2)}`;
const dayLabel = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

const KINDS = {
  month: { noun: 'this month', prev: 'last month', unit: 'month' },
  quarter: { noun: 'this quarter', prev: 'the previous quarter', unit: 'quarter' },
  fy: { noun: 'this financial year', prev: 'the previous financial year', unit: 'financial year' },
  custom: { noun: 'in this period', prev: 'the previous period of the same length', unit: 'period' },
};

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const QUARTER_RE = /^FY(\d{4})-Q([1-4])$/i;
const FY_RE = /^FY(\d{4})$/i;
const CUSTOM_RE = /^(\d{4})-(\d{2})-(\d{2})_(\d{4})-(\d{2})-(\d{2})$/;

const quarterKey = (y, q) => `FY${y}-Q${q}`;
const prevQuarterKey = (y, q) => (q === 1 ? quarterKey(y - 1, 4) : quarterKey(y, q - 1));

function build(kind, key, from, to, label, prevKey, prevRange) {
  return {
    kind, key, from, to, label, ...KINDS[kind],
    prev_key: prevKey || null,
    prev_from: prevRange.from, prev_to: prevRange.to,
    first_month: monthKey(from), last_month: monthKey(new Date(to.getTime() - 1)),
  };
}

/** Period for a key, or null if the key is not valid. See the top of this file for the forms. */
function parsePeriod(raw) {
  const key = String(raw || '').trim();
  let m = key.match(MONTH_RE);
  if (m) {
    const { from, to } = monthRange(key);
    const prev = shiftMonth(key, -1);
    return build('month', key, from, to, monthLabel(key), prev, monthRange(prev));
  }
  m = key.match(QUARTER_RE);
  if (m) {
    const y = Number(m[1]);
    const q = Number(m[2]);
    const from = istMidnight(y, 3 + (q - 1) * 3);
    const to = istMidnight(y, 3 + q * 3);
    const lastM = monthKey(new Date(to - 1));
    const span = `${monthLabel(monthKey(from), true)}–${monthLabel(lastM, true)} ${lastM.slice(0, 4)}`;
    // The quarter before starts three months earlier (month indexes may go below 0: Q1's is Jan–Mar).
    return build('quarter', quarterKey(y, q), from, to, `Q${q} ${fyLabel(y)} (${span})`, prevQuarterKey(y, q), { from: istMidnight(y, (q - 2) * 3 + 3), to: from });
  }
  m = key.match(FY_RE);
  if (m) {
    const y = Number(m[1]);
    return build('fy', `FY${y}`, istMidnight(y, 3), istMidnight(y + 1, 3), `${fyLabel(y)} (Apr ${y} – Mar ${y + 1})`, `FY${y - 1}`, { from: istMidnight(y - 1, 3), to: istMidnight(y, 3) });
  }
  m = key.match(CUSTOM_RE);
  if (m) {
    const [y1, m1, d1, y2, m2, d2] = m.slice(1).map(Number);
    const from = istMidnight(y1, m1 - 1, d1);
    const to = istMidnight(y2, m2 - 1, d2 + 1);
    // Reject dates that roll over (e.g. 31 Feb) and empty or over-long ranges.
    if (ist(from).getUTCDate() !== d1 || ist(new Date(to - DAY)).getUTCDate() !== d2) return null;
    const len = Math.round((to - from) / DAY);
    if (len < 1 || len > MAX_CUSTOM_DAYS) return null;
    const label = len === 1 ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(new Date(to - DAY))}`;
    return build('custom', key, from, to, label, null, { from: new Date(from - len * DAY), to: from });
  }
  return null;
}

// Keys for "now".
const thisMonthKey = (now = new Date()) => monthKey(now);
const lastMonthKey = (now = new Date()) => shiftMonth(monthKey(now), -1);
const thisQuarterKey = (now = new Date()) => quarterKey(fyOf(now), fyQuarterOf(now));
const lastQuarterKey = (now = new Date()) => prevQuarterKey(fyOf(now), fyQuarterOf(now));
const thisFyKey = (now = new Date()) => `FY${fyOf(now)}`;
const customKey = (from, to) => {
  const f = (d) => { const x = ist(d); return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`; };
  return `${f(from)}_${f(to)}`;
};

/** Period from request input: ?period=… wins, else ?month=…, else last full month. Null if invalid. */
function periodFrom(source = {}) {
  if (source.period) return parsePeriod(source.period);
  if (source.month) return isMonth(source.month) ? parsePeriod(source.month) : null;
  return parsePeriod(lastMonthKey());
}

module.exports = {
  DAY, IST, ist, istMidnight, istDayStart, dayAfter,
  monthKey, parseMonth, monthRange, shiftMonth, isMonth, monthLabel, monthsBetween,
  fyOf, fyQuarterOf, fyLabel, parsePeriod, periodFrom,
  thisMonthKey, lastMonthKey, thisQuarterKey, lastQuarterKey, thisFyKey, customKey,
};
