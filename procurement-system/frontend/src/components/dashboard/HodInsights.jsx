// HOD dashboard additions (v4): spending, today's arrivals, order-cycle tracker, delays.
// Data: GET /reports/dashboard (own department for an HOD, all for the super admin).
//
// Chart colours were checked with the dataviz palette validator:
//   light  committed #17733f / paid #e5740f  — all checks pass on #ffffff
//   dark   committed #2a9a57 / paid #d9680c  — CVD ΔE 8.0 (floor band), so identity is
//          also carried by the legend, a gap between bars and the hover tooltip.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { IndianRupee, Truck, PackageCheck, Workflow, AlarmClock, ArrowRight, TrendingUp, TrendingDown, CheckCircle2, FileBarChart } from 'lucide-react';
import api from '../../api/axios';
import { Card, Badge, Button, EmptyState } from '../ui';
import { fmtINR, fmtDate, dataOf, cn } from '../../lib/utils';

const SERIES = [
  { key: 'committed', label: 'Committed (work orders)', short: 'Committed', fill: 'fill-[#17733f] dark:fill-[#2a9a57]', bg: 'bg-[#17733f] dark:bg-[#2a9a57]' },
  { key: 'paid', label: 'Paid to vendors', short: 'Paid', fill: 'fill-[#e5740f] dark:fill-[#d9680c]', bg: 'bg-[#e5740f] dark:bg-[#d9680c]' },
];
const compact = (n) => {
  const v = Number(n || 0);
  if (v >= 1e7) return `₹${(v / 1e7).toFixed(1)}Cr`;
  if (v >= 1e5) return `₹${(v / 1e5).toFixed(1)}L`;
  if (v >= 1e3) return `₹${(v / 1e3).toFixed(0)}k`;
  return `₹${v}`;
};

