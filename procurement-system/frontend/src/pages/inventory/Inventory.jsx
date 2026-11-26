import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Plus, Pencil, Download, Package, Boxes, AlertTriangle, IndianRupee, TrendingDown, Filter, PackageMinus, History } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import api from '../../api/axios';
import {
  PageHeader, StatCard, DataTable, Button, Modal, Field, Input, Select, SearchInput, FilterChips, KV, Progress, Badge, useToast, ErrorState, Textarea, EmptyState,
} from '../../components/ui';
import { fmtINR, fmtDateTime, dataOf, errMsg, downloadCsv, cn } from '../../lib/utils';
import { DEPARTMENTS, DEFAULT_DEPARTMENT } from '../../lib/departments';
import { DeptBadge } from '../../components/order/OrderParts';

const rowStatus = (r) => (r.quantity_available <= 0 ? 'out' : r.quantity_available <= r.reorder_point ? 'low' : 'ok');
const STATUS_TONE = { out: 'red', low: 'amber', ok: 'emerald' };
const STATUS_LABEL = { out: 'Out of stock', low: 'Low stock', ok: 'In stock' };

// One stock row per product. Accepted goods from a delivery review are added automatically.
const EMPTY_ADD = { product_id: '', quantity_available: 0, reorder_point: 5, min_stock: 0, max_stock: 9999 };

