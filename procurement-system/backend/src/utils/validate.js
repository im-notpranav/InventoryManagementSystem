// Input bounds shared by the order-cycle routes. Out-of-range values used to reach the
// database and fail as 500 errors (int overflow, Infinity prices, year-9999 dates).
const MAX_QTY = 1_000_000;
const MAX_UNIT_PRICE = 100_000_000; // ₹10 crore per unit
const MAX_PACKAGES = 10_000;
const DAY = 864e5;

// Whole number in [min, max], or null. Accepts "12" but not "12abc", "1e3" or 1.5.
function intIn(value, min, max) {
  const s = typeof value === 'number' ? String(value) : String(value ?? '').trim();
  if (!/^-?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

// Money with at most 2 decimals in (0, max], or null.
function moneyIn(value, max) {
  const s = String(value ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && n <= max ? n : null;
}

const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };

// A date from today (or `pastDays` back) up to `futureDays` ahead, or null.
function dateIn(value, { pastDays = 0, futureDays = 3 * 365 } = {}) {
  if (value == null || value === '') return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const today = startOfToday().getTime();
  if (d.getTime() < today - pastDays * DAY) return null;
  if (d.getTime() > today + (futureDays + 1) * DAY) return null;
  return d;
}

// Trimmed string cut to max, or '' (never throws on objects / arrays).
const text = (value, max = 1000) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim().slice(0, max) : '');

module.exports = { MAX_QTY, MAX_UNIT_PRICE, MAX_PACKAGES, intIn, moneyIn, dateIn, text, startOfToday };