export default function HodInsights() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    api.get('/reports/dashboard')
      .then((r) => { if (alive) setData(dataOf(r, null)); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, []);

  if (failed) return null;
  if (!data) {
    return (
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="skeleton h-72 rounded-2xl xl:col-span-2" />
        <div className="skeleton h-72 rounded-2xl" />
      </div>
    );
  }

  const s = data.spending;
  const delta = (now, before) => (before ? Math.round(((now - before) / before) * 100) : null);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <Card
          className="xl:col-span-2"
          title="Spending"
          icon={IndianRupee}
          description={`${data.department || 'All departments'} · last 6 months`}
          actions={<Button variant="ghost" size="sm" icon={FileBarChart} onClick={() => navigate('/reports')}>Monthly reports</Button>}
        >
          <div className="grid sm:grid-cols-2 gap-3 mb-5">
            <SpendTile label="Committed this month" value={s.committed} delta={delta(s.committed, s.committed_last_month)} swatch={SERIES[0].bg} />
            <SpendTile label="Paid this month" value={s.paid} delta={delta(s.paid, s.paid_last_month)} swatch={SERIES[1].bg} />
          </div>
          <GroupedBars data={s.trend} />
        </Card>

        <Card title={data.department ? 'Top vendors this month' : 'By department this month'} icon={TrendingUp} description="Work orders issued (committed)">
          <HBars rows={data.department ? s.by_vendor : s.by_department} empty="No work orders issued this month." />
          {!data.department && s.by_vendor.length > 0 && (
            <div className="mt-5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500 mb-2">Top vendors</p>
              <HBars rows={s.by_vendor} />
            </div>
          )}
        </Card>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <TodayCard today={data.today} />
        <Card className="xl:col-span-2" title="Order cycle tracker" icon={Workflow} description="Every open request, the stage it is in and for how long" padded={false}>
          <Tracker rows={data.tracker} stages={data.stages} onOpen={(r) => navigate(`/purchase-requests?id=${r.request_id}`)} />
        </Card>
      </div>

      <Card title="Overdue & delays" icon={AlarmClock} description="Things that are late or waiting too long">
        {data.delays.length === 0 ? (
          <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600" />
            <p className="text-sm font-medium text-emerald-800">Nothing is late. Every order is on schedule.</p>
          </div>
        ) : (
          <ul className="space-y-2">
            {data.delays.map((d, i) => (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => navigate(d.link)}
                  className={cn(
                    'w-full text-left flex items-center gap-3 rounded-xl border px-4 py-3 hover:shadow-sm transition-shadow',
                    d.severity === 'high' ? 'border-red-200 bg-red-50/60' : d.severity === 'medium' ? 'border-amber-200 bg-amber-50/60' : 'border-slate-200',
                  )}
                >
                  <Badge tone={d.severity === 'high' ? 'red' : d.severity === 'medium' ? 'amber' : 'slate'}>{d.severity === 'high' ? 'Overdue' : d.severity === 'medium' ? 'Delayed' : 'Waiting'}</Badge>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-slate-800">{d.title}</p>
                    <p className="text-xs text-slate-500 truncate">{d.sub}</p>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function SpendTile({ label, value, delta, swatch }) {
  const up = delta != null && delta >= 0;
  return (
    <div className="rounded-xl border border-slate-200 p-3.5">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500">
        <span className={cn('w-2.5 h-2.5 rounded-sm', swatch)} />{label}
      </p>
      <p className="mt-1 text-2xl font-bold tabular text-slate-900">{fmtINR(value)}</p>
      <p className="text-xs text-slate-500 flex items-center gap-1">
        {delta == null
          ? 'Nothing last month to compare'
          : <>{up ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}{Math.abs(delta)}% {up ? 'more' : 'less'} than last month</>}
      </p>
    </div>
  );
}

// Grouped bars per month (committed, paid). One y-scale, recessive grid, hover tooltip.
export function GroupedBars({ data }) {
  const [hover, setHover] = useState(null);
  const max = Math.max(1, ...data.flatMap((d) => [d.committed, d.paid]));
  const H = 170;
  const W = 600;
  const top = 12;
  const plot = H - top - 22;
  const slot = W / data.length;
  const bw = Math.min(26, slot / 3.2);
  const y = (v) => top + plot - (v / max) * plot;

  return (
    <div className="relative">
      <div className="flex flex-wrap gap-4 mb-2 text-xs text-slate-600">
        {SERIES.map((x) => <span key={x.key} className="inline-flex items-center gap-1.5"><span className={cn('w-2.5 h-2.5 rounded-sm', x.bg)} />{x.label}</span>)}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-44" role="img" aria-label="Committed and paid per month for the last 6 months">
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line x1="0" x2={W} y1={y(t * max)} y2={y(t * max)} className="stroke-slate-200" strokeWidth="1" />
            {t > 0 && <text x="2" y={y(t * max) - 3} className="fill-slate-400" fontSize="10">{compact(t * max)}</text>}
          </g>
        ))}
        {data.map((d, i) => {
          const cx = slot * i + slot / 2;
          return (
            <g key={d.month} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={slot * i} y={0} width={slot} height={H} className={hover === i ? 'fill-slate-100' : 'fill-transparent'} opacity={hover === i ? 0.6 : 1} />
              {SERIES.map((ser, k) => {
                const v = d[ser.key];
                if (!(v > 0)) return null;
                const x = k === 0 ? cx - bw - 1 : cx + 1; // 2px gap between the pair
                return <path key={ser.key} className={ser.fill} d={roundedTop(x, y(v), bw, (v / max) * plot)} />;
              })}
              <text x={cx} y={H - 5} textAnchor="middle" className="fill-slate-500" fontSize="11">{d.label}</text>
            </g>
          );
        })}
      </svg>
      {hover != null && (
        <div
          className="pointer-events-none absolute top-8 z-10 rounded-lg border border-slate-200 bg-surface px-3 py-2 text-xs shadow-lg"
          style={{ left: `${Math.min(75, Math.max(0, ((hover + 0.5) / data.length) * 100 - 12))}%` }}
        >
          <p className="font-semibold text-slate-800 mb-1">{data[hover].label}</p>
          {SERIES.map((ser) => (
            <p key={ser.key} className="flex items-center gap-1.5 text-slate-600">
              <span className={cn('w-2 h-2 rounded-sm', ser.bg)} />{ser.short}: <span className="tabular font-semibold text-slate-900">{fmtINR(data[hover][ser.key])}</span>
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

// Bar with a 4px rounded top, flat on the baseline.
function roundedTop(x, y, w, h) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

export function HBars({ rows, empty, format = fmtINR }) {
  if (!rows?.length) return <p className="text-sm text-slate-500">{empty || 'Nothing yet.'}</p>;
  const max = Math.max(...rows.map((r) => r.amount), 1);
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.name}>
          <div className="flex justify-between gap-2 text-xs mb-1">
            <span className="text-slate-700 truncate">{r.name}</span>
            <span className="tabular font-semibold text-slate-900">{format(r.amount)}</span>
          </div>
          <div className="h-2 rounded-full bg-slate-100">
            <div className="h-2 rounded-full bg-[#17733f] dark:bg-[#2a9a57]" style={{ width: `${Math.max(3, (r.amount / max) * 100)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function TodayCard({ today }) {
  const navigate = useNavigate();
  const rows = useMemo(() => [
    ...today.expected.map((s) => ({ ...s, kind: s.status === 'gate_blocked' ? 'blocked' : s.late ? 'late' : 'expected' })),
    ...today.arrived.map((s) => ({ ...s, kind: 'arrived' })),
  ], [today]);
  return (
    <Card title="Today's arrivals" icon={Truck} description={`${today.expected.length} expected · ${today.arrived.length} arrived`}>
      {rows.length === 0 ? (
        <EmptyState compact icon={Truck} title="No deliveries today" description="Dispatched deliveries due today appear here." />
      ) : (
        <ul className="space-y-2">
          {rows.map((s) => (
            <li key={`${s.kind}-${s.shipment_id}`}>
              <button
                type="button"
                onClick={() => navigate(s.kind === 'arrived' ? '/goods-review' : '/work-orders')}
                className="w-full text-left flex items-center gap-3 rounded-xl border border-slate-200 px-3 py-2.5 hover:bg-slate-50"
              >
                <span className={cn('w-9 h-9 rounded-lg grid place-items-center shrink-0', s.kind === 'arrived' ? 'bg-emerald-50 text-emerald-600' : s.kind === 'blocked' ? 'bg-red-50 text-red-600' : 'bg-slate-100 text-slate-600')}>
                  {s.kind === 'arrived' ? <PackageCheck className="w-4 h-4" /> : <Truck className="w-4 h-4" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-slate-800 truncate">{s.vendor}</p>
                  <p className="text-xs text-slate-500 truncate">{s.pr_number} · {s.vehicle_number || s.shipment_number}</p>
                </div>
                <Badge tone={{ arrived: 'emerald', blocked: 'red', late: 'amber', expected: 'blue' }[s.kind]}>
                  {{ arrived: 'Arrived', blocked: 'Blocked', late: `Late · ${fmtDate(s.expected_arrival)}`, expected: 'Due today' }[s.kind]}
                </Badge>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Tracker({ rows, stages, onOpen }) {
  if (!rows.length) {
    return <div className="p-5"><EmptyState compact icon={Workflow} title="No open requests" description="Requests appear here from approval until delivery." /></div>;
  }
  return (
    <ul className="divide-y divide-slate-100">
      {rows.slice(0, 8).map((r) => (
        <li key={r.request_id}>
          <button type="button" onClick={() => onOpen(r)} className="w-full text-left px-5 py-3 hover:bg-slate-50">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-800"><span className="font-mono text-brand-700">{r.pr_number}</span> · <span className="font-normal text-slate-600">{r.items}</span></p>
                <p className="text-xs text-slate-500">{r.stage_label}{r.status === 'rfq_sent' ? ` · ${r.quotes}/${r.invited} quotes` : ''}</p>
              </div>
              <span className={cn('text-xs font-semibold tabular', r.days >= 7 ? 'text-red-600' : r.days >= 3 ? 'text-amber-700' : 'text-slate-500')}>
                {r.days === 0 ? 'today' : `${r.days} day${r.days === 1 ? '' : 's'} in stage`}
              </span>
            </div>
            <div className="mt-2 flex gap-1" aria-label={`Stage ${r.stage + 1} of ${stages.length}: ${r.stage_label}`}>
              {stages.map((st, i) => (
                <span
                  key={st.status}
                  title={st.label}
                  className={cn('h-1.5 flex-1 rounded-full',
                    i < r.stage ? 'bg-[#17733f] dark:bg-[#2a9a57]' : i === r.stage ? (r.days >= 7 ? 'bg-red-500' : r.days >= 3 ? 'bg-amber-500' : 'bg-brand-500') : 'bg-slate-200')}
                />
              ))}
            </div>
          </button>
        </li>
      ))}
    </ul>
  );
}
