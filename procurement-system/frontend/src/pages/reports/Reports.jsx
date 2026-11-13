// Monthly procurement report: orders placed, deliveries received, spending & payments,
// time per stage, vendor performance, subscriptions & warranties and overdue orders,
// with highlights. Download as PDF or Excel, or email it now.
// The PDF is emailed in the first days of each month to each HOD (own department), the
// super admin and the accountant (all departments); the send history shows who got it.
// HODs see only their department; the super admin and the accountant can pick a
// department or view all.
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  FileBarChart, Download, ShoppingCart, PackageCheck, IndianRupee, Wallet, AlarmClock, Timer, Lightbulb,
  Sheet, Send, History, Route, Repeat, ShieldCheck, Ban,
} from 'lucide-react';
import api from '../../api/axios';
import { useAuth } from '../../context/AuthContext';
import { GroupedBars, HBars } from '../../components/dashboard/HodInsights';
import { PageHeader, StatCard, Card, DataTable, Button, Field, Input, Select, StatusBadge, Badge, ErrorState, useToast, useConfirm } from '../../components/ui';
import { DEPARTMENTS } from '../../lib/departments';
import { fmtINR, fmtDate, fmtDateTime, dataOf, errMsg } from '../../lib/utils';

const ym = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const lastMonth = () => { const d = new Date(); return ym(new Date(d.getFullYear(), d.getMonth() - 1, 1)); };
const thisMonth = () => ym(new Date());
const pct = (v) => (v == null ? '—' : `${v}%`);
const days = (v) => (v == null ? '—' : `${v} d`);

