// Gate verification, built for a phone held at the gate.
//   1. Tap "Scan gate pass" (camera opens in the app), type the 6-digit code,
//      or tap a truck in today's list.
//   2. Compare vehicle + package count + items, then tap Match or Mismatch.
// A phone camera scan of the QR still works too: it opens this page with ?code=XXXXXX.
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ShieldCheck, ShieldAlert, Truck, Package, Hash, ScanLine, ChevronRight, ArrowLeft, History, RefreshCw } from 'lucide-react';
import api from '../../api/axios';
import QrScanner from '../../components/QrScanner';
import { ErrorNote, DeptBadge } from '../../components/order/OrderParts';
import { Button, Field, Input, Textarea, FileDrop, StatusBadge, Badge, useToast } from '../../components/ui';
import { fmtDate, fmtDateTime, dataOf, errMsg, cn } from '../../lib/utils';

const clean = (v) => String(v || '').replace(/\D/g, '').slice(0, 6);
const dayStart = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };

export default function GateEntry() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [code, setCode] = useState(clean(params.get('code')));
  const [found, setFound] = useState(null);
  const [lookupError, setLookupError] = useState('');
  const [looking, setLooking] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [expected, setExpected] = useState([]);
  const [history, setHistory] = useState([]);
  const [listsLoading, setListsLoading] = useState(true);

  const loadLists = async () => {
    setListsLoading(true);
    const [e, h] = await Promise.allSettled([api.get('/gate-entry/expected'), api.get('/gate-entry/history')]);
    setExpected(e.status === 'fulfilled' ? dataOf(e.value) : []);
    setHistory(h.status === 'fulfilled' ? dataOf(h.value).slice(0, 8) : []);
    setListsLoading(false);
  };

  const open = async (request) => {
    setLookupError('');
    setLooking(true);
    try {
      setFound(dataOf(await request(), null));
      window.scrollTo({ top: 0 });
    } catch (e) {
      setLookupError(errMsg(e, 'No delivery is expected with this code'));
    } finally {
      setLooking(false);
    }
  };

  const lookup = (value = code) => {
    const c = clean(value);
    setFound(null);
    if (c.length !== 6) return setLookupError('Enter the 6-digit code from the gate pass.');
    return open(() => api.get(`/gate-entry/lookup/${c}`));
  };

  useEffect(() => {
    loadLists();
    if (clean(params.get('code')).length === 6) lookup(params.get('code'));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const reset = () => {
    setFound(null);
    setCode('');
    setLookupError('');
    if (params.get('code')) setParams((p) => { p.delete('code'); return p; }, { replace: true });
  };

  const done = (msg, ok) => {
    toast[ok ? 'success' : 'warning'](msg, { title: ok ? 'Entry allowed' : 'Entry blocked' });
    reset();
    loadLists();
  };

  // Today (and anything late) first, then later days. Blocked trucks sink to the bottom.
  const groups = useMemo(() => {
    const today = dayStart(new Date());
    const g = { today: [], later: [] };
    for (const s of expected) {
      const day = s.expected_arrival ? dayStart(s.expected_arrival) : today;
      (day <= today ? g.today : g.later).push({ ...s, overdue: day < today });
    }
    g.today.sort((a, b) => (a.status === 'gate_blocked') - (b.status === 'gate_blocked'));
    return g;
  }, [expected]);

  const openTruck = (s) => open(() => api.get(`/gate-entry/delivery/${s.shipment_id}`));

  if (found) {
    return (
      <div className="max-w-xl mx-auto">
        <CheckPanel shipment={found} onCancel={reset} onDone={done} />
      </div>
    );
  }

  return (
    <div className="max-w-xl mx-auto space-y-5">
      <button
        type="button"
        onClick={() => setScanOpen(true)}
        className="w-full h-24 rounded-2xl bg-brand-600 text-white flex items-center justify-center gap-3 text-xl font-bold shadow-sm active:scale-[0.99] transition-transform"
      >
        <ScanLine className="w-8 h-8" /> Scan gate pass
      </button>

      <form onSubmit={(e) => { e.preventDefault(); lookup(); }} className="surface p-4 space-y-2">
        <Field label="Or type the 6-digit code">
          <div className="flex gap-2">
            <div className="flex-1">
              <Input
                inputMode="numeric"
                autoComplete="off"
                value={code}
                onChange={(e) => setCode(clean(e.target.value))}
                placeholder="000000"
                leftIcon={Hash}
                mono
                className="text-2xl h-14 tracking-[0.35em]"
              />
            </div>
            <Button type="submit" size="lg" loading={looking} disabled={code.length !== 6} className="h-14 px-6">Open</Button>
          </div>
        </Field>
        <ErrorNote>{lookupError}</ErrorNote>
      </form>

      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold uppercase tracking-[0.08em] text-slate-500">Expected today ({groups.today.length})</h2>
          <button type="button" onClick={loadLists} className="w-10 h-10 grid place-items-center rounded-full text-slate-500 hover:bg-slate-100" aria-label="Refresh list">
            <RefreshCw className={cn('w-4 h-4', listsLoading && 'animate-spin')} />
          </button>
        </div>
        {listsLoading && !expected.length ? (
          <div className="skeleton h-24 rounded-2xl" />
        ) : groups.today.length === 0 ? (
          <p className="surface px-4 py-6 text-center text-sm text-slate-500">No trucks expected today.</p>
        ) : (
          groups.today.map((s) => <TruckCard key={s.shipment_id} s={s} onOpen={() => openTruck(s)} />)
        )}
      </section>

      {groups.later.length > 0 && (
        <section className="space-y-2.5">
          <h2 className="text-sm font-bold uppercase tracking-[0.08em] text-slate-500">Coming later ({groups.later.length})</h2>
          {groups.later.map((s) => <TruckCard key={s.shipment_id} s={s} onOpen={() => openTruck(s)} />)}
        </section>
      )}

      {history.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-bold uppercase tracking-[0.08em] text-slate-500 flex items-center gap-1.5"><History className="w-4 h-4" /> Recent checks</h2>
          <ul className="surface divide-y divide-slate-100">
            {history.map((c) => (
              <li key={c.check_id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="font-mono text-slate-800">{c.shipment?.vehicle_number || c.shipment?.shipment_number}</p>
                  <p className="text-xs text-slate-500 truncate">{c.shipment?.wo?.vendor?.vendor_name} · {fmtDateTime(c.checked_at)}</p>
                </div>
                <StatusBadge status={c.result} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <QrScanner
        open={scanOpen}
        onClose={() => setScanOpen(false)}
        onCode={(c) => { setScanOpen(false); setCode(c); lookup(c); }}
      />
    </div>
  );
}

function TruckCard({ s, onOpen }) {
  const blocked = s.status === 'gate_blocked';
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'w-full text-left surface px-4 py-3.5 flex items-center gap-3 active:scale-[0.99] transition-transform',
        blocked && 'border-red-200 bg-red-50/50',
      )}
    >
      <span className={cn('w-12 h-12 rounded-xl grid place-items-center shrink-0', blocked ? 'bg-red-100 text-red-600' : 'bg-slate-100 text-slate-600')}>
        <Truck className="w-6 h-6" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-mono text-xl font-bold text-slate-900 leading-tight">{s.vehicle_number || '—'}</p>
        <p className="text-sm text-slate-600 truncate">{s.vendor_name} · {s.num_packages} package{s.num_packages === 1 ? '' : 's'}</p>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {blocked
            ? <Badge tone="red">Blocked</Badge>
            : s.overdue
              ? <Badge tone="amber">Late · was due {fmtDate(s.expected_arrival)}</Badge>
              : <span className="text-xs text-slate-500">{fmtDate(s.expected_arrival)}</span>}
        </div>
      </div>
      <ChevronRight className="w-5 h-5 text-slate-400 shrink-0" />
    </button>
  );
}

function CheckPanel({ shipment: s, onCancel, onDone }) {
  const [mode, setMode] = useState(null); // null | 'mismatch'
  const [reason, setReason] = useState('');
  const [photo, setPhoto] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null);
  const blocked = s.status === 'gate_blocked';

  const send = async (result) => {
    setError('');
    if (result === 'mismatch' && !reason.trim()) return setError('Say what did not match.');
    const fd = new FormData();
    fd.append('result', result);
    if (reason.trim()) fd.append('reason', reason.trim());
    if (photo) fd.append('photo', photo);
    setBusy(result);
    try {
      const res = await api.post(`/gate-entry/${s.shipment_id}/check`, fd);
      onDone(res.data?.message || (result === 'match' ? 'Goods sent for review' : 'HOD notified'), result === 'match');
    } catch (e) {
      setError(errMsg(e, 'Could not save the check'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <button type="button" onClick={onCancel} className="inline-flex items-center gap-1.5 h-10 text-sm font-medium text-slate-600">
        <ArrowLeft className="w-4 h-4" /> Back to list
      </button>

      <div className="surface p-4 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm text-slate-500">{s.vendor_name}</p>
            <p className="font-mono text-xs text-slate-400">{s.shipment_number} · invoice {s.invoice_number}</p>
            {s.department && <p className="text-xs text-slate-600 mt-1">Deliver to <DeptBadge department={s.department} /></p>}
          </div>
          <StatusBadge status={s.status} />
        </div>

        <p className="text-sm font-semibold text-slate-700">Check these against the truck:</p>
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] uppercase tracking-[0.1em] text-slate-400 font-semibold">Vehicle</p>
            <p className="font-mono text-2xl font-bold text-slate-900 break-all">{s.vehicle_number}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] uppercase tracking-[0.1em] text-slate-400 font-semibold">Packages</p>
            <p className="text-2xl font-bold text-slate-900">{s.num_packages}</p>
          </div>
        </div>
        <ul className="rounded-xl border border-slate-200 divide-y divide-slate-100">
          {s.items.map((i, n) => (
            <li key={n} className="flex justify-between gap-3 px-3.5 py-2.5 text-[15px]">
              <span className="flex items-center gap-1.5 text-slate-800"><Package className="w-4 h-4 text-slate-400" />{i.name}</span>
              <span className="tabular font-semibold text-slate-900">{i.qty} <span className="text-xs font-normal text-slate-400">{i.unit}</span></span>
            </li>
          ))}
        </ul>

        {s.last_check && (
          <p className={cn('text-xs', s.last_check.result === 'match' ? 'text-emerald-700' : 'text-red-700')}>
            Last check: {s.last_check.result === 'match' ? 'matched' : `mismatch — ${s.last_check.reason}`} · {fmtDateTime(s.last_check.at)}{s.last_check.by ? ` · ${s.last_check.by}` : ''}
          </p>
        )}
      </div>

      <ErrorNote>{error}</ErrorNote>

      {blocked ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-base text-red-700">
          This delivery was blocked. Do not let it in until the HOD allows a retry.
        </div>
      ) : mode === 'mismatch' ? (
        <div className="surface p-4 space-y-3">
          <Field label="What did not match?" required>
            <Textarea rows={3} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. 3 boxes instead of 5, different vehicle" />
          </Field>
          <Field label="Photo" hint="Optional">
            <FileDrop file={photo} onChange={setPhoto} accept="image/*" label="Take or attach a photo" compact />
          </Field>
          <div className="grid grid-cols-3 gap-2">
            <Button variant="secondary" size="lg" onClick={() => setMode(null)}>Back</Button>
            <Button variant="danger" size="lg" icon={ShieldAlert} loading={busy === 'mismatch'} onClick={() => send('mismatch')} className="col-span-2">Block entry</Button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <Button variant="danger" size="lg" icon={ShieldAlert} onClick={() => setMode('mismatch')} className="h-16 text-base">Mismatch</Button>
          <Button variant="success" size="lg" icon={ShieldCheck} loading={busy === 'match'} onClick={() => send('match')} className="h-16 text-base">Match: let in</Button>
        </div>
      )}
    </div>
  );
}
