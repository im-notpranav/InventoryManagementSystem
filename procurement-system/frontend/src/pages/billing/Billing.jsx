// Billing, one bill per reviewed delivery.
//   Accountant: To approve → check the order trail → approve → To pay → record payment(s) → Paid
//   HOD: read-only view of their department's bills.
// Approving always opens the order trail first: every stage from the request to the gate
// and goods review, so the accountant can confirm the order went through all of them.
// A bill can be paid in parts; it moves to Paid once the balance is cleared.
// Send back: a wrong invoice goes back with a reason (Sent back tab). The vendor uploads a
// corrected invoice or the HOD resends it with a note, and it returns to To approve.
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Receipt, BadgeCheck, Wallet, CheckCircle2, IndianRupee, Inbox, ListChecks, AlertCircle, CircleDashed, XCircle, Undo2 } from 'lucide-react';
import api from '../../api/axios';
import { useAuth } from '../../context/AuthContext';
import { DocLink, GateHistory, SectionTitle, ErrorNote, DeptBadge } from '../../components/order/OrderParts';
import ReasonModal from '../../components/order/ReasonModal';
import { PageHeader, StatCard, DataTable, Button, Modal, Field, Input, Select, Textarea, SearchInput, KV, Tabs, Progress, useToast, ErrorState } from '../../components/ui';
import { fmtINR, fmtDate, fmtDateTime, dataOf, errMsg, cn } from '../../lib/utils';

const MODES = ['NEFT', 'RTGS', 'IMPS', 'UPI', 'Cheque', 'Cash', 'Other'];
const TABS = [
  { key: 'reviewed', label: 'To approve' },
  { key: 'bill_returned', label: 'Sent back' },
  { key: 'bill_approved', label: 'To pay' },
  { key: 'paid', label: 'Paid' },
];
// A bill can be sent back while it is waiting for approval, or approved but not paid at all.
const canSendBack = (b) => b.status === 'reviewed' || (b.status === 'bill_approved' && !(b.payments || []).length);

