// Procurement report for a month, a quarter, a financial year or any date range: orders placed,
// deliveries received, spending & payments, time per stage, vendor performance, stock,
// subscriptions & warranties and overdue orders, with highlights. Download as PDF or Excel,
// or email a month's report now. A "Today" panel on top shows what arrives today and the
// spend so far this month, whatever period is picked.
// The monthly PDF is emailed in the first days of each month to each HOD (own department), the
// super admin and the accountant (all departments); the send history shows who got it.
// HODs see only their department; the super admin and the accountant can pick a
// department or view all. The chatbot answers from the same report data.
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  FileBarChart, Download, ShoppingCart, PackageCheck, IndianRupee, Wallet, AlarmClock, Timer, Lightbulb,
  Sheet, Send, History, Route, Repeat, ShieldCheck, Ban, Users, Truck, Package, PackageMinus, CalendarClock,
} from 'lucide-react';
import api from '../../api/axios';
import { useAuth } from '../../context/AuthContext';
import { GroupedBars, HBars } from '../../components/dashboard/HodInsights';
import { PageHeader, StatCard, Card, DataTable, Button, Field, Input, Select, Segmented, StatusBadge, Badge, ErrorState, EmptyState, useToast, useConfirm } from '../../components/ui';
import { DEPARTMENTS } from '../../lib/departments';
import { fmtINR, fmtDate, fmtDateTime, dataOf, errMsg } from '../../lib/utils';
import { thisMonth, lastMonth, parseKey, makeKey, defaultKey, recentFys, fyLabel, QUARTERS, ymd } from '../../lib/periods';

const pct = (v) => (v == null ? '—' : `${v}%`);
const days = (v) => (v == null ? '—' : `${v} d`);
const units = (n) => Number(n || 0).toLocaleString('en-IN');
const KINDS = [
  { value: 'month', label: 'Month' },
  { value: 'quarter', label: 'Quarter' },
  { value: 'fy', label: 'Financial year' },
  { value: 'custom', label: 'Date range' },
];