export default function Inventory() {
  const { isAdmin, user, canSeePrices } = useAuth();
  const collegeWide = !user?.department; // super admin / watchman / accountant see every department
  const toast = useToast();
  const location = useLocation();
  const navigate = useNavigate();

  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState(null);
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState(location.state?.status || 'all');

  const [editRow, setEditRow] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [addForm, setAddForm] = useState(EMPTY_ADD);
  const [saving, setSaving] = useState(false);
  // D1: issue stock out of the store. D2: every change has a reason and a history.
  const [issueRow, setIssueRow] = useState(null);
  const [issueForm, setIssueForm] = useState({ qty: 1, issued_to: '', reason: '' });
  const [historyRow, setHistoryRow] = useState(null);
  const [history, setHistory] = useState(null);

  useEffect(() => {
    if (location.state) navigate(location.pathname, { replace: true, state: null });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [inv, sum, pr] = await Promise.allSettled([api.get('/inventory'), api.get('/inventory/summary'), api.get('/products')]);
      if (inv.status === 'rejected') throw inv.reason;
      setRows(dataOf(inv.value));
      setSummary(sum.status === 'fulfilled' ? dataOf(sum.value, null) : null);
      setProducts(pr.status === 'fulfilled' ? dataOf(pr.value) : []);
    } catch (e) {
      setError(errMsg(e, 'Failed to load inventory'));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const counts = useMemo(() => {
    const c = { all: rows.length, low: 0, out: 0, ok: 0 };
    rows.forEach((r) => {
      c[rowStatus(r)] += 1;
    });
    return c;
  }, [rows]);

  const addDept = collegeWide ? addForm.department || DEFAULT_DEPARTMENT : user?.department;
  const untracked = useMemo(() => {
    const tracked = new Set(rows.filter((r) => r.department === addDept).map((r) => r.product_id));
    return products.filter((p) => !tracked.has(p.product_id));
  }, [rows, products, addDept]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (deptFilter && r.department !== deptFilter) return false;
      if (statusFilter !== 'all' && rowStatus(r) !== statusFilter) return false;
      if (!q) return true;
      return [r.product?.name, r.product?.sku, r.product?.category?.name].some((v) => String(v || '').toLowerCase().includes(q));
    });
    const rank = { out: 0, low: 1, ok: 2 };
    return list.sort((a, b) => rank[rowStatus(a)] - rank[rowStatus(b)] || String(a.product?.name || '').localeCompare(b.product?.name || ''));
  }, [rows, search, statusFilter, deptFilter]);

  const qtyChanged = editRow && editRow.quantity_available !== editRow._orig;
  const saveEdit = async () => {
    if (!editRow || saving) return;
    if (qtyChanged && !String(editRow.reason || '').trim()) {
      toast.error('Say why the quantity changes (for example: stock count, damaged, found)');
      return;
    }
    setSaving(true);
    try {
      await api.put(`/inventory/${editRow.inventory_id}`, {
        quantity_available: editRow.quantity_available,
        reorder_point: editRow.reorder_point,
        min_stock: editRow.min_stock,
        max_stock: editRow.max_stock,
        reason: editRow.reason || undefined,
      });
      toast.success(`${editRow.product?.name || 'Stock'} updated`);
      setEditRow(null);
      load();
    } catch (e) {
      toast.error(errMsg(e, 'Update failed'));
    } finally {
      setSaving(false);
    }
  };

  const openIssue = (r) => {
    setIssueForm({ qty: 1, issued_to: '', reason: '' });
    setIssueRow(r);
  };
  const submitIssue = async (e) => {
    e?.preventDefault?.();
    if (!issueRow || saving) return;
    if (!issueForm.issued_to.trim()) return toast.error('Say who or which lab receives the stock');
    if (!(issueForm.qty >= 1 && issueForm.qty <= issueRow.quantity_available)) {
      return toast.error(`Issue between 1 and ${issueRow.quantity_available}`);
    }
    setSaving(true);
    try {
      const r = await api.post(`/inventory/${issueRow.inventory_id}/issue`, issueForm);
      toast.success(r.data?.message || 'Stock issued');
      setIssueRow(null);
      load();
    } catch (err) {
      toast.error(errMsg(err, 'Could not issue the stock'));
    } finally {
      setSaving(false);
    }
  };
  const openHistory = async (r) => {
    setHistoryRow(r);
    setHistory(null);
    try {
      setHistory(dataOf(await api.get(`/inventory/${r.inventory_id}/movements`), { movements: [] }).movements);
    } catch (err) {
      toast.error(errMsg(err, 'Could not load the history'));
      setHistory([]);
    }
  };

  const submitAdd = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post('/inventory', { ...addForm, department: addDept });
      toast.success('Inventory row added');
      setAddOpen(false);
      setAddForm(EMPTY_ADD);
      load();
    } catch (err) {
      toast.error(errMsg(err, 'Failed to add inventory row'));
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = () =>
    canSeePrices
      ? downloadCsv(
        'inventory.csv',
        ['Department', 'Product', 'SKU', 'Category', 'Qty', 'Reorder', 'Min', 'Max', 'Unit Price', 'Total Value', 'Status'],
        filtered.map((r) => [r.department, r.product?.name, r.product?.sku, r.product?.category?.name, r.quantity_available, r.reorder_point, r.min_stock, r.max_stock, r.product?.unit_price, Number(r.product?.unit_price || 0) * (r.quantity_available || 0), STATUS_LABEL[rowStatus(r)]]),
      )
      : downloadCsv(
        'inventory.csv',
        ['Department', 'Product', 'SKU', 'Category', 'Qty', 'Reorder', 'Min', 'Max', 'Status'],
        filtered.map((r) => [r.department, r.product?.name, r.product?.sku, r.product?.category?.name, r.quantity_available, r.reorder_point, r.min_stock, r.max_stock, STATUS_LABEL[rowStatus(r)]]),
      );

  const s = summary || {};
  const totalValue = s.total_value != null ? Number(s.total_value) : rows.reduce((acc, r) => acc + Number(r.product?.unit_price || 0) * (r.quantity_available || 0), 0);

  const columns = [
    {
      key: 'product',
      header: 'Product',
      sortValue: (r) => r.product?.name,
      render: (r) => (
        <div className="flex items-center gap-2.5 min-w-0">
          <span className={cn('w-8 h-8 rounded-lg grid place-items-center shrink-0', { out: 'bg-red-50 text-red-600', low: 'bg-amber-50 text-amber-600', ok: 'bg-slate-100 text-slate-500' }[rowStatus(r)])}>
            <Package className="w-4 h-4" />
          </span>
          <div className="min-w-0 cell-text">
            <p className="font-medium text-slate-800">{r.product?.name}</p>
            <p className="text-[11px] text-slate-400"><span className="font-mono">{r.product?.sku}</span>{r.product?.category?.name ? ` · ${r.product.category.name}` : ''}</p>
          </div>
        </div>
      ),
    },
    ...(collegeWide ? [{ key: 'department', header: 'Department', sortValue: (r) => r.department, render: (r) => <DeptBadge department={r.department} /> }] : []),
    {
      key: 'quantity_available',
      header: 'Stock level',
      sortValue: (r) => r.quantity_available,
      render: (r) => {
        const max = Math.max(r.max_stock || 0, r.reorder_point * 2, r.quantity_available, 1);
        const pct = (r.quantity_available / max) * 100;
        const st = rowStatus(r);
        return (
          <div className="min-w-[92px]">
            <div className="flex items-baseline justify-between mb-1">
              <span className="font-semibold text-slate-900 tabular">{r.quantity_available} <span className="text-[11px] font-normal text-slate-400">{r.product?.unit}</span></span>
              <span className="cq-wide-only text-[11px] text-slate-400 tabular">reorder at {r.reorder_point}</span>
            </div>
            <Progress value={pct} tone={STATUS_TONE[st]} size="sm" />
          </div>
        );
      },
    },
    { key: 'minmax', header: 'Min / Max', hideBelow: 'lg', sortable: false, render: (r) => <span className="text-xs text-slate-500 tabular">{r.min_stock} / {r.max_stock}</span> },
    { key: 'status', header: 'Status', hideBelow: 'md', render: (r) => { const st = rowStatus(r); return <Badge tone={STATUS_TONE[st]} dot pulse={st === 'out'}>{STATUS_LABEL[st]}</Badge>; } },
    // Faculty never see prices.
    ...(canSeePrices ? [
      { key: 'unit_price', header: 'Unit price', align: 'right', hideBelow: 'lg', sortValue: (r) => Number(r.product?.unit_price || 0), render: (r) => <span className="tabular text-slate-600">{fmtINR(r.product?.unit_price)}</span> },
      { key: 'value', header: 'Value', align: 'right', hideBelow: 'md', sortValue: (r) => Number(r.product?.unit_price || 0) * (r.quantity_available || 0), render: (r) => <span className="tabular font-medium text-slate-800">{fmtINR(Number(r.product?.unit_price || 0) * (r.quantity_available || 0))}</span> },
    ] : []),
    ...(isAdmin
      ? [{ key: 'actions', header: '', sortable: false, align: 'right', hideBelow: 'md', render: (r) => (
          <div onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-end gap-1.5">
              <Button size="xs" variant="secondary" icon={PackageMinus} disabled={r.quantity_available <= 0} onClick={() => openIssue(r)}>Issue</Button>
              <Button size="xs" variant="secondary" icon={Pencil} onClick={() => setEditRow({ ...r, _orig: r.quantity_available, reason: '' })}>Adjust</Button>
            </div>
          </div>
        ) }]
      : []),
  ];

  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Inventory"
        subtitle={collegeWide
          ? 'Stock of every department. Accepted deliveries go to the requesting department automatically.'
          : `Stock of ${user?.department}. Accepted deliveries are added automatically; low rows float to the top.`}
        icon={Boxes}
        actions={
          <>
            <Button variant="secondary" icon={Download} onClick={exportCsv} disabled={!filtered.length}>Export CSV</Button>
            {isAdmin && <Button icon={Plus} onClick={() => setAddOpen(true)} disabled={!untracked.length}>Add stock row</Button>}
          </>
        }
      />

      <div className={cn('grid grid-cols-2 gap-4', canSeePrices ? 'lg:grid-cols-4' : 'lg:grid-cols-3')}>
        <StatCard index={0} loading={loading} label="Tracked products" value={s.total_products ?? rows.length} icon={Package} tone="brand" active={statusFilter === 'all'} onClick={() => setStatusFilter('all')} />
        {canSeePrices && <StatCard index={1} loading={loading} label="Inventory value" value={fmtINR(totalValue)} icon={IndianRupee} tone="emerald" />}
        <StatCard index={2} loading={loading} label="Low stock" value={s.low_stock_count ?? counts.low} icon={TrendingDown} tone="amber" active={statusFilter === 'low'} onClick={() => setStatusFilter('low')} hint="At or below reorder point" />
        <StatCard index={3} loading={loading} label="Out of stock" value={s.out_of_stock_count ?? counts.out} icon={AlertTriangle} tone="red" active={statusFilter === 'out'} onClick={() => setStatusFilter('out')} />
      </div>

      <div className="surface p-3 sm:p-4 space-y-3">
        <div className="flex flex-col sm:flex-row gap-3">
          <SearchInput value={search} onChange={setSearch} placeholder="Search product, SKU, category…" className="flex-1" />
          {collegeWide && (
            <Select value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)} className="sm:!w-56 !bg-surface" placeholder="All departments">
              {DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}
            </Select>
          )}
        </div>
        <FilterChips
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: 'all', label: 'All', count: counts.all },
            { value: 'out', label: 'Out of stock', count: counts.out, dot: 'bg-red-500' },
            { value: 'low', label: 'Low stock', count: counts.low, dot: 'bg-amber-500' },
            { value: 'ok', label: 'Healthy', count: counts.ok, dot: 'bg-emerald-500' },
          ]}
        />
      </div>

      <DataTable
        columns={columns}
        rows={filtered}
        rowKey="inventory_id"
        loading={loading}
        emptyIcon={Filter}
        emptyTitle={rows.length ? 'No rows match these filters' : 'No inventory tracked yet'}
        emptyDescription={rows.length ? 'Adjust the status filter or search.' : 'Stock appears here when deliveries are accepted.'}
        footer={<span>Showing {filtered.length} of {rows.length} · {counts.low} low · {counts.out} out</span>}
        rowClassName={(r) => (rowStatus(r) === 'out' ? 'bg-red-50/30' : rowStatus(r) === 'low' ? 'bg-amber-50/30' : '')}
        expandable={(r) => (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <KV label="Description" value={r.product?.description || 'No description'} className="col-span-2" />
            <KV label="Unit" value={r.product?.unit || '—'} />
            <KV label="Last updated" value={fmtDateTime(r.last_updated)} />
            <KV label="Reorder point" value={r.reorder_point} />
            <KV label="Min stock" value={r.min_stock} />
            <KV label="Max stock" value={r.max_stock} />
            <div className="col-span-2 md:col-span-4 flex flex-wrap gap-2" onClick={(e) => e.stopPropagation()}>
              <Button size="sm" variant="secondary" icon={History} onClick={() => openHistory(r)}>Stock history</Button>
              {isAdmin && <Button size="sm" variant="secondary" icon={PackageMinus} disabled={r.quantity_available <= 0} onClick={() => openIssue(r)}>Issue stock</Button>}
              {isAdmin && <Button size="sm" variant="secondary" icon={Pencil} onClick={() => setEditRow({ ...r, _orig: r.quantity_available, reason: '' })}>Adjust</Button>}
            </div>
          </div>
        )}
      />

      {/* Add */}
      <Modal open={addOpen} onClose={() => setAddOpen(false)} icon={Boxes} title="Add stock row" description="Start tracking a catalogue product that is not in stock yet." footer={
        <>
          <Button variant="secondary" onClick={() => setAddOpen(false)}>Cancel</Button>
          <Button type="submit" form="add-inventory" loading={saving}>Add row</Button>
        </>
      }>
        <form id="add-inventory" onSubmit={submitAdd} className="space-y-4">
          {collegeWide ? (
            <Field label="Department" required>
              <Select value={addDept} onChange={(e) => setAddForm({ ...addForm, department: e.target.value, product_id: '' })}>
                {DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}
              </Select>
            </Field>
          ) : (
            <p className="text-sm text-slate-600">Department: <DeptBadge department={user?.department} /></p>
          )}
          <Field label="Product" required>
            <Select required value={addForm.product_id} onChange={(e) => setAddForm({ ...addForm, product_id: e.target.value })} placeholder="Select product…">
              {untracked.map((p) => <option key={p.product_id} value={p.product_id}>{p.name} ({p.sku})</option>)}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Opening quantity"><Input type="number" min="0" value={addForm.quantity_available} onChange={(e) => setAddForm({ ...addForm, quantity_available: +e.target.value })} /></Field>
            <Field label="Reorder point" hint="Alerts trigger at or below this"><Input type="number" min="0" value={addForm.reorder_point} onChange={(e) => setAddForm({ ...addForm, reorder_point: +e.target.value })} /></Field>
            <Field label="Min stock"><Input type="number" min="0" value={addForm.min_stock} onChange={(e) => setAddForm({ ...addForm, min_stock: +e.target.value })} /></Field>
            <Field label="Max stock"><Input type="number" min="0" value={addForm.max_stock} onChange={(e) => setAddForm({ ...addForm, max_stock: +e.target.value })} /></Field>
          </div>
        </form>
      </Modal>

      {/* Edit */}
      <Modal open={!!editRow} onClose={() => setEditRow(null)} icon={Pencil} title="Adjust stock" description={editRow?.product?.name || ''} footer={
        <>
          <Button variant="secondary" onClick={() => setEditRow(null)}>Cancel</Button>
          <Button loading={saving} onClick={saveEdit}>Save changes</Button>
        </>
      }>
        {editRow && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <Field label="Quantity on hand"><Input type="number" min="0" autoFocus value={editRow.quantity_available} onChange={(e) => setEditRow({ ...editRow, quantity_available: +e.target.value })} /></Field>
              <Field label="Reorder point"><Input type="number" min="0" value={editRow.reorder_point} onChange={(e) => setEditRow({ ...editRow, reorder_point: +e.target.value })} /></Field>
              <Field label="Min stock"><Input type="number" min="0" value={editRow.min_stock} onChange={(e) => setEditRow({ ...editRow, min_stock: +e.target.value })} /></Field>
              <Field label="Max stock"><Input type="number" min="0" value={editRow.max_stock} onChange={(e) => setEditRow({ ...editRow, max_stock: +e.target.value })} /></Field>
            </div>
            {qtyChanged && (
              <Field label={`Reason for changing ${editRow._orig} → ${editRow.quantity_available}`} required hint="Kept in the stock history">
                <Input value={editRow.reason || ''} onChange={(e) => setEditRow({ ...editRow, reason: e.target.value })} placeholder="e.g. Physical count on 26 Nov, 2 damaged" />
              </Field>
            )}
            <div className={cn('rounded-xl border px-3.5 py-2.5 text-sm flex items-center gap-2', rowStatus(editRow) === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-800')}>
              <AlertTriangle className="w-4 h-4" />
              After saving this row will be <strong className="ml-1">{STATUS_LABEL[rowStatus(editRow)].toLowerCase()}</strong>.
            </div>
          </div>
        )}
      </Modal>

      {/* Issue (D1) */}
      <Modal open={!!issueRow} onClose={() => setIssueRow(null)} icon={PackageMinus} title="Issue stock" description={issueRow ? `${issueRow.product?.name} · ${issueRow.quantity_available} ${issueRow.product?.unit || ''} in stock` : ''} footer={
        <>
          <Button variant="secondary" onClick={() => setIssueRow(null)} disabled={saving}>Cancel</Button>
          <Button loading={saving} onClick={submitIssue}>Issue</Button>
        </>
      }>
        {issueRow && (
          <form onSubmit={submitIssue} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <Field label="Quantity" required>
                <Input type="number" min="1" max={issueRow.quantity_available} step="1" autoFocus value={issueForm.qty}
                  onChange={(e) => setIssueForm({ ...issueForm, qty: Math.floor(+e.target.value) })} />
              </Field>
              <Field label="Issued to" required>
                <Input value={issueForm.issued_to} onChange={(e) => setIssueForm({ ...issueForm, issued_to: e.target.value })} placeholder="Person or lab" />
              </Field>
            </div>
            <Field label="Purpose" hint="Optional">
              <Textarea rows={2} value={issueForm.reason} onChange={(e) => setIssueForm({ ...issueForm, reason: e.target.value })} placeholder="e.g. Lab practicals, replacement" />
            </Field>
            {issueRow.quantity_available - issueForm.qty <= issueRow.reorder_point && (
              <p className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800">
                After this, {Math.max(0, issueRow.quantity_available - issueForm.qty)} will be left, at or below the reorder point ({issueRow.reorder_point}).
              </p>
            )}
          </form>
        )}
      </Modal>

      {/* History (D2) */}
      <Modal open={!!historyRow} onClose={() => setHistoryRow(null)} icon={History} size="lg" title="Stock history" description={historyRow?.product?.name || ''}>
        {!history ? (
          <div className="space-y-2"><div className="skeleton h-10" /><div className="skeleton h-10" /><div className="skeleton h-10" /></div>
        ) : history.length === 0 ? (
          <EmptyState compact title="No changes recorded yet" description="Receipts, issues and corrections appear here from now on." />
        ) : (
          <ul className="divide-y divide-slate-100">
            {history.map((m) => (
              <li key={m.movement_id} className="flex items-start justify-between gap-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-slate-800">
                    {m.kind === 'receipt' ? 'Received' : m.kind === 'issue' ? `Issued to ${m.issued_to || '—'}` : 'Corrected'}
                    {m.ref ? <span className="ml-1 font-mono text-xs text-slate-500">{m.ref}</span> : null}
                  </p>
                  <p className="text-xs text-slate-500">{fmtDateTime(m.created_at)}{m.user?.name ? ` · ${m.user.name}` : ''}{m.reason ? ` · ${m.reason}` : ''}</p>
                </div>
                <div className="text-right shrink-0">
                  <p className={cn('tabular font-semibold', m.change > 0 ? 'text-emerald-700' : 'text-red-700')}>{m.change > 0 ? '+' : ''}{m.change}</p>
                  <p className="text-xs text-slate-500 tabular">→ {m.qty_after}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </div>
  );
}
