// Report period keys, matching backend/src/modules/reports/reports.period.js:
//   '2026-10' month · 'FY2026-Q1' quarter of FY 2026-27 (Q1 = Apr–Jun) · 'FY2026' Apr 2026–Mar 2027
//   '2026-10-05_2026-11-12' date range, both days included (at most 366 days)
const pad = (n) => String(n).padStart(2, '0');

export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const ym = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
export const thisMonth = () => ym(new Date());
export const lastMonth = () => { const d = new Date(); return ym(new Date(d.getFullYear(), d.getMonth() - 1, 1)); };
export const fyOf = (d = new Date()) => (d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1);
export const quarterOf = (d = new Date()) => Math.floor(((d.getMonth() + 9) % 12) / 3) + 1;
export const fyLabel = (y) => `FY ${y}-${String(y + 1).slice(2)}`;
export const QUARTERS = [
  { q: 1, label: 'Q1 · Apr–Jun' }, { q: 2, label: 'Q2 · Jul–Sep' }, { q: 3, label: 'Q3 · Oct–Dec' }, { q: 4, label: 'Q4 · Jan–Mar' },
];

/** { kind, month?, fy?, q?, from?, to? } for a key, or null. */
export function parseKey(key) {
  const k = String(key || '');
  let m = k.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (m) return { kind: 'month', month: k };
  m = k.match(/^FY(\d{4})-Q([1-4])$/i);
  if (m) return { kind: 'quarter', fy: Number(m[1]), q: Number(m[2]) };
  m = k.match(/^FY(\d{4})$/i);
  if (m) return { kind: 'fy', fy: Number(m[1]) };
  m = k.match(/^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/);
  if (m) return { kind: 'custom', from: m[1], to: m[2] };
  return null;
}

/** Key for the parts of a period. */
export function makeKey(p) {
  if (p.kind === 'month') return p.month;
  if (p.kind === 'quarter') return `FY${p.fy}-Q${p.q}`;
  if (p.kind === 'fy') return `FY${p.fy}`;
  if (p.kind === 'custom' && p.from && p.to) return `${p.from}_${p.to}`;
  return null;
}

/** Sensible starting key when switching to a kind. */
export function defaultKey(kind) {
  const now = new Date();
  if (kind === 'month') return lastMonth();
  if (kind === 'quarter') return `FY${fyOf(now)}-Q${quarterOf(now)}`;
  if (kind === 'fy') return `FY${fyOf(now)}`;
  const from = new Date(now.getFullYear(), now.getMonth(), 1);
  return `${ymd(from)}_${ymd(now)}`;
}

/** Financial years to offer, newest first. */
export const recentFys = (count = 6) => Array.from({ length: count }, (_, i) => fyOf() - i);
