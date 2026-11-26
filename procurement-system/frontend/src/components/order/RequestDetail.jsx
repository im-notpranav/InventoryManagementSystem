// Full order trail for one purchase request + the next action:
//   HOD: approve / reject, send RFQ, pick a quote, cancel the work order, resend a returned bill.
//   Requester: edit a pending request, fix and resubmit a rejected one, withdraw before a work order.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, XCircle, Send, Trophy, Clock, RotateCcw, ClipboardCheck, Printer, Mail, Pencil, Undo2, Ban } from 'lucide-react';
import api from '../../api/axios';
import { useAuth } from '../../context/AuthContext';
import { Modal, Button, Field, Textarea, Input, SearchInput, Checkbox, Segmented, StatusBadge, Badge, KV, PageSkeleton, useToast } from '../ui';
import WorkflowTracker from '../WorkflowTracker';
import { orderStep } from '../../lib/status';
import { dataOf, errMsg, fmtDate, fmtDateTime, fmtINR, cn } from '../../lib/utils';
import { DocLink, ItemsList, SectionTitle, ShipmentCard, ErrorNote } from './OrderParts';
import ReasonModal from './ReasonModal';

const PAST_GATE = ['received', 'reviewed', 'bill_approved', 'bill_returned', 'paid'];

const defaultClose = () => {
  const d = new Date(Date.now() + 3 * 864e5);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T17:00`;
};

export default function RequestDetail({ requestId, open, onClose, onChanged, onEdit }) {
  const { user } = useAuth();
  const toast = useToast();
  const isHod = user?.role === 'Admin';
  const [pr, setPr] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [dialog, setDialog] = useState(null); // { kind: 'withdraw' | 'cancel-pr' | 'cancel-wo' | 'resend-bill', shipment? }
  const [cancelNext, setCancelNext] = useState('requote');

  // Runs a dialog action; errors are shown inside the dialog (ReasonModal), success reloads.
  const post = async (fn) => {
    const res = await fn();
    toast.success(res?.data?.message || 'Done');
    await load();
    onChanged?.();
  };

  const load = async () => {
    if (!requestId) return;
    setError('');
    try {
      setPr(dataOf(await api.get(`/purchase-requests/${requestId}`), null));
    } catch (e) {
      setError(errMsg(e, 'Failed to load request'));
    }
  };
  useEffect(() => {
    if (open) { setPr(null); load(); }
  }, [open, requestId]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (key, fn, success) => {
    setBusy(key);
    setError('');
    try {
      const res = await fn();
      toast.success(res?.data?.message || success);
      await load();
      onChanged?.();
      return true;
    } catch (e) {
      setError(errMsg(e));
      return false;
    } finally {
      setBusy('');
    }
  };

  const names = useMemo(() => new Map((pr?.items || []).map((i) => [i.item_id, i.product?.name])), [pr]);
  // Newest first; the current work order is the newest one that is not cancelled.
  const wo = pr?.work_orders?.find((w) => w.status !== 'cancelled') || (pr?.status === 'cancelled' ? pr?.work_orders?.[0] : null);
  const cancelledWos = (pr?.work_orders || []).filter((w) => w.status === 'cancelled' && w !== wo);
  const mine = pr && pr.requested_by === user?.user_id;
  const canEdit = mine && ['pending', 'rejected'].includes(pr?.status);
  const canWithdraw = mine && ['pending', 'approved', 'rfq_sent'].includes(pr?.status);
  // C2: the HOD can close a request stuck before a work order (faculty away or left).
  const canHodCancel = isHod && !mine && ['approved', 'rfq_sent'].includes(pr?.status);
  const canCancelWo = isHod && wo && ['issued', 'in_delivery'].includes(wo.status) && !(wo.shipments || []).some((s) => PAST_GATE.includes(s.status));

  return (
    <Modal open={open} onClose={onClose} size="full" title={pr?.pr_number || 'Purchase request'} description={pr ? `${pr.user?.name || ''}${(pr.department || pr.user?.department) ? ` · ${pr.department || pr.user.department}` : ''} · requested ${fmtDate(pr.requested_at)}` : undefined}>
      {!pr && !error && <PageSkeleton stats={0} />}
      {pr && (
        <div className="space-y-6">
          <WorkflowTracker currentStep={orderStep(pr)} rejected={['rejected', 'withdrawn', 'cancelled'].includes(pr.status)} compact />
          <ErrorNote>{error}</ErrorNote>

          <div className="grid lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-6">
              <section>
                <SectionTitle aside={<StatusBadge status={pr.status} />}>Items</SectionTitle>
                <ItemsList items={pr.items} />
              </section>

              {(canEdit || canWithdraw) && (
                <section className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 flex flex-wrap items-center gap-3">
                  <p className="text-sm text-slate-600 flex-1 min-w-[220px]">
                    {pr.status === 'rejected'
                      ? <>Your HOD rejected this request{pr.admin_remarks ? <>: <b className="text-slate-800">{pr.admin_remarks}</b></> : ''}. Fix it and send it again.</>
                      : pr.status === 'pending'
                        ? 'You can still change or withdraw this request until your HOD decides.'
                        : 'No vendor has been chosen yet, so you can still withdraw this request.'}
                  </p>
                  {canEdit && onEdit && (
                    <Button size="sm" variant={pr.status === 'rejected' ? 'primary' : 'secondary'} icon={Pencil} onClick={() => onEdit(pr)}>
                      {pr.status === 'rejected' ? 'Fix and resubmit' : 'Edit request'}
                    </Button>
                  )}
                  {canWithdraw && <Button size="sm" variant="danger-soft" icon={Undo2} onClick={() => setDialog({ kind: 'withdraw' })}>Withdraw</Button>}
                </section>
              )}

              {isHod && pr.status === 'pending' && <DecisionPanel pr={pr} busy={busy} act={act} own={mine} />}
              {isHod && ['approved', 'rfq_sent'].includes(pr.status) && <RfqPanel pr={pr} busy={busy} act={act} />}
              {pr.quote_submissions?.length > 0 && <QuotesPanel pr={pr} isHod={isHod} busy={busy} act={act} />}
              {canHodCancel && (
                <section className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 flex flex-wrap items-center gap-3">
                  <p className="text-sm text-slate-600 flex-1 min-w-[220px]">
                    Requester away, or the items are no longer needed? Close this request. {pr.status === 'rfq_sent' ? 'Invited vendors are told the RFQ is cancelled.' : ''}
                  </p>
                  <Button size="sm" variant="danger-soft" icon={Ban} onClick={() => setDialog({ kind: 'cancel-pr' })}>Cancel request</Button>
                </section>
              )}

              {cancelledWos.length > 0 && (
                <ul className="space-y-1.5">
                  {cancelledWos.map((w) => (
                    <li key={w.wo_id} className="text-xs rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-600">
                      <Ban className="inline w-3.5 h-3.5 mr-1 -mt-0.5 text-slate-400" />
                      <span className="font-mono font-semibold">{w.wo_number}</span> to {w.vendor?.vendor_name}{' '}
                      {w.cancelled_by === 'vendor' ? 'was declined by the vendor' : 'was cancelled'}
                      {w.cancelled_at ? ` on ${fmtDate(w.cancelled_at)}` : ''}{w.cancel_reason ? `: ${w.cancel_reason}` : ''}
                    </li>
                  ))}
                </ul>
              )}

              {wo && (
                <section className="space-y-3">
                  <SectionTitle aside={(
                    <span className="inline-flex items-center gap-3">
                      {canCancelWo && (
                        <button type="button" onClick={() => { setCancelNext('requote'); setDialog({ kind: 'cancel-wo' }); }} className="inline-flex items-center gap-1 text-xs text-red-600 hover:underline">
                          <Ban className="w-3.5 h-3.5" /> Cancel work order
                        </button>
                      )}
                      <Link to={`/work-orders/${wo.wo_id}/print`} target="_blank" className="inline-flex items-center gap-1 text-xs text-brand-600 hover:underline"><Printer className="w-3.5 h-3.5" /> Print work order</Link>
                    </span>
                  )}>
                    Work order
                  </SectionTitle>
                  {wo.status === 'cancelled' && (
                    <p className="text-sm rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-slate-700">
                      This work order was {wo.cancelled_by === 'vendor' ? 'declined by the vendor' : 'cancelled'}{wo.cancelled_at ? ` on ${fmtDate(wo.cancelled_at)}` : ''}{wo.cancel_reason ? `: ${wo.cancel_reason}` : ''}. The request is closed.
                    </p>
                  )}
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 rounded-xl border border-slate-200 bg-surface p-3.5">
                    <KV label="Number" value={wo.wo_number} mono />
                    <KV label="Vendor" value={wo.vendor?.vendor_name} />
                    {wo.agreed_price != null && <KV label="Amount" value={fmtINR(wo.agreed_price)} />}
                    <KV label="Deliver by" value={fmtDate(wo.delivery_deadline)} />
                  </div>
                  {wo.terms && <p className="text-xs text-slate-500">Terms: {wo.terms}</p>}
                  {wo.shipments?.length === 0 && <p className="text-sm text-slate-500">Waiting for the vendor's invoice and dispatch.</p>}
                  {wo.shipments?.map((s) => (
                    <ShipmentCard
                      key={s.shipment_id}
                      shipment={s}
                      names={names}
                      actions={
                        <>
                          {isHod && s.status === 'gate_blocked' && (
                            <Button size="xs" variant="warning" icon={RotateCcw} loading={busy === `retry-${s.shipment_id}`}
                              onClick={() => act(`retry-${s.shipment_id}`, () => api.post(`/shipments/${s.shipment_id}/allow-retry`), 'Retry allowed')}>
                              Allow retry
                            </Button>
                          )}
                          {s.status === 'received' && (
                            <Link to={`/goods-review?id=${s.shipment_id}`} className="inline-flex items-center gap-1 rounded-lg bg-teal-600 text-white px-2.5 h-7 text-xs font-medium hover:bg-teal-700">
                              <ClipboardCheck className="w-3.5 h-3.5" /> Review goods
                            </Link>
                          )}
                          {s.status === 'bill_returned' && (
                            <span className="text-xs text-red-700">Sent back by accounts{s.bill_return_reason ? `: ${s.bill_return_reason}` : ''}</span>
                          )}
                          {isHod && s.status === 'bill_returned' && (
                            <Button size="xs" variant="secondary" icon={Send} onClick={() => setDialog({ kind: 'resend-bill', shipment: s })}>
                              Resend to accountant
                            </Button>
                          )}
                        </>
                      }
                    />
                  ))}
                </section>
              )}
            </div>

            <aside className="space-y-5">
              <section className="rounded-xl border border-slate-200 bg-surface p-3.5 space-y-3">
                <KV label="Required by" value={pr.required_date ? fmtDate(pr.required_date) : '—'} />
                <div>
                  <p className="text-[11px] uppercase tracking-[0.1em] text-slate-400 font-semibold mb-1">Principal's letter</p>
                  {pr.letter_url ? <DocLink url={pr.letter_url} label="View letter" /> : <Badge tone="slate">Legacy request — no letter</Badge>}
                </div>
                {pr.rfq_closes_at && <KV label="Quotes close" value={fmtDateTime(pr.rfq_closes_at)} />}
              </section>
              {pr.approval_logs?.length > 0 && (
                <section>
                  <SectionTitle aside={pr.self_approved ? <Badge tone="amber">Self-approved</Badge> : null}>Decision</SectionTitle>
                  {pr.self_approved && (
                    <p className="mb-2 text-xs text-amber-800">The person who raised this request also approved it. It is flagged in the billing trail and the monthly report.</p>
                  )}
                  <ul className="space-y-2">
                    {pr.approval_logs.map((l) => (
                      <li key={l.log_id} className="text-xs text-slate-600">
                        <StatusBadge status={l.action} /> <span className="ml-1">{l.approver?.name} · {fmtDateTime(l.acted_at)}</span>
                        {l.comments && <p className="mt-1 text-slate-500">{l.comments}</p>}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {pr.vendor_rfqs?.length > 0 && (
                <section>
                  <SectionTitle>Vendors asked ({pr.vendor_rfqs.length})</SectionTitle>
                  <ul className="space-y-1.5">
                    {pr.vendor_rfqs.map((r) => (
                      <li key={r.rfq_id} className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate text-slate-700">{r.vendor?.vendor_name} <span className="text-slate-400">{r.vendor?.email}</span></span>
                        <StatusBadge status={r.status === 'submitted' ? 'submitted' : r.vendor?.status === 'invited' ? 'invited' : 'pending'} dot={false} />
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </aside>
          </div>
        </div>
      )}
      {!pr && error && <ErrorNote>{error}</ErrorNote>}

      <ReasonModal
        open={dialog?.kind === 'withdraw'}
        onClose={() => setDialog(null)}
        icon={Undo2}
        title={`Withdraw ${pr?.pr_number || 'request'}?`}
        description={pr?.status === 'rfq_sent' ? 'The vendors you were waiting on are told the RFQ is cancelled. This cannot be undone.' : 'Your HOD is told. This cannot be undone; raise a new request if you need it later.'}
        label="Reason"
        required={false}
        placeholder="Optional, e.g. no longer needed"
        confirmText="Withdraw request"
        onSubmit={(reason) => post(() => api.post(`/purchase-requests/${pr.request_id}/withdraw`, { reason }))}
      />
      <ReasonModal
        open={dialog?.kind === 'cancel-pr'}
        onClose={() => setDialog(null)}
        icon={Ban}
        title={`Cancel ${pr?.pr_number || 'request'}?`}
        description={`${pr?.user?.name || 'The requester'} is told why.${pr?.status === 'rfq_sent' ? ' Open quotes are rejected and the vendors are told the RFQ is cancelled.' : ''} This cannot be undone.`}
        label="Reason"
        placeholder="e.g. Faculty member has left; items no longer needed"
        confirmText="Cancel request"
        onSubmit={(reason) => post(() => api.post(`/purchase-requests/${pr.request_id}/cancel`, { reason }))}
      />
      <ReasonModal
        open={dialog?.kind === 'cancel-wo'}
        onClose={() => setDialog(null)}
        icon={Ban}
        title={`Cancel ${wo?.wo_number || 'work order'}?`}
        description={`${wo?.vendor?.vendor_name || 'The vendor'} is told not to deliver. Invoices and gate passes not yet through the gate are cancelled.`}
        label="Reason"
        placeholder="Shown to the vendor"
        confirmText="Cancel work order"
        onSubmit={(reason) => post(() => api.post(`/work-orders/${wo.wo_id}/cancel`, { reason, next: cancelNext }))}
      >
        <Field label="Then">
          <Segmented
            value={cancelNext}
            onChange={setCancelNext}
            options={[{ value: 'requote', label: 'Pick another vendor' }, { value: 'close', label: 'Close the request' }]}
          />
        </Field>
        <p className="text-xs text-slate-500">
          {cancelNext === 'requote'
            ? 'The other quotations are opened again so you can select one, or extend the RFQ and invite more vendors.'
            : 'The request is closed. The faculty member can raise a new one if it is still needed.'}
        </p>
      </ReasonModal>
      <ReasonModal
        open={dialog?.kind === 'resend-bill'}
        onClose={() => setDialog(null)}
        icon={Send}
        tone="primary"
        title={`Resend ${dialog?.shipment?.shipment_number || 'bill'} to the accountant`}
        description={dialog?.shipment?.bill_return_reason ? `It was sent back because: ${dialog.shipment.bill_return_reason}` : undefined}
        label="Note for the accountant"
        placeholder="e.g. Spoke to the vendor; the GST number is on page 2"
        confirmText="Resend"
        onSubmit={(note) => post(() => api.post(`/shipments/${dialog.shipment.shipment_id}/resend-bill`, { note }))}
      />
    </Modal>
  );
}

function DecisionPanel({ pr, busy, act, own }) {
  const [reason, setReason] = useState('');
  return (
    <section className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 space-y-3">
      <SectionTitle>Your decision</SectionTitle>
      {own && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          This is your own request. You may approve it, but it will be marked <b>self-approved</b> in the billing trail and the monthly report.
        </p>
      )}
      <Field label="Remarks" hint="Required when rejecting. Shown to the faculty member.">
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Optional for approval" />
      </Field>
      <div className="flex gap-2">
        <Button variant="success" icon={CheckCircle2} loading={busy === 'approve'} disabled={Boolean(busy)}
          onClick={() => act('approve', () => api.put(`/purchase-requests/${pr.request_id}/approve`, { comments: reason }), 'Approved')}>
          Approve
        </Button>
        <Button variant="danger" icon={XCircle} loading={busy === 'reject'} disabled={!reason.trim() || Boolean(busy)}
          onClick={() => act('reject', () => api.put(`/purchase-requests/${pr.request_id}/reject`, { reason }), 'Rejected')}>
          Reject
        </Button>
      </div>
    </section>
  );
}

function RfqPanel({ pr, busy, act }) {
  const [vendors, setVendors] = useState([]);
  const [picked, setPicked] = useState(() => new Set());
  const [emails, setEmails] = useState('');
  const [closesAt, setClosesAt] = useState(() => (pr.rfq_closes_at ? String(pr.rfq_closes_at).slice(0, 16) : defaultClose()));
  const [q, setQ] = useState('');

  useEffect(() => {
    api.get('/vendors').then((r) => setVendors(dataOf(r).filter((v) => !v.is_blacklisted))).catch(() => setVendors([]));
  }, []);

  const asked = new Set((pr.vendor_rfqs || []).map((r) => r.vendor_id));
  const shown = vendors.filter((v) => !asked.has(v.vendor_id) && `${v.vendor_name} ${v.email}`.toLowerCase().includes(q.toLowerCase()));
  const emailList = emails.split(/[\s,;]+/).map((e) => e.trim()).filter(Boolean);
  const count = picked.size + emailList.length;

  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const send = async () => {
    const okSent = await act('rfq', () => api.post(`/purchase-requests/${pr.request_id}/rfq`, {
      vendor_ids: [...picked], emails: emailList, closes_at: new Date(closesAt).toISOString(),
    }), 'RFQ sent');
    if (okSent) { setPicked(new Set()); setEmails(''); }
  };

  return (
    <section className="rounded-xl border border-violet-200 bg-violet-50/40 p-4 space-y-3">
      <SectionTitle>{pr.status === 'rfq_sent' ? 'Ask more vendors / extend closing date' : 'Send to vendors'}</SectionTitle>
      <div className="grid md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <SearchInput value={q} onChange={setQ} placeholder="Registered vendors…" />
          <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-200 bg-surface divide-y divide-slate-100">
            {shown.length === 0 && <p className="text-xs text-slate-400 p-3">No more registered vendors.</p>}
            {shown.map((v) => (
              <div key={v.vendor_id} className="px-3 py-2">
                <Checkbox checked={picked.has(v.vendor_id)} onChange={() => toggle(v.vendor_id)} label={v.vendor_name} description={v.email} />
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-3">
          <Field label="Other vendors (email)" hint="Comma or new line separated. They get an invite link and can quote immediately.">
            <Textarea rows={3} value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="sales@supplier.com" />
          </Field>
          <Field label="Quotes close" required>
            <Input type="datetime-local" value={closesAt} onChange={(e) => setClosesAt(e.target.value)} />
          </Field>
        </div>
      </div>
      <Button variant="violet" icon={Send} disabled={!count && pr.status !== 'rfq_sent'} loading={busy === 'rfq'} onClick={send}>
        {count ? `Send to ${count} vendor${count > 1 ? 's' : ''}` : 'Update closing date'}
      </Button>
    </section>
  );
}

function QuotesPanel({ pr, isHod, busy, act }) {
  const [choosing, setChoosing] = useState(null);
  const [terms, setTerms] = useState('');
  const subs = pr.quote_submissions;
  const open = pr.status === 'rfq_sent';
  const closed = pr.rfq_closes_at && new Date(pr.rfq_closes_at) <= new Date();
  const allIn = pr.vendor_rfqs?.length > 0 && pr.vendor_rfqs.every((r) => subs.some((s) => s.vendor_id === r.vendor_id));
  // The HOD may pick a winner anytime; picking early closes the RFQ for the others.
  const canSelect = isHod && open;
  const waiting = (pr.vendor_rfqs || []).filter((r) => !subs.some((s) => s.vendor_id === r.vendor_id)).length;
  const early = open && !closed && !allIn;

  const live = subs.filter((s) => !['rejected', 'cancelled'].includes(s.status));
  const lowest = Math.min(...live.map((s) => Number(s.total_price)));
  const fastest = Math.min(...live.filter((s) => s.expected_delivery).map((s) => new Date(s.expected_delivery).getTime()));
  const price = (s, itemId) => s.items?.find((x) => x.request_item_id === itemId)?.unit_price;

  return (
    <section className="space-y-3">
      <SectionTitle aside={isHod && early && pr.rfq_closes_at ? <span className="text-xs text-slate-500 inline-flex items-center gap-1"><Clock className="w-3.5 h-3.5" /> Open until {fmtDateTime(pr.rfq_closes_at)}</span> : null}>
        Quotations ({subs.length})
      </SectionTitle>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-surface">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="text-left px-3 py-2">Vendor</th>
              {pr.items.map((i) => <th key={i.item_id} className="text-right px-3 py-2">{i.product?.name} <span className="normal-case text-slate-400">×{i.quantity}</span></th>)}
              <th className="text-right px-3 py-2">Total</th>
              <th className="text-left px-3 py-2">Delivery</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {subs.map((s) => {
              const out = ['rejected', 'cancelled'].includes(s.status);
              const isLow = !out && Number(s.total_price) === lowest;
              const isFast = !out && s.expected_delivery && new Date(s.expected_delivery).getTime() === fastest;
              return (
                <tr key={s.submission_id} className={cn(s.status === 'selected' && 'bg-emerald-50/60', out && 'opacity-60')}>
                  <td className="px-3 py-2.5">
                    <p className="font-medium text-slate-800">{s.vendor?.vendor_name}</p>
                    <div className="flex flex-wrap gap-1 mt-1">
                      {isLow && <Badge tone="emerald">Lowest</Badge>}
                      {isFast && <Badge tone="blue">Fastest</Badge>}
                      {s.status !== 'pending' && <StatusBadge status={s.status} dot={false} />}
                    </div>
                  </td>
                  {pr.items.map((i) => (
                    <td key={i.item_id} className="px-3 py-2.5 text-right tabular text-slate-600">
                      {price(s, i.item_id) != null ? fmtINR(price(s, i.item_id), { decimals: true }) : '—'}
                    </td>
                  ))}
                  <td className="px-3 py-2.5 text-right tabular font-semibold text-slate-900">{fmtINR(s.total_price)}</td>
                  <td className="px-3 py-2.5 text-slate-600">{s.expected_delivery ? fmtDate(s.expected_delivery) : '—'}</td>
                  <td className="px-3 py-2.5 text-right whitespace-nowrap">
                    <DocLink url={s.quotation_file_url} label="PDF" />
                    {canSelect && s.status === 'pending' && (
                      <Button size="xs" className="ml-2" icon={Trophy} onClick={() => { setChoosing(s); setTerms(''); }}>Select</Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {subs.some((s) => s.notes) && (
        <ul className="text-xs text-slate-500 space-y-0.5">
          {subs.filter((s) => s.notes).map((s) => <li key={s.submission_id}><span className="font-medium text-slate-700">{s.vendor?.vendor_name}:</span> {s.notes}</li>)}
        </ul>
      )}

      {choosing && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
          <p className="text-sm text-slate-800">
            Issue the work order to <b>{choosing.vendor?.vendor_name}</b> for <b>{fmtINR(choosing.total_price)}</b>, delivery by <b>{fmtDate(choosing.expected_delivery)}</b>.
            Other vendors will be told their quote was not selected.
          </p>
          {early && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              The RFQ is still open{waiting ? ` and ${waiting} invited vendor${waiting > 1 ? 's have' : ' has'} not quoted yet` : ''}.
              Issuing now closes it, and {waiting ? 'they will be emailed that it is closed' : 'no more quotes are accepted'}.
            </p>
          )}
          <Field label="Terms (optional)">
            <Textarea rows={2} value={terms} onChange={(e) => setTerms(e.target.value)} placeholder="Payment terms, warranty, penalties for delay…" />
          </Field>
          <div className="flex gap-2">
            <Button variant="success" icon={Mail} loading={busy === 'select'}
              onClick={async () => { if (await act('select', () => api.post(`/quotations/${choosing.submission_id}/select`, { terms }), 'Work order issued')) setChoosing(null); }}>
              Issue work order &amp; notify vendor
            </Button>
            <Button variant="secondary" onClick={() => setChoosing(null)}>Cancel</Button>
          </div>
        </div>
      )}
    </section>
  );
}