export default function Billing() {
  const { isAccountant } = useAuth();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [bills, setBills] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState('');
  const [paying, setPaying] = useState(null);
  const [trailFor, setTrailFor] = useState(null);
  const [returning, setReturning] = useState(null);

  const sendBack = async (reason) => {
    const res = await api.post(`/billing/${returning.shipment_id}/return`, { reason });
    toast.success(res.data?.message || 'Bill sent back');
    setTrailFor(null);
    load();
  };
  const tab = TABS.some((t) => t.key === params.get('status')) ? params.get('status') : 'reviewed';
  const setTab = (k) => setParams((p) => { p.set('status', k); return p; }, { replace: true });

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setBills(dataOf(await api.get('/billing')));
    } catch (e) {
      setError(errMsg(e, 'Failed to load bills'));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []);

  const byStatus = useMemo(() => {
    const g = { reviewed: [], bill_returned: [], bill_approved: [], paid: [] };
    bills.forEach((b) => g[b.status]?.push(b));
    return g;
  }, [bills]);
  const sum = (list, key = 'billable_amount') => list.reduce((s, b) => s + Number(b[key] || 0), 0);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (byStatus[tab] || []).filter((b) => !q || [b.shipment_number, b.invoice_number, b.wo?.wo_number, b.wo?.vendor?.vendor_name, b.wo?.request?.pr_number, b.payment_ref]
      .some((v) => String(v || '').toLowerCase().includes(q)));
  }, [byStatus, tab, search]);

  const columns = [
    { key: 'shipment_number', header: 'Delivery', render: (b) => (
      <div><p className="font-mono text-[12.5px] font-semibold text-brand-700">{b.shipment_number}</p><p className="text-[11px] text-slate-400">Invoice {b.invoice_number}</p>{b.self_approved && <span title="The requester approved their own request. Check the trail." className="mt-0.5 inline-block rounded-full border border-amber-200 bg-amber-50 px-1.5 text-[10px] font-semibold text-amber-800">Self-approved</span>}</div>
    ) },
    { key: 'vendor', header: 'Vendor', sortValue: (b) => b.wo?.vendor?.vendor_name, render: (b) => <span className="text-slate-700">{b.wo?.vendor?.vendor_name}</span> },
    { key: 'dept', header: 'Department', hideBelow: 'lg', render: (b) => <DeptBadge department={b.wo?.request?.department || b.wo?.request?.user?.department} /> },
    { key: 'invoice_amount', header: 'Invoiced', align: 'right', hideBelow: 'md', sortValue: (b) => Number(b.invoice_amount), render: (b) => <span className="tabular text-slate-500">{fmtINR(b.invoice_amount)}</span> },
    { key: 'billable_amount', header: 'Payable', align: 'right', sortValue: (b) => Number(b.billable_amount), render: (b) => <span className="tabular font-semibold text-slate-900">{fmtINR(b.billable_amount)}</span> },
    tab === 'bill_approved'
      ? { key: 'balance', header: 'Balance', align: 'right', sortValue: (b) => Number(b.balance), render: (b) => (
        <div className="text-right">
          <span className="tabular font-semibold text-slate-900">{fmtINR(b.balance)}</span>
          {b.paid_total > 0 && <p className="text-[11px] text-emerald-700">{fmtINR(b.paid_total)} paid</p>}
        </div>
      ) }
      : tab === 'paid'
        ? { key: 'payment', header: 'Paid', hideBelow: 'md', sortValue: (b) => new Date(b.payment_date || 0).getTime(), render: (b) => <span className="text-xs text-slate-600">{fmtDate(b.payment_date)}{(b.payments || []).length > 1 ? ` · ${b.payments.length} payments` : ` · ${b.payment_mode || ''}`}</span> }
        : tab === 'bill_returned'
          ? { key: 'bill_returned_at', header: 'Sent back', sortValue: (b) => new Date(b.bill_returned_at || 0).getTime(), render: (b) => (
            <div className="max-w-[280px]"><p className="text-xs text-slate-600">{fmtDate(b.bill_returned_at)}</p><p className="text-xs text-red-700 cell-text">{b.bill_return_reason}</p></div>
          ) }
          : { key: 'reviewed_at', header: 'Reviewed', hideBelow: 'md', sortValue: (b) => new Date(b.reviewed_at || 0).getTime(), render: (b) => (
            <div><span className="text-xs text-slate-600">{fmtDate(b.reviewed_at)}</span>{b.bill_return_reason && <p className="text-[11px] text-amber-700">Corrected after send-back</p>}</div>
          ) },
    {
      key: 'act', header: '', align: 'right', render: (b) => (
        <div className="flex justify-end gap-1.5">
          {isAccountant && tab === 'reviewed' && <Button size="xs" variant="success" icon={BadgeCheck} onClick={(e) => { e.stopPropagation(); setTrailFor(b); }}>Verify &amp; approve</Button>}
          {isAccountant && canSendBack(b) && <Button size="xs" variant="danger-soft" icon={Undo2} onClick={(e) => { e.stopPropagation(); setReturning(b); }}>Send back</Button>}
          {isAccountant && tab === 'bill_approved' && <Button size="xs" icon={Wallet} onClick={(e) => { e.stopPropagation(); setPaying(b); }}>Record payment</Button>}
          {!(isAccountant && tab === 'reviewed') && <Button size="xs" variant="ghost" icon={ListChecks} onClick={(e) => { e.stopPropagation(); setTrailFor(b); }}>Trail</Button>}
        </div>
      ),
    },
  ];

  const expand = (b) => {
    const differs = Number(b.invoice_amount) !== Number(b.billable_amount);
    return (
      <div className="space-y-4 p-1">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <KV label="Work order" value={b.wo?.wo_number} mono />
          <KV label="Request" value={b.wo?.request?.pr_number} mono />
          <KV label="Reviewed by" value={b.reviewer?.name} />
          <KV label="Quoted total (whole order)" value={fmtINR(b.wo?.submission?.total_price)} />
        </div>
        <div>
          <SectionTitle>Accepted items</SectionTitle>
          <ul className="rounded-xl border border-slate-200 divide-y divide-slate-100 bg-surface">
            {(b.items || []).map((i) => (
              <li key={i.shipment_item_id} className="flex justify-between gap-3 px-3.5 py-2 text-sm">
                <span className="text-slate-800">{i.request_item?.product?.name}</span>
                <span className="tabular text-slate-700">
                  {i.qty_accepted ?? 0} of {i.qty_shipped} × {fmtINR(i.unit_price, { decimals: true })}
                  <span className="ml-2 font-semibold text-slate-900">{fmtINR((i.qty_accepted || 0) * Number(i.unit_price), { decimals: true })}</span>
                </span>
              </li>
            ))}
          </ul>
          {differs && (
            <p className="text-xs text-amber-700 mt-1.5">
              Invoice says {fmtINR(b.invoice_amount)}. Pay {fmtINR(b.billable_amount)}: only accepted items at the quoted price.
            </p>
          )}
          {b.review_remarks && <p className="text-xs text-slate-500 mt-1.5">Review note: {b.review_remarks}</p>}
        </div>
        <div>
          <SectionTitle>Gate</SectionTitle>
          <GateHistory checks={b.gate_checks} />
        </div>
        {(b.payments || []).length > 0 && (
          <div>
            <SectionTitle aside={<span className="text-xs text-slate-500">{fmtINR(b.paid_total)} of {fmtINR(b.billable_amount)}</span>}>Payments</SectionTitle>
            <PaymentList payments={b.payments} />
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <DocLink url={b.invoice_url} label="Invoice" />
          <DocLink url={b.wo?.submission?.quotation_file_url} label="Quotation" />
          <DocLink url={b.wo?.request?.letter_url} label="Principal's letter" />
        </div>
      </div>
    );
  };

  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Billing"
        subtitle={isAccountant
          ? 'Check the order trail, approve bills for accepted goods, then record the payment (in full or in parts).'
          : 'Bills for your department. The accountant approves and pays them.'}
        icon={Receipt}
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard index={0} loading={loading} label="To approve" value={byStatus.reviewed.length} hint={fmtINR(sum(byStatus.reviewed))} icon={BadgeCheck} tone="amber" active={tab === 'reviewed'} onClick={() => setTab('reviewed')} />
        <StatCard index={1} loading={loading} label="To pay" value={byStatus.bill_approved.length} hint={`${fmtINR(sum(byStatus.bill_approved, 'balance'))} balance`} icon={IndianRupee} tone="violet" active={tab === 'bill_approved'} onClick={() => setTab('bill_approved')} />
        <StatCard index={2} loading={loading} label="Paid" value={byStatus.paid.length} hint={fmtINR(sum(byStatus.paid))} icon={CheckCircle2} tone="emerald" active={tab === 'paid'} onClick={() => setTab('paid')} />
      </div>

      <div className="flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between">
        <Tabs value={tab} onChange={setTab} tabs={TABS.map((t) => ({ ...t, label: `${t.label} (${byStatus[t.key].length})` }))} />
        <SearchInput value={search} onChange={setSearch} placeholder="Search delivery, invoice, vendor…" className="sm:w-72" />
      </div>

      <DataTable
        key={tab}
        columns={columns}
        rows={rows}
        rowKey="shipment_id"
        loading={loading}
        expandable={expand}
        emptyIcon={Inbox}
        emptyTitle={{ reviewed: 'No bills waiting for approval', bill_returned: 'No bill is sent back', bill_approved: 'Nothing to pay', paid: 'No payments yet' }[tab]}
        emptyDescription={tab === 'reviewed' ? 'Bills appear here after the goods are reviewed.' : tab === 'bill_returned' ? 'Bills you send back wait here until the vendor uploads a corrected invoice or the HOD resends them.' : undefined}
        footer={<span>{rows.length} bill{rows.length === 1 ? '' : 's'} · {fmtINR(sum(rows))} · click a row for documents</span>}
      />

      <TrailModal
        bill={trailFor}
        canApprove={isAccountant && trailFor?.status === 'reviewed'}
        onClose={() => setTrailFor(null)}
        onApproved={() => { setTrailFor(null); load(); }}
        onSendBack={isAccountant && trailFor && canSendBack(trailFor) ? () => setReturning(trailFor) : undefined}
      />
      <PayModal bill={paying} onClose={() => setPaying(null)} onDone={() => { setPaying(null); load(); }} />
      <ReasonModal
        open={!!returning}
        onClose={() => setReturning(null)}
        icon={Undo2}
        title={`Send back ${returning?.shipment_number || 'bill'}?`}
        description={`The vendor (${returning?.wo?.vendor?.vendor_name || ''}) and the HOD are emailed the reason. It comes back to "To approve" once fixed.`}
        label="What is wrong"
        placeholder="e.g. GST number missing on the invoice"
        confirmText="Send back"
        onSubmit={sendBack}
      />
    </div>
  );
}

