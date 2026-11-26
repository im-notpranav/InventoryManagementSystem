// Accountant home: bills waiting, approved but unpaid (with ageing), paid this month,
// balances by vendor and the latest payments. Data: GET /api/billing/summary.
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Receipt, Wallet, CheckCircle2, Undo2, AlertTriangle, ArrowRight } from 'lucide-react';
import api from '../../api/axios';
import { useAuth } from '../../context/AuthContext';
import { StatCard, Card, EmptyState, ErrorState } from '../ui';
import { fmtINR, fmtDate, dataOf, errMsg, cn } from '../../lib/utils';
import MyTasks from './MyTasks';

const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);

export default function AccountantDashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const go = (to) => () => navigate(to);
  const [s, setS] = useState(null);
  const [error, setError] = useState('');

  const load = () => {
    setError('');
    api.get('/billing/summary')
      .then((r) => setS(dataOf(r, null)))
      .catch((e) => setError(errMsg(e, 'Could not load the billing summary')));
  };
  useEffect(load, []);

  if (error) return <ErrorState message={error} onRetry={load} />;

  const change = s ? pct(s.paid_this_month.amount, s.paid_last_month.amount) : null;
  const maxAge = s ? Math.max(1, ...s.ageing.map((b) => b.amount)) : 1;

  return (
    <div className="space-y-6">
      <section className="surface p-6 sm:p-8">
        <p className="text-sm text-slate-500">Accounts office</p>
        <h1 className="text-2xl font-bold text-slate-900 mt-1">Hello, {user?.name?.split(' ')[0] || 'there'}</h1>
        <p className="text-sm text-slate-600 mt-1">Bills waiting for you, money still owed, and what was paid this month.</p>
      </section>

      <MyTasks compact />

      <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
        <StatCard label="Bills to approve" value={s ? s.to_approve.count : '—'} icon={Receipt} tone={s?.to_approve.count ? 'amber' : 'slate'} onClick={go('/billing?status=reviewed')}
          hint={s ? `${fmtINR(s.to_approve.amount)}${s.to_approve.self_approved ? ` · ${s.to_approve.self_approved} self-approved` : ''}` : ''} />
        <StatCard label="Approved, unpaid" value={s ? fmtINR(s.unpaid.balance) : '—'} icon={Wallet} tone={s?.unpaid.count ? 'violet' : 'slate'} onClick={go('/billing?status=bill_approved')}
          hint={s ? `${s.unpaid.count} bill(s)${s.unpaid.part_paid ? ` · ${s.unpaid.part_paid} part paid` : ''}` : ''} />
        <StatCard label="Paid this month" value={s ? fmtINR(s.paid_this_month.amount) : '—'} icon={CheckCircle2} tone="emerald"
          hint={s ? `${s.paid_this_month.count} payment(s)${change != null ? ` · ${change >= 0 ? '+' : ''}${change}% vs last month` : ''}` : ''} />
        <StatCard label="Sent back" value={s ? s.returned.count : '—'} icon={Undo2} tone={s?.returned.count ? 'red' : 'slate'} onClick={go('/billing?status=bill_returned')}
          hint="Waiting for the vendor or HOD" />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Unpaid by age" description="Approved bills, counted from the approval date" icon={AlertTriangle}>
          {!s ? <div className="skeleton h-32" /> : s.unpaid.count === 0 ? (
            <EmptyState compact title="Nothing unpaid" description="Every approved bill is paid." />
          ) : (
            <ul className="space-y-3">
              {s.ageing.map((b, i) => (
                <li key={b.label}>
                  <div className="flex justify-between text-sm">
                    <span className={cn('font-medium', i === 3 && b.count ? 'text-red-700' : 'text-slate-700')}>{b.label}</span>
                    <span className="tabular text-slate-600">{b.count} · {fmtINR(b.amount)}</span>
                  </div>
                  <div className="mt-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div className={cn('h-full rounded-full', i >= 2 ? 'bg-red-400' : 'bg-brand-500')} style={{ width: `${(b.amount / maxAge) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Owed by vendor" description="Largest balances first" icon={Wallet}>
          {!s ? <div className="skeleton h-32" /> : s.by_vendor.length === 0 ? (
            <EmptyState compact title="No balances" description="No vendor is waiting for money." />
          ) : (
            <ul className="divide-y divide-slate-100">
              {s.by_vendor.map((v) => (
                <li key={v.vendor} className="flex justify-between gap-3 py-2 text-sm">
                  <span className="text-slate-800 truncate">{v.vendor}</span>
                  <span className="tabular font-semibold text-slate-900 shrink-0">{fmtINR(v.balance)} <span className="text-xs font-normal text-slate-500">· {v.bills} bill(s)</span></span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card
        title="Latest payments this month"
        icon={CheckCircle2}
        actions={<Link to="/billing?status=paid" className="inline-flex items-center gap-1 text-sm font-medium text-brand-600">All bills <ArrowRight className="w-4 h-4" /></Link>}
      >
        {!s ? <div className="skeleton h-24" /> : s.recent_payments.length === 0 ? (
          <EmptyState compact title="No payments yet this month" />
        ) : (
          <div className="overflow-x-auto -mx-1">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-[0.06em] text-slate-500">
                  <th className="py-2 px-1 font-semibold">Date</th>
                  <th className="py-2 px-1 font-semibold">Vendor</th>
                  <th className="py-2 px-1 font-semibold hidden sm:table-cell">Invoice</th>
                  <th className="py-2 px-1 font-semibold hidden md:table-cell">Mode · ref</th>
                  <th className="py-2 px-1 font-semibold text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {s.recent_payments.map((p) => (
                  <tr key={p.payment_id}>
                    <td className="py-2 px-1 text-slate-600 whitespace-nowrap">{fmtDate(p.paid_on)}</td>
                    <td className="py-2 px-1 text-slate-800">{p.vendor}</td>
                    <td className="py-2 px-1 font-mono text-xs text-slate-600 hidden sm:table-cell">{p.invoice_number}</td>
                    <td className="py-2 px-1 text-slate-600 hidden md:table-cell">{p.mode}{p.ref ? ` · ${p.ref}` : ''}</td>
                    <td className="py-2 px-1 text-right tabular font-semibold text-slate-900">{fmtINR(p.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {s?.modes?.length > 0 && (
          <p className="mt-3 text-xs text-slate-500">By mode this month: {s.modes.map((m) => `${m.mode} ${fmtINR(m.amount)}`).join(' · ')}</p>
        )}
      </Card>
    </div>
  );
}