export default function Reports() {
  const { user } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const urlKey = params.get('period') || params.get('month') || '';
  const periodKey = parseKey(urlKey) ? urlKey : lastMonth();
  const parts = parseKey(periodKey);
  const canPickDept = !(user?.role === 'Admin' && user?.department);
  const dept = canPickDept ? (params.get('department') || '') : user?.department;
  const [report, setReport] = useState(null);
  const [today, setToday] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [downloading, setDownloading] = useState('');
  const [sending, setSending] = useState(false);
  const [sends, setSends] = useState([]);

  const setPeriod = (key) => setParams((p) => { p.delete('month'); if (key) p.set('period', key); else p.delete('period'); return p; }, { replace: true });
  const setDept = (v) => setParams((p) => { if (v) p.set('department', v); else p.delete('department'); return p; }, { replace: true });
  const deptParam = canPickDept ? dept || undefined : undefined;
  const query = { period: periodKey, department: deptParam };
  const isMonth = parts.kind === 'month';

  const loadSends = async () => {
    if (!isMonth) { setSends([]); return; }
    try {
      const res = await api.get('/reports/monthly/sends', { params: { month: periodKey, department: canPickDept ? dept || 'all' : undefined } });
      setSends(dataOf(res, []));
    } catch {
      setSends([]);
    }
  };

  const loadToday = async () => {
    try {
      setToday(dataOf(await api.get('/reports/today', { params: { department: deptParam } }), null));
    } catch {
      setToday(null);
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
  useEffect(() => { load(); }, [periodKey, dept]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadToday(); }, [dept]); // eslint-disable-line react-hooks/exhaustive-deps

  const download = async (kind) => {
    setDownloading(kind);
    try {
      const res = await api.get(`/reports/monthly/${kind}`, { params: query, responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `procurement-report-${periodKey}${dept ? `-${dept.replace(/[^A-Za-z0-9]+/g, '')}` : ''}.${kind}`;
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
    const partial = periodKey === thisMonth();
    const ok = await confirm({
      title: `Email the ${report?.label || periodKey} report now?`,
      message: `The PDF goes to ${who}.${partial ? ' This month is not over yet, so it will show the figures so far.' : ''}`,
      confirmText: 'Send now',
    });
    if (!ok) return;
    setSending(true);
    try {
      const res = await api.post('/reports/monthly/send', { month: periodKey, department: deptParam });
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

  const s = report?.summary;
  const t = report?.tracker;
  const st = report?.stock;
  const P = report?.period || { noun: 'this month', prev: 'last month', unit: 'month' };
  const flat = { className: '!border-0 !shadow-none !rounded-none' };
  const ended = report ? new Date(report.as_of) >= new Date(report.period?.to || report.as_of) : true;
  const cutOff = ended ? `At the end of the ${P.unit}` : 'Right now';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Reports"
        subtitle="What was ordered, what arrived, what was spent, stock used and how vendors performed: for a month, a quarter, a financial year or any dates. The monthly PDF is emailed in the first days of every month."
        icon={FileBarChart}
        actions={(
          <div className="flex flex-wrap gap-2">
            <span title={isMonth ? undefined : 'Email is available for single months'}>
              <Button variant="secondary" icon={Send} loading={sending} onClick={sendNow} disabled={!report || !isMonth}>Send now</Button>
            </span>
            <Button variant="secondary" icon={Sheet} loading={downloading === 'xlsx'} onClick={() => download('xlsx')} disabled={!report}>Excel</Button>
            <Button icon={Download} loading={downloading === 'pdf'} onClick={() => download('pdf')} disabled={!report}>Download PDF</Button>
          </div>
        )}
      />

      {today && <TodayPanel today={today} />}

      <div className="surface p-4 flex flex-wrap gap-3 items-end">
        <Field label="Period">
          <Segmented size="sm" value={parts.kind} onChange={(k) => k !== parts.kind && setPeriod(defaultKey(k))} options={KINDS} />
        </Field>
        <PeriodInputs parts={parts} onChange={setPeriod} />
        {canPickDept ? (
          <Field label="Department" className="w-52">
            <Select value={dept} onChange={(e) => setDept(e.target.value)}>
              <option value="">All departments</option>
              {DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}
            </Select>
          </Field>
        ) : (
          <p className="text-sm text-slate-600 pb-2">Department: <b>{user?.department}</b></p>
        )}
        {report && <p className="text-sm text-slate-500 pb-2 ml-auto">{report.label}{!ended ? ' · so far' : ''}</p>}
      </div>

      {error ? <ErrorState message={error} onRetry={load} /> : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard index={0} loading={loading} label="Orders placed" value={s?.orders_placed ?? 0} icon={ShoppingCart} tone="brand" />
            <StatCard index={1} loading={loading} label="Deliveries received" value={s?.deliveries_received ?? 0} icon={PackageCheck} tone="emerald" hint={s ? `${pct(s.on_time_pct)} on time` : undefined} />
            <StatCard index={2} loading={loading} label="Committed" value={fmtINR(s?.committed)} icon={IndianRupee} tone="violet" hint="Work orders issued" />
            <StatCard index={3} loading={loading} label="Paid to vendors" value={fmtINR(s?.paid)} icon={Wallet} tone="blue" hint={s?.change_pct != null ? `${s.change_pct >= 0 ? '+' : ''}${s.change_pct}% vs ${P.prev}` : undefined} />
            <StatCard index={4} loading={loading} label="Unpaid bills" value={fmtINR(s?.outstanding)} icon={Wallet} tone={s?.outstanding ? 'amber' : 'slate'} hint={cutOff} />
            <StatCard index={5} loading={loading} label="Avg. request to arrival" value={s?.avg_cycle_days == null ? '—' : `${s.avg_cycle_days} d`} icon={Timer} tone="slate" />
            <StatCard index={6} loading={loading} label={ended ? `Overdue at ${P.unit} end` : 'Overdue now'} value={s?.overdue_orders ?? 0} icon={AlarmClock} tone={s?.overdue_orders ? 'red' : 'slate'} hint={s?.cancelled_orders ? `${s.cancelled_orders} cancelled` : undefined} />
            <StatCard index={7} loading={loading} label="Subscriptions renewed" value={fmtINR(s?.subscription_spend)} icon={Repeat} tone="slate" hint={s?.expiring_next_month ? `${s.expiring_next_month} expiring in ${t?.next_month_label}` : undefined} />
          </div>

          {report && (
            <>
              <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
                <Card className="xl:col-span-2" title="Spending trend" icon={IndianRupee} description={`By month${report.period?.kind === 'month' ? ', six months up to the selected month' : ''}`}>
                  <GroupedBars data={report.spending.trend} />
                </Card>
                <Card title="Highlights" icon={Lightbulb}>
                  <ul className="space-y-2.5">
                    {report.insights.map((x) => <li key={x} className="text-sm text-slate-700 leading-snug">• {x.replace(/Rs\. /g, '₹')}</li>)}
                  </ul>
                </Card>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <Card title="Paid by vendor" icon={Wallet}><HBars rows={report.spending.by_vendor} empty={`No payments ${P.noun}.`} /></Card>
                <Card title={report.department ? 'Accepted goods by category' : 'Committed by department'} icon={IndianRupee}>
                  <HBars rows={report.department ? report.spending.by_category : report.spending.committed_by_department} empty={`Nothing ${P.noun}.`} />
                </Card>
                <Card title="Top items by value" icon={PackageCheck}><HBars rows={report.spending.top_products} empty={`No goods accepted ${P.noun}.`} /></Card>
              </div>

              {st && <StockSection stock={st} P={P} flat={flat} />}

              <Card title="Time per stage" icon={Route} padded={false} description={`Steps of the order cycle finished ${P.noun}: how long they took`}>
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
                  emptyTitle={`No requests raised ${P.noun}`}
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
                  emptyTitle={`No deliveries arrived ${P.noun}`}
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
                  emptyTitle={`No payments ${P.noun}`}
                  columns={[
                    { key: 'paid_on', header: 'Date', render: (p) => <span className="text-xs text-slate-600">{fmtDate(p.paid_on)}</span> },
                    { key: 'vendor', header: 'Vendor' },
                    { key: 'invoice_number', header: 'Invoice', hideBelow: 'md' },
                    { key: 'mode', header: 'Mode', hideBelow: 'md', render: (p) => <span className="text-xs text-slate-600">{p.mode}{p.ref ? ` · ${p.ref}` : ''}</span> },
                    { key: 'amount', header: 'Amount', align: 'right', render: (p) => <span className="tabular font-semibold text-slate-900">{fmtINR(p.amount, { decimals: true })}</span> },
                  ]}
                />
              </Card>

              <Card title="Vendor performance" icon={Users} padded={false} description="Activity in the selected period">
                <DataTable
                  {...flat}
                  rowKey="vendor"
                  rows={report.vendors}
                  emptyTitle={`No vendor activity ${P.noun}`}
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
                  description={t.warranties_registered ? `${t.warranties_registered} warranty record(s) registered ${P.noun}` : undefined}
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
                    emptyTitle={`Nothing expires in ${t.next_month_label}`}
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
                <Card title={`Overdue work orders (${ended ? `at the end of the ${P.unit}` : 'today'})`} icon={AlarmClock} padded={false}>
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

              {isMonth && (
                <Card title="Email history" icon={History} padded={false} description={`Who was sent the ${report.label} report${dept ? ` for ${dept}` : canPickDept ? ' (all departments)' : ''}, and whether it arrived`}>
                  <DataTable
                    {...flat}
                    rowKey="send_id"
                    rows={sends}
                    emptyTitle="Not emailed yet"
                    emptyDescription={ended ? 'The report is emailed automatically in the first week of the next month, or use Send now.' : 'This month is not over yet. Use Send now to email the figures so far.'}
                    columns={[
                      { key: 'sent_at', header: 'When', render: (x) => <span className="text-xs text-slate-600">{fmtDateTime(x.sent_at)}</span> },
                      { key: 'email', header: 'To', render: (x) => <span className="text-slate-800">{x.email}</span> },
                      ...(canPickDept && !dept ? [{ key: 'department', header: 'Report', hideBelow: 'md', render: (x) => <span className="text-xs text-slate-600">{x.department || 'All departments'}</span> }] : []),
                      { key: 'trigger', header: 'How', hideBelow: 'md', render: (x) => <span className="text-xs text-slate-600">{x.trigger === 'manual' ? `Send now${x.sent_by_name ? ` · ${x.sent_by_name}` : ''}` : 'Automatic'}</span> },
                      { key: 'ok', header: 'Result', render: (x) => (x.ok ? <Badge tone="emerald">Sent</Badge> : <span title={x.error || ''}><Badge tone="red">Failed</Badge><span className="block text-[11px] text-red-600 mt-0.5 max-w-[260px] truncate">{x.error}</span></span>) },
                    ]}
                  />
                </Card>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

/** The inputs for the chosen kind of period. Calls onChange(key) with a valid key. */
function PeriodInputs({ parts, onChange }) {
  const fys = recentFys();
  const [from, setFrom] = useState(parts.from || '');
  const [to, setTo] = useState(parts.to || '');
  useEffect(() => { setFrom(parts.from || ''); setTo(parts.to || ''); }, [parts.from, parts.to]);
  const today = ymd(new Date());

  if (parts.kind === 'month') {
    return (
      <Field label="Month" className="w-44">
        <Input type="month" max={thisMonth()} value={parts.month} onChange={(e) => e.target.value && onChange(e.target.value)} />
      </Field>
    );
  }
  const fySelect = (
    <Field label="Financial year" className="w-40">
      <Select value={parts.fy} onChange={(e) => onChange(makeKey({ ...parts, fy: Number(e.target.value) }))}>
        {fys.map((y) => <option key={y} value={y}>{fyLabel(y)}</option>)}
      </Select>
    </Field>
  );
  if (parts.kind === 'fy') return fySelect;
  if (parts.kind === 'quarter') {
    return (
      <>
        {fySelect}
        <Field label="Quarter" className="w-40">
          <Select value={parts.q} onChange={(e) => onChange(makeKey({ ...parts, q: Number(e.target.value) }))}>
            {QUARTERS.map((q) => <option key={q.q} value={q.q}>{q.label}</option>)}
          </Select>
        </Field>
      </>
    );
  }
  const apply = (f, t2) => {
    if (!f || !t2 || f > t2) return;
    if ((new Date(t2) - new Date(f)) / 864e5 > 365) return;
    onChange(`${f}_${t2}`);
  };
  const tooLong = from && to && (new Date(to) - new Date(from)) / 864e5 > 365;
  return (
    <>
      <Field label="From" className="w-44">
        <Input type="date" max={to || today} value={from} onChange={(e) => { setFrom(e.target.value); apply(e.target.value, to); }} />
      </Field>
      <Field label="To" className="w-44" error={tooLong ? 'At most 366 days' : undefined}>
        <Input type="date" min={from || undefined} max={today} value={to} onChange={(e) => { setTo(e.target.value); apply(from, e.target.value); }} />
      </Field>
    </>
  );
}

/** What arrives today, what arrived, work orders due today, and the spend so far this month. */
function TodayPanel({ today }) {
  const m = today.month;
  const change = m.paid_last_month ? Math.round(((m.paid - m.paid_last_month) / m.paid_last_month) * 100) : null;
  const rows = [
    ...today.expected.map((x) => ({ ...x, key: `e-${x.shipment_number}`, what: x.status === 'gate_blocked' ? 'blocked' : x.late ? 'late' : 'expected' })),
    ...today.arrived.map((x) => ({ ...x, key: `a-${x.shipment_number}`, what: 'arrived' })),
    ...today.due_today.map((x) => ({ ...x, key: `d-${x.wo_number}`, shipment_number: x.wo_number, items: x.open, what: 'due' })),
  ];
  const badge = {
    expected: <Badge tone="blue">Expected</Badge>, late: <Badge tone="amber">Late</Badge>, blocked: <Badge tone="red">Blocked at gate</Badge>,
    arrived: <Badge tone="emerald">Arrived</Badge>, due: <Badge tone="slate">Due, not dispatched</Badge>,
  };
  return (
    <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
      <Card
        className="xl:col-span-2"
        title="Arriving today"
        icon={Truck}
        padded={false}
        description={`${today.expected.length} expected · ${today.arrived.length} arrived · ${today.due_today.length} due but not dispatched`}
      >
        {rows.length === 0 ? (
          <div className="p-4"><EmptyState compact icon={Truck} title="Nothing arrives today" description="Deliveries the vendor has dispatched for today, and work orders due today, appear here." /></div>
        ) : (
          <DataTable
            className="!border-0 !shadow-none !rounded-none"
            rowKey="key"
            rows={rows}
            columns={[
              { key: 'shipment_number', header: 'Delivery / WO', render: (x) => <span className="font-mono text-[12.5px] font-semibold text-slate-800">{x.shipment_number}</span> },
              { key: 'vendor', header: 'Vendor' },
              { key: 'items', header: 'Items', hideBelow: 'md', render: (x) => <span className="text-slate-700 cell-text block">{x.items || '—'}</span> },
              { key: 'department', header: 'Department', hideBelow: 'lg' },
              { key: 'what', header: 'Status', render: (x) => badge[x.what] },
            ]}
          />
        )}
      </Card>
      <Card title={`Spent in ${m.label} so far`} icon={CalendarClock}>
        <dl className="space-y-3 text-sm">
          <div className="flex justify-between gap-2"><dt className="text-slate-600">Paid to vendors</dt><dd className="tabular font-semibold text-slate-900">{fmtINR(m.paid)}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-slate-600">Last month</dt><dd className="tabular text-slate-700">{fmtINR(m.paid_last_month)}{change != null ? <span className={`ml-1.5 text-xs ${change > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>{change >= 0 ? '+' : ''}{change}%</span> : null}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-slate-600">Committed (work orders)</dt><dd className="tabular font-semibold text-slate-900">{fmtINR(m.committed)}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-slate-600">Unpaid bills now</dt><dd className="tabular text-slate-700">{fmtINR(m.unpaid_now)}</dd></div>
        </dl>
      </Card>
    </div>
  );
}

/** Stock: levels right now, and what was issued / received in the period. */
function StockSection({ stock, P, flat }) {
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard index={0} label="Items in stock list" value={units(stock.items)} icon={Package} tone="slate" hint="Right now" />
        <StatCard index={1} label="Out of stock" value={units(stock.out_count)} icon={Package} tone={stock.out_count ? 'red' : 'slate'} hint="Right now" />
        <StatCard index={2} label="Low stock" value={units(stock.low_count)} icon={Package} tone={stock.low_count ? 'amber' : 'slate'} hint="At or below reorder point" />
        <StatCard index={3} label="Units issued" value={units(stock.issued_units)} icon={PackageMinus} tone="brand" hint={`${units(stock.received_units)} received ${P.noun}`} />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card title="Issued most" icon={PackageMinus}><HBars rows={stock.issued_by_product.map((x) => ({ name: x.name, amount: x.quantity }))} format={units} empty={`No stock issued ${P.noun}.`} /></Card>
        <Card className="lg:col-span-2" title={`Low or out of stock (${stock.low.length})`} icon={Package} padded={false} description="Right now, lowest first">
          <DataTable
            {...flat}
            rowKey={(x) => `${x.product}-${x.department}`}
            rows={stock.low}
            emptyTitle="No item is low or out of stock"
            columns={[
              { key: 'product', header: 'Item', render: (x) => <span className="font-medium text-slate-800">{x.product}</span> },
              { key: 'department', header: 'Department', hideBelow: 'md' },
              { key: 'quantity', header: 'In stock', align: 'right', render: (x) => <span className={`tabular font-semibold ${x.quantity <= 0 ? 'text-red-600' : 'text-amber-700'}`}>{units(x.quantity)} {x.unit}</span> },
              { key: 'reorder_point', header: 'Reorder at', align: 'right', hideBelow: 'md', render: (x) => <span className="tabular text-slate-600">{units(x.reorder_point)}</span> },
            ]}
          />
        </Card>
      </div>
      <Card title={`Stock issued ${P.noun} (${stock.issues.length})`} icon={PackageMinus} padded={false}>
        <DataTable
          {...flat}
          rowKey={(x) => `${x.at}-${x.product}-${x.quantity}`}
          rows={stock.issues}
          emptyTitle={`No stock issued ${P.noun}`}
          columns={[
            { key: 'at', header: 'Date', render: (x) => <span className="text-xs text-slate-600">{fmtDate(x.at)}</span> },
            { key: 'product', header: 'Item', render: (x) => <span className="font-medium text-slate-800">{x.product}</span> },
            { key: 'quantity', header: 'Qty', align: 'right', render: (x) => <span className="tabular">{units(x.quantity)} {x.unit}</span> },
            { key: 'issued_to', header: 'Issued to', render: (x) => <span className="text-slate-700">{x.issued_to || '—'}</span> },
            { key: 'reason', header: 'Reason', hideBelow: 'lg', render: (x) => <span className="text-xs text-slate-500 cell-text block">{x.reason || '—'}</span> },
            { key: 'department', header: 'Department', hideBelow: 'lg' },
            { key: 'by', header: 'By', hideBelow: 'md', render: (x) => <span className="text-xs text-slate-600">{x.by || '—'}</span> },
          ]}
        />
      </Card>
    </>
  );
}