function PaymentList({ payments }) {
  return (
    <ul className="rounded-xl border border-slate-200 divide-y divide-slate-100 bg-surface">
      {payments.map((p) => (
        <li key={p.payment_id} className="flex flex-wrap justify-between gap-2 px-3.5 py-2 text-sm">
          <span className="text-slate-700">{fmtDate(p.paid_on)} · {p.mode}{p.ref ? <span className="font-mono text-xs text-slate-500"> · {p.ref}</span> : null}</span>
          <span className="tabular font-semibold text-slate-900">{fmtINR(p.amount, { decimals: true })}<span className="ml-2 text-xs font-normal text-slate-400">{p.payer?.name}</span></span>
        </li>
      ))}
    </ul>
  );
}

const STAGE_ICON = {
  true: { icon: CheckCircle2, cls: 'text-emerald-600 bg-emerald-50 border-emerald-200' },
  warn: { icon: AlertCircle, cls: 'text-amber-600 bg-amber-50 border-amber-200' },
  false: { icon: XCircle, cls: 'text-red-600 bg-red-50 border-red-200' },
  null: { icon: CircleDashed, cls: 'text-slate-400 bg-slate-50 border-slate-200' },
};

// Every stage of the order behind a bill. The accountant approves from here.
function TrailModal({ bill, canApprove, onClose, onApproved, onSendBack }) {
  const toast = useToast();
  const [trail, setTrail] = useState(null);
  const [error, setError] = useState('');
  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!bill) return;
    setTrail(null);
    setError('');
    setRemarks('');
    api.get(`/billing/${bill.shipment_id}/trail`).then((r) => setTrail(dataOf(r, null))).catch((e) => setError(errMsg(e, 'Could not load the order trail')));
  }, [bill?.shipment_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const approve = async () => {
    setSaving(true);
    setError('');
    try {
      await api.post(`/billing/${bill.shipment_id}/approve`, { remarks });
      toast.success(`${fmtINR(bill.billable_amount)} to ${bill.wo?.vendor?.vendor_name}`, { title: 'Bill approved' });
      onApproved();
    } catch (e) {
      setError(errMsg(e, 'Could not approve the bill'));
    } finally {
      setSaving(false);
    }
  };

  const done = trail ? trail.stages.filter((s) => s.ok === true || s.ok === 'warn').length : 0;
  const warnings = trail ? trail.stages.filter((s) => s.ok === 'warn').length : 0;

  return (
    <Modal
      open={!!bill}
      onClose={onClose}
      size="lg"
      icon={ListChecks}
      title="Order trail"
      description={bill ? `${bill.shipment_number} · ${bill.wo?.vendor?.vendor_name} · payable ${fmtINR(bill.billable_amount)}` : ''}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          {onSendBack && <Button variant="danger-soft" icon={Undo2} onClick={onSendBack}>Send back</Button>}
          {canApprove && (
            <Button variant="success" icon={BadgeCheck} loading={saving} disabled={!trail || !trail.all_clear} onClick={approve}>
              All stages verified: approve
            </Button>
          )}
        </>
      }
    >
      <ErrorNote>{error}</ErrorNote>
      {!trail && !error && <div className="skeleton h-80 w-full rounded-xl" />}
      {trail && (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <Progress value={Math.round((done / trail.stages.length) * 100)} tone={trail.all_clear ? 'emerald' : 'brand'} />
            <span className="text-xs text-slate-500 whitespace-nowrap">{done} of {trail.stages.length} stages</span>
          </div>
          {!trail.all_clear && (
            <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">A required stage is missing. Do not approve this bill until it is fixed.</p>
          )}
          {trail.all_clear && warnings > 0 && (
            <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">{warnings} stage{warnings > 1 ? 's need' : ' needs'} a look (amber). Check them before approving.</p>
          )}
          <ol className="relative space-y-3">
            {trail.stages.map((s, i) => {
              const meta = STAGE_ICON[String(s.ok)] || STAGE_ICON.null;
              const Icon = meta.icon;
              return (
                <li key={s.key} className="flex gap-3">
                  <div className="flex flex-col items-center">
                    <span className={cn('w-8 h-8 rounded-full border grid place-items-center shrink-0', meta.cls)}><Icon className="w-4 h-4" /></span>
                    {i < trail.stages.length - 1 && <span className="w-px flex-1 bg-slate-200 mt-1" />}
                  </div>
                  <div className="min-w-0 pb-1">
                    <p className="text-sm font-semibold text-slate-800">{s.label}</p>
                    <p className="text-xs text-slate-600 break-words">{s.detail}</p>
                    <p className="text-[11px] text-slate-400">{s.at ? fmtDateTime(s.at) : ''}{s.by ? ` · ${s.by}` : ''}</p>
                    {s.doc && <div className="mt-1"><DocLink url={s.doc} label="Open document" /></div>}
                  </div>
                </li>
              );
            })}
          </ol>
          {canApprove && trail.all_clear && (
            <Field label="Remarks" hint="Optional">
              <Textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
            </Field>
          )}
        </div>
      )}
    </Modal>
  );
}