export default function Reports() {
  const { user } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const month = /^\d{4}-\d{2}$/.test(params.get('month') || '') ? params.get('month') : lastMonth();
  const canPickDept = !(user?.role === 'Admin' && user?.department);
  const dept = canPickDept ? (params.get('department') || '') : user?.department;
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [downloading, setDownloading] = useState('');
  const [sending, setSending] = useState(false);
  const [sends, setSends] = useState([]);

  const set = (k, v) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); return p; }, { replace: true });
  const query = { month, department: canPickDept ? dept || undefined : undefined };

  const loadSends = async () => {
    try {
      const res = await api.get('/reports/monthly/sends', { params: { month, department: canPickDept ? dept || 'all' : undefined } });
      setSends(dataOf(res, []));
    } catch {
      setSends([]);
    }
  };

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(dataOf(await api.get('/reports/monthly', { params: query }), null));
    } catch (e) {
      setError(errMsg(e, 'Could not load the report'));
    } finally {
      setLoading(false);
    }
    loadSends();
  };
  useEffect(() => { load(); }, [month, dept]); // eslint-disable-line react-hooks/exhaustive-deps

  const download = async (kind) => {
    setDownloading(kind);
    try {
      const res = await api.get(`/reports/monthly/${kind}`, { params: query, responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `procurement-report-${month}${dept ? `-${dept.replace(/[^A-Za-z0-9]+/g, '')}` : ''}.${kind}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      toast.error(errMsg(e, kind === 'xlsx' ? 'Could not download the Excel file' : 'Could not download the PDF'));
    } finally {
      setDownloading('');
    }
  };

  const sendNow = async () => {
    const who = dept ? `the HOD(s) of ${dept}` : 'the super admin and the accountant';
    const partial = month === thisMonth();
    const ok = await confirm({
      title: `Email the ${report?.label || month} report now?`,
      message: `The PDF goes to ${who}.${partial ? ' This month is not over yet, so it will show the figures so far.' : ''}`,
      confirmText: 'Send now',
    });
    if (!ok) return;
    setSending(true);
    try {
      const res = await api.post('/reports/monthly/send', { month, department: canPickDept ? dept || undefined : undefined });
      const r = dataOf(res, {});
      if (r.failed) toast.error(res.data?.message || `${r.failed} email(s) failed`);
      else toast.success(res.data?.message || 'Report emailed');
    } catch (e) {
      toast.error(errMsg(e, 'Could not send the report'));
    } finally {
      setSending(false);
      loadSends();
    }
  };

  if (error) return <ErrorState message={error} onRetry={load} />;
  const s = report?.summary;
  const t = report?.tracker;
  const flat = { className: '!border-0 !shadow-none !rounded-none' };
  const pastMonth = month < thisMonth();

  return (
    <div className="space-y-6">
      <PageHeader
        title="Monthly reports"
        subtitle="What was ordered, what arrived, what was spent and how vendors performed. Emailed as a PDF in the first days of every month."
        icon={FileBarChart}
        actions={(
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" icon={Send} loading={sending} onClick={sendNow} disabled={!report}>Send now</Button>
            <Button variant="secondary" icon={Sheet} loading={downloading === 'xlsx'} onClick={() => download('xlsx')} disabled={!report}>Excel</Button>
            <Button icon={Download} loading={downloading === 'pdf'} onClick={() => download('pdf')} disabled={!report}>Download PDF</Button>
          </div>
        )}
      />

      <div className="surface p-4 flex flex-wrap gap-3 items-end">
        <Field label="Month" className="w-44">
          <Input type="month" max={thisMonth()} value={month} onChange={(e) => set('month', e.target.value)} />
        </Field>
        {canPickDept ? (
          <Field label="Department" className="w-52">
            <Select value={dept} onChange={(e) => set('department', e.target.value)}>
              <option value="">All departments</option>
              {DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}
            </Select>
          </Field>
        ) : (
          <p className="text-sm text-slate-600 pb-2">Department: <b>{user?.department}</b></p>
        )}
        {report && <p className="text-sm text-slate-500 pb-2 ml-auto">{report.label}</p>}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard index={0} loading={loading} label="Orders placed" value={s?.orders_placed ?? 0} icon={ShoppingCart} tone="brand" />
        <StatCard index={1} loading={loading} label="Deliveries received" value={s?.deliveries_received ?? 0} icon={PackageCheck} tone="emerald" hint={s ? `${pct(s.on_time_pct)} on time` : undefined} />
        <StatCard index={2} loading={loading} label="Committed" value={fmtINR(s?.committed)} icon={IndianRupee} tone="violet" hint="Work orders issued" />
        <StatCard index={3} loading={loading} label="Paid to vendors" value={fmtINR(s?.paid)} icon={Wallet} tone="blue" hint={s?.change_pct != null ? `${s.change_pct >= 0 ? '+' : ''}${s.change_pct}% vs last month` : undefined} />
        <StatCard index={4} loading={loading} label="Unpaid bills" value={fmtINR(s?.outstanding)} icon={Wallet} tone={s?.outstanding ? 'amber' : 'slate'} hint={pastMonth ? 'At month end' : 'Right now'} />
        <StatCard index={5} loading={loading} label="Avg. request to arrival" value={s?.avg_cycle_days == null ? '—' : `${s.avg_cycle_days} d`} icon={Timer} tone="slate" />
        <StatCard index={6} loading={loading} label={pastMonth ? 'Overdue at month end' : 'Overdue now'} value={s?.overdue_orders ?? 0} icon={AlarmClock} tone={s?.overdue_orders ? 'red' : 'slate'} hint={s?.cancelled_orders ? `${s.cancelled_orders} cancelled` : undefined} />
        <StatCard index={7} loading={loading} label="Subscriptions renewed" value={fmtINR(s?.subscription_spend)} icon={Repeat} tone="slate" hint={s?.expiring_next_month ? `${s.expiring_next_month} expiring next month` : undefined} />
      </div>

      {report && (
        <>
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
            <Card className="xl:col-span-2" title="Spending trend" icon={IndianRupee} description="Six months up to the selected month">
              <GroupedBars data={report.spending.trend} />
            </Card>
            <Card title="Highlights" icon={Lightbulb}>
              <ul className="space-y-2.5">
                {report.insights.map((t) => <li key={t} className="text-sm text-slate-700 leading-snug">• {t.replace(/Rs\. /g, '₹')}</li>)}
              </ul>
            </Card>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <Card title="Paid by vendor" icon={Wallet}><HBars rows={report.spending.by_vendor} empty="No payments this month." /></Card>
            <Card title={report.department ? 'Accepted goods by category' : 'Committed by department'} icon={IndianRupee}>
              <HBars rows={report.department ? report.spending.by_category : report.spending.committed_by_department} empty="Nothing this month." />
            </Card>
            <Card title="Top items by value" icon={PackageCheck}><HBars rows={report.spending.top_products} empty="No goods accepted this month." /></Card>
          </div>

          <Card title="Time per stage" icon={Route} padded={false} description="Steps of the order cycle finished this month: how long they took">
            <DataTable
              {...flat}
              rowKey="key"
              rows={report.stages}
              columns={[
                { key: 'label', header: 'Step', render: (x) => <span className="font-medium text-slate-800">{x.label}</span> },
                { key: 'count', header: 'Finished', align: 'right', render: (x) => <span className="tabular">{x.count}</span> },
                {
                  key: 'avg_days', header: 'Average', align: 'right',
                  render: (x) => {
                    const slowest = Math.max(...report.stages.filter((y) => y.count).map((y) => y.avg_days));
                    return <span className={`tabular ${x.count && x.avg_days === slowest && x.avg_days >= 1 ? 'font-semibold text-red-600' : 'text-slate-900'}`}>{days(x.avg_days)}</span>;
                  },
                },
                { key: 'max_days', header: 'Longest', align: 'right', hideBelow: 'md', render: (x) => <span className="tabular text-slate-600">{days(x.max_days)}</span> },
                { key: 'slowest', header: 'Longest item', hideBelow: 'lg', render: (x) => <span className="font-mono text-[12px] text-slate-500">{x.slowest || '—'}</span> },
              ]}
            />
          </Card>

          <Card title={`Orders placed (${report.orders.list.length})`} icon={ShoppingCart} padded={false}>
            <DataTable
              {...flat}
              rowKey="pr_number"
              rows={report.orders.list}
              emptyTitle="No requests raised this month"
              columns={[
                { key: 'pr_number', header: 'Request', render: (o) => <span className="font-mono text-[12.5px] font-semibold text-brand-700">{o.pr_number}</span> },
                { key: 'items', header: 'Items', render: (o) => <span className="text-slate-700 cell-text block">{o.items}</span> },
                { key: 'department', header: 'Department', hideBelow: 'lg' },
                { key: 'requested_by', header: 'Raised by', hideBelow: 'md' },
                { key: 'requested_at', header: 'Date', hideBelow: 'md', render: (o) => <span className="text-xs text-slate-600">{fmtDate(o.requested_at)}</span> },
                { key: 'status', header: 'Status', render: (o) => <StatusBadge status={o.status} /> },
              ]}
            />
          </Card>

          <Card title={`Deliveries received (${report.deliveries.length})`} icon={PackageCheck} padded={false}>
            <DataTable
              {...flat}
              rowKey="shipment_number"
              rows={report.deliveries}
              emptyTitle="No deliveries arrived this month"
              columns={[
                { key: 'shipment_number', header: 'Delivery', render: (x) => <span className="font-mono text-[12.5px] font-semibold text-slate-800">{x.shipment_number}</span> },
                { key: 'vendor', header: 'Vendor' },
                { key: 'items', header: 'Items', hideBelow: 'md', render: (x) => <span className="text-slate-700 cell-text block">{x.items}</span> },
                { key: 'received_at', header: 'Received', render: (x) => <span className="text-xs text-slate-600">{fmtDate(x.received_at)}</span> },
                {
                  key: 'on_time', header: 'On time',
                  render: (x) => (
                    <span className="inline-flex items-center gap-1.5">
                      {x.on_time ? <Badge tone="emerald">On time</Badge> : <Badge tone="amber">Late</Badge>}
                      {x.extended && <span className="text-[11px] text-slate-400" title="Measured against the deadline first agreed">deadline extended</span>}
                    </span>
                  ),
                },
              ]}
            />
          </Card>

          <Card title={`Payments made (${report.spending.payments.length})`} icon={Wallet} padded={false}>
            <DataTable
              {...flat}
              rowKey={(p) => `${p.shipment_number}-${p.paid_on}-${p.amount}`}
              rows={report.spending.payments}
              emptyTitle="No payments this month"
              columns={[
                { key: 'paid_on', header: 'Date', render: (p) => <span className="text-xs text-slate-600">{fmtDate(p.paid_on)}</span> },
                { key: 'vendor', header: 'Vendor' },
                { key: 'invoice_number', header: 'Invoice', hideBelow: 'md' },
                { key: 'mode', header: 'Mode', hideBelow: 'md', render: (p) => <span className="text-xs text-slate-600">{p.mode}{p.ref ? ` · ${p.ref}` : ''}</span> },
                { key: 'amount', header: 'Amount', align: 'right', render: (p) => <span className="tabular font-semibold text-slate-900">{fmtINR(p.amount, { decimals: true })}</span> },
              ]}
            />
          </Card>

          <Card title="Vendor performance" icon={Users} padded={false} description="Activity in the selected month">
            <DataTable
              {...flat}
              rowKey="vendor"
              rows={report.vendors}
              emptyTitle="No vendor activity this month"
              columns={[
                { key: 'vendor', header: 'Vendor', render: (v) => <span className="font-medium text-slate-800">{v.vendor}</span> },
                { key: 'quoted', header: 'Quoted / invited', align: 'right', render: (v) => <span className="tabular">{v.quoted} / {v.invited}</span> },
                { key: 'won', header: 'Won', align: 'right', render: (v) => <span className="tabular">{v.won}{v.win_rate != null ? <span className="text-xs text-slate-400"> ({v.win_rate}%)</span> : null}</span> },
                { key: 'on_time_rate', header: 'On time', align: 'right', hideBelow: 'md', render: (v) => <span className="tabular">{pct(v.on_time_rate)}</span> },
                { key: 'mismatches', header: 'Gate mismatches', align: 'right', hideBelow: 'lg', render: (v) => <span className={v.mismatches ? 'text-red-600 font-semibold tabular' : 'tabular'}>{v.mismatches}</span> },
                { key: 'rejection_rate', header: 'Rejected', align: 'right', hideBelow: 'md', render: (v) => <span className="tabular">{pct(v.rejection_rate)}</span> },
                { key: 'paid', header: 'Paid', align: 'right', render: (v) => <span className="tabular font-semibold text-slate-900">{fmtINR(v.paid)}</span> },
              ]}
            />
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card
              title={`Subscriptions renewed or started (${fmtINR(t.spend)})`}
              icon={Repeat}
              padded={false}
              description={t.warranties_registered ? `${t.warranties_registered} warranty record(s) registered this month` : undefined}
            >
              <DataTable
                {...flat}
                rowKey={(r) => `${r.service}-${r.renewed_on || r.started_on}`}
                rows={[...t.renewals.map((r) => ({ ...r, kind: r.auto ? 'Auto-renewed' : 'Renewed', on: r.renewed_on })), ...t.new_subscriptions.map((r) => ({ ...r, kind: 'New', on: r.started_on }))]}
                emptyTitle="No subscription renewed or started"
                columns={[
                  { key: 'service', header: 'Service', render: (r) => <span className="font-medium text-slate-800">{r.service}{r.provider ? <span className="text-xs text-slate-400"> · {r.provider}</span> : null}</span> },
                  { key: 'kind', header: 'What', render: (r) => <Badge tone={r.kind === 'New' ? 'blue' : 'emerald'}>{r.kind}</Badge> },
                  { key: 'on', header: 'Date', hideBelow: 'md', render: (r) => <span className="text-xs text-slate-600">{fmtDate(r.on)}</span> },
                  { key: 'cost', header: 'Cost', align: 'right', render: (r) => <span className="tabular font-semibold text-slate-900">{r.cost == null ? '—' : fmtINR(r.cost)}</span> },
                ]}
              />
            </Card>
            <Card title={`Expiring in ${t.next_month_label}`} icon={ShieldCheck} padded={false}>
              <DataTable
                {...flat}
                rowKey={(r) => `${r.kind}-${r.name}-${r.date}-${r.serial || ''}`}
                rows={[
                  ...t.expiring_subscriptions.map((x) => ({ kind: 'Subscription', name: x.service, sub: x.auto_renew ? 'auto-renews' : x.provider, date: x.expiry_date, dept: x.department })),
                  ...t.expiring_warranties.map((x) => ({ kind: 'Warranty', name: x.product, serial: x.serial_number, sub: [x.serial_number && `SN ${x.serial_number}`, x.quantity > 1 && `× ${x.quantity}`, x.vendor].filter(Boolean).join(' · '), date: x.end_date, dept: x.department })),
                ]}
                emptyTitle="Nothing expires next month"
                columns={[
                  { key: 'name', header: 'Item', render: (x) => <span className="text-slate-800"><span className="font-medium">{x.name}</span>{x.sub ? <span className="block text-xs text-slate-400">{x.sub}</span> : null}</span> },
                  { key: 'kind', header: 'Type', render: (x) => <Badge tone={x.kind === 'Warranty' ? 'violet' : 'blue'}>{x.kind}</Badge> },
                  { key: 'dept', header: 'Department', hideBelow: 'lg' },
                  { key: 'date', header: 'Expires', render: (x) => <span className="text-xs text-slate-600">{fmtDate(x.date)}</span> },
                ]}
              />
            </Card>
          </div>

          {report.cancelled.length > 0 && (
            <Card title={`Work orders cancelled or declined (${report.cancelled.length})`} icon={Ban} padded={false}>
              <DataTable
                {...flat}
                rowKey="wo_number"
                rows={report.cancelled}
                columns={[
                  { key: 'wo_number', header: 'Work order', render: (c) => <span className="font-mono text-[12.5px] font-semibold text-slate-800">{c.wo_number}</span> },
                  { key: 'vendor', header: 'Vendor' },
                  { key: 'by', header: 'By', hideBelow: 'md', render: (c) => <span className="text-xs text-slate-600">{c.by}</span> },
                  { key: 'reason', header: 'Reason', hideBelow: 'md', render: (c) => <span className="text-slate-700 cell-text block">{c.reason}</span> },
                  { key: 'amount', header: 'Value', align: 'right', render: (c) => <span className="tabular">{fmtINR(c.amount)}</span> },
                ]}
              />
            </Card>
          )}

          {report.overdue.length > 0 && (
            <Card title={`Overdue work orders (${pastMonth ? 'at month end' : 'today'})`} icon={AlarmClock} padded={false}>
              <DataTable
                {...flat}
                rowKey="wo_number"
                rows={report.overdue}
                columns={[
                  { key: 'wo_number', header: 'Work order', render: (o) => <span className="font-mono text-[12.5px] font-semibold text-slate-800">{o.wo_number}</span> },
                  { key: 'vendor', header: 'Vendor' },
                  { key: 'due', header: 'Was due', render: (o) => <span className="text-xs text-slate-600">{fmtDate(o.due)}</span> },
                  { key: 'days_late', header: 'Days late', align: 'right', render: (o) => <span className="tabular font-semibold text-red-600">{o.days_late}</span> },
                  { key: 'open', header: 'Still open', hideBelow: 'md' },
                ]}
              />
            </Card>
          )}

          <Card title="Email history" icon={History} padded={false} description={`Who was sent the ${report.label} report${dept ? ` for ${dept}` : canPickDept ? ' (all departments)' : ''}, and whether it arrived`}>
            <DataTable
              {...flat}
              rowKey="send_id"
              rows={sends}
              emptyTitle="Not emailed yet"
              emptyDescription={pastMonth ? 'The report is emailed automatically in the first week of the next month, or use Send now.' : 'This month is not over yet. Use Send now to email the figures so far.'}
              columns={[
                { key: 'sent_at', header: 'When', render: (x) => <span className="text-xs text-slate-600">{fmtDateTime(x.sent_at)}</span> },
                { key: 'email', header: 'To', render: (x) => <span className="text-slate-800">{x.email}</span> },
                ...(canPickDept && !dept ? [{ key: 'department', header: 'Report', hideBelow: 'md', render: (x) => <span className="text-xs text-slate-600">{x.department || 'All departments'}</span> }] : []),
                { key: 'trigger', header: 'How', hideBelow: 'md', render: (x) => <span className="text-xs text-slate-600">{x.trigger === 'manual' ? `Send now${x.sent_by_name ? ` · ${x.sent_by_name}` : ''}` : 'Automatic'}</span> },
                { key: 'ok', header: 'Result', render: (x) => (x.ok ? <Badge tone="emerald">Sent</Badge> : <span title={x.error || ''}><Badge tone="red">Failed</Badge><span className="block text-[11px] text-red-600 mt-0.5 max-w-[260px] truncate">{x.error}</span></span>) },
              ]}
            />
          </Card>
        </>
      )}
    </div>
  );
}