function PayModal({ bill, onClose, onDone }) {
  const toast = useToast();
  const today = new Date().toISOString().slice(0, 10);
  const blank = () => ({ amount: bill ? String(bill.balance ?? bill.billable_amount) : '', payment_date: today, payment_mode: 'NEFT', payment_ref: '' });
  const [form, setForm] = useState(blank);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (bill) { setForm(blank()); setError(''); }
  }, [bill?.shipment_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const needsRef = form.payment_mode !== 'Cash';
  const balance = Number(bill?.balance ?? bill?.billable_amount ?? 0);
  const amount = parseFloat(form.amount);
  const partial = Number.isFinite(amount) && amount > 0 && amount < balance - 0.005;

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!(amount > 0)) return setError('Enter the amount paid.');
    if (amount > balance + 0.005) return setError(`The balance is only ${fmtINR(balance, { decimals: true })}.`);
    if (needsRef && !form.payment_ref.trim()) return setError('Enter the transaction or cheque reference.');
    setSaving(true);
    try {
      const res = await api.post(`/billing/${bill.shipment_id}/pay`, { ...form, amount, payment_ref: form.payment_ref.trim() });
      toast.success(res.data?.message || 'Payment recorded', { title: bill.wo?.vendor?.vendor_name });
      onDone();
    } catch (err) {
      setError(errMsg(err, 'Could not record the payment'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={!!bill}
      onClose={onClose}
      size="md"
      icon={Wallet}
      title="Record payment"
      description={bill ? `${bill.shipment_number} · ${bill.wo?.vendor?.vendor_name}` : ''}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="pay-form" loading={saving} icon={CheckCircle2}>{partial ? 'Record part payment' : 'Mark paid'}</Button>
        </>
      }
    >
      <form id="pay-form" onSubmit={submit} className="space-y-4">
        <ErrorNote>{error}</ErrorNote>
        {bill && (
          <div className="grid grid-cols-3 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <KV label="Payable" value={fmtINR(bill.billable_amount)} />
            <KV label="Paid so far" value={fmtINR(bill.paid_total || 0)} />
            <KV label="Balance" value={fmtINR(balance)} />
          </div>
        )}
        {(bill?.payments || []).length > 0 && <PaymentList payments={bill.payments} />}
        <Field label="Amount" required hint={partial ? `Part payment. ${fmtINR(balance - amount, { decimals: true })} will stay due.` : 'Full balance by default. Lower it for a part payment.'}>
          <Input type="number" min="0.01" step="0.01" max={balance} inputMode="decimal" value={form.amount} onChange={set('amount')} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Paid on" required><Input type="date" max={today} value={form.payment_date} onChange={set('payment_date')} /></Field>
          <Field label="Mode" required>
            <Select value={form.payment_mode} onChange={set('payment_mode')}>
              {MODES.map((m) => <option key={m} value={m}>{m}</option>)}
            </Select>
          </Field>
        </div>
        <Field label={form.payment_mode === 'Cheque' ? 'Cheque number' : 'Transaction reference'} required={needsRef} hint={needsRef ? undefined : 'Optional for cash'}>
          <Input value={form.payment_ref} onChange={set('payment_ref')} mono placeholder={form.payment_mode === 'UPI' ? 'UTR / UPI ref' : 'UTR / reference'} />
        </Field>
      </form>
    </Modal>
  );
}
