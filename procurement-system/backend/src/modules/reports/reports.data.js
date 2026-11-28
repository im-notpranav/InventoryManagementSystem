// Numbers behind the monthly report and the HOD dashboard.
// department = null means all departments (super admin / accountant).
//
// Rules that keep a report stable over time:
//   * Months are IST calendar months whatever the server's time zone:
//     '2026-11' = 1 Nov 00:00 IST to 1 Dec 00:00 IST.
//   * A request belongs to the department stored on it when it was raised
//     (PurchaseRequest.department), not the requester's current department.
//   * "At month end" figures (unpaid bills, overdue orders) are worked out as of the end of the
//     month, or as of now for the current month, so an old report does not change with today's data.
//   * On time means on or before the deadline first agreed, not an extended one.
const prisma = require('../../config/db');
const { quantityLedger, WO_LEDGER_INCLUDE, REVIEWED } = require('../../utils/orderCycle');
const { daysUntil } = require('../../utils/lateOrders');

const {
  DAY, istDayStart, dayAfter, monthKey, monthRange, shiftMonth, isMonth, monthLabel, monthsBetween, parsePeriod,
} = require('./reports.period');

const round1 = (n) => Math.round(Number(n || 0) * 10) / 10;
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const num = (v) => Number(v || 0);

// Days between two instants (null if either is missing), never negative.
const span = (a, b) => (a && b ? Math.max(0, (new Date(b) - new Date(a)) / DAY) : null);

// Prisma fragment: the row belongs to the department. Works for PurchaseRequest,
// Subscription and Warranty, which all store their own department.
const deptWhere = (dept) => (dept ? { department: { equals: dept, mode: 'insensitive' } } : {});

const groupSum = (rows, keyFn, valFn) => {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r) || '—';
    m.set(k, round2((m.get(k) || 0) + valFn(r)));
  }
  return [...m.entries()].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount);
};

// Paid and committed (work orders issued, minus cancelled ones) per month for the last `count` months up to `month`.
async function spendTrend(month, dept, count = 6) {
  return spendByMonth(monthsBetween(shiftMonth(month, -(count - 1)), month), dept);
}

// Same, for the given list of consecutive months.
async function spendByMonth(months, dept) {
  const { from } = monthRange(months[0]);
  const { to } = monthRange(months[months.length - 1]);
  const [payments, wos] = await Promise.all([
    prisma.payment.findMany({ where: { paid_on: { gte: from, lt: to }, shipment: { wo: { request: deptWhere(dept) } } }, select: { amount: true, paid_on: true } }),
    prisma.workOrder.findMany({ where: { created_at: { gte: from, lt: to }, cancelled_at: null, request: deptWhere(dept) }, select: { agreed_price: true, created_at: true } }),
  ]);
  return months.map((m) => ({
    month: m,
    label: monthLabel(m, true),
    paid: round2(payments.filter((p) => monthKey(p.paid_on) === m).reduce((t, p) => t + num(p.amount), 0)),
    committed: round2(wos.filter((w) => monthKey(w.created_at) === m).reduce((t, w) => t + num(w.agreed_price), 0)),
  }));
}

// Average / longest time for one step of the order cycle. rows: [{ ref, days }]
function stage(key, label, rows) {
  const valid = rows.filter((r) => r.days != null);
  if (!valid.length) return { key, label, count: 0, avg_days: null, max_days: null, slowest: null };
  const slow = valid.reduce((a, b) => (b.days > a.days ? b : a));
  return {
    key, label, count: valid.length,
    avg_days: round1(valid.reduce((t, r) => t + r.days, 0) / valid.length),
    max_days: round1(slow.days),
    slowest: slow.ref,
  };
}

// ── Report for a period (month, quarter, financial year or date range) ──
// The monthly report is the same report for a one-month period.
async function monthlyReport(month, dept = null) {
  return periodReport(parsePeriod(month), dept);
}

async function periodReport(period, dept = null) {
  const { from, to } = period;
  const now = new Date();
  const asOf = to < now ? to : now;
  const inMonth = { gte: from, lt: to };
  const scope = deptWhere(dept);
  const woScope = { request: scope };
  // Expiring list: the month after the period, or next month while a longer period is still running.
  const nextMonth = period.kind === 'month' || to <= now ? monthKey(to) : shiftMonth(monthKey(now), 1);
  const next = monthRange(nextMonth);
  // Bars: every month of the period, at least six.
  const monthsIn = monthsBetween(period.first_month, period.last_month);
  const trendMonths = monthsIn.length >= 6 ? monthsIn : monthsBetween(shiftMonth(period.last_month, -5), period.last_month);

  const [
    prs, received, reviewed, wosIssued, wosCancelled, payments, rfqs, quotes, mismatches,
    billsAtEnd, wosAtEnd, decisions, rfqRequests, billApprovals, paidBills,
    renewals, newSubs, expSubs, expWarranties, newWarranties, trend, prevPaid, stockRows, movements,
  ] = await Promise.all([
    prisma.purchaseRequest.findMany({
      where: { requested_at: inMonth, ...scope },
      include: { user: { select: { name: true } }, items: { include: { product: { select: { name: true } } } } },
      orderBy: { requested_at: 'asc' },
    }),
    prisma.shipment.findMany({
      where: { received_at: inMonth, wo: woScope },
      include: {
        items: { include: { request_item: { include: { product: { select: { name: true } } } } } },
        wo: { select: { wo_number: true, created_at: true, delivery_deadline: true, original_deadline: true, vendor: { select: { vendor_name: true } }, request: { select: { pr_number: true, requested_at: true, department: true } } } },
      },
      orderBy: { received_at: 'asc' },
    }),
    prisma.shipment.findMany({
      where: { reviewed_at: inMonth, wo: woScope },
      include: {
        items: { include: { request_item: { include: { product: { select: { name: true, category: { select: { name: true } } } } } } } },
        wo: { select: { vendor: { select: { vendor_name: true } } } },
      },
    }),
    prisma.workOrder.findMany({
      where: { created_at: inMonth, cancelled_at: null, ...woScope },
      include: {
        vendor: { select: { vendor_name: true } },
        request: { select: { pr_number: true, department: true, vendor_rfqs: { select: { sent_at: true }, orderBy: { sent_at: 'asc' }, take: 1 } } },
      },
    }),
    prisma.workOrder.findMany({
      where: { cancelled_at: inMonth, ...woScope },
      select: { wo_number: true, cancelled_at: true, cancelled_by: true, cancel_reason: true, agreed_price: true, vendor: { select: { vendor_name: true } } },
    }),
    prisma.payment.findMany({
      where: { paid_on: inMonth, shipment: { wo: woScope } },
      include: { shipment: { select: { shipment_number: true, invoice_number: true, wo: { select: { wo_number: true, vendor: { select: { vendor_name: true } }, request: { select: { department: true } } } } } } },
      orderBy: { paid_on: 'asc' },
    }),
    prisma.vendorRFQ.findMany({ where: { sent_at: inMonth, request: scope }, select: { vendor: { select: { vendor_name: true } } } }),
    prisma.vendorQuoteSubmission.findMany({ where: { submitted_at: inMonth, request: scope }, select: { vendor: { select: { vendor_name: true } } } }),
    prisma.gateCheck.findMany({ where: { checked_at: inMonth, result: 'mismatch', shipment: { wo: woScope } }, select: { shipment: { select: { wo: { select: { vendor: { select: { vendor_name: true } } } } } } } }),
    // Bills reviewed before the cut-off, with the payments made before it.
    prisma.shipment.findMany({
      where: { reviewed_at: { lt: asOf }, status: { not: 'rejected' }, wo: woScope },
      select: { billable_amount: true, payments: { where: { paid_on: { lt: asOf } }, select: { amount: true } } },
    }),
    // Work orders whose deadline had passed by the cut-off and that were not cancelled by then.
    prisma.workOrder.findMany({
      where: { created_at: { lt: asOf }, delivery_deadline: { lt: asOf }, OR: [{ cancelled_at: null }, { cancelled_at: { gte: asOf } }], ...woScope },
      include: { ...WO_LEDGER_INCLUDE, vendor: { select: { vendor_name: true } } },
    }),
    // Stage times: each step is measured on the requests / deliveries that finished it this month.
    prisma.approvalLog.findMany({
      where: { acted_at: inMonth, action: { in: ['approved', 'rejected'] }, request: scope },
      select: { acted_at: true, action: true, approver_id: true, request: { select: { pr_number: true, requested_at: true, requested_by: true, approval_logs: { where: { action: 'resubmitted' }, select: { acted_at: true } } } } },
    }),
    prisma.purchaseRequest.findMany({
      where: { ...scope, vendor_rfqs: { some: { sent_at: inMonth } } },
      select: {
        pr_number: true,
        approval_logs: { where: { action: 'approved' }, select: { acted_at: true }, orderBy: { acted_at: 'desc' }, take: 1 },
        vendor_rfqs: { select: { sent_at: true }, orderBy: { sent_at: 'asc' }, take: 1 },
      },
    }),
    prisma.shipment.findMany({ where: { bill_approved_at: inMonth, wo: woScope }, select: { shipment_number: true, reviewed_at: true, bill_approved_at: true } }),
    prisma.shipment.findMany({
      where: { status: 'paid', wo: woScope, payments: { some: { paid_on: inMonth } } },
      select: { shipment_number: true, bill_approved_at: true, payments: { select: { paid_on: true }, orderBy: { paid_on: 'desc' }, take: 1 } },
    }),
    // Subscriptions & warranties
    prisma.subscriptionRenewal.findMany({
      where: { renewed_on: inMonth, subscription: scope },
      include: { subscription: { select: { service_name: true, provider: true, department: true, billing_cycle: true } } },
      orderBy: { renewed_on: 'asc' },
    }),
    prisma.subscription.findMany({
      where: { ...scope, OR: [{ start_date: inMonth }, { start_date: null, created_at: inMonth }] },
      select: { service_name: true, provider: true, department: true, cost: true, billing_cycle: true, start_date: true, created_at: true },
    }),
    prisma.subscription.findMany({
      where: { ...scope, expiry_date: { gte: next.from, lt: next.to } },
      select: { service_name: true, provider: true, department: true, cost: true, billing_cycle: true, expiry_date: true, auto_renew: true },
      orderBy: { expiry_date: 'asc' },
    }),
    prisma.warranty.findMany({
      where: { ...scope, end_date: { gte: next.from, lt: next.to } },
      include: { product: { select: { name: true } }, vendor: { select: { vendor_name: true } } },
      orderBy: { end_date: 'asc' },
    }),
    prisma.warranty.count({ where: { ...scope, created_at: inMonth } }),
    spendByMonth(trendMonths, dept),
    prisma.payment.aggregate({ _sum: { amount: true }, where: { paid_on: { gte: period.prev_from, lt: period.prev_to }, shipment: { wo: woScope } } }),
    // Stock: levels right now, and every stock change in the period.
    prisma.inventory.findMany({
      where: scope,
      select: { department: true, quantity_available: true, reorder_point: true, product: { select: { name: true, unit: true, unit_price: true, is_active: true, category: { select: { name: true } } } } },
    }),
    prisma.stockMovement.findMany({
      where: { created_at: inMonth, inventory: scope },
      select: {
        kind: true, change: true, qty_after: true, reason: true, issued_to: true, ref: true, created_at: true,
        user: { select: { name: true } }, inventory: { select: { department: true, product: { select: { name: true, unit: true } } } },
      },
      orderBy: { created_at: 'asc' },
    }),
  ]);

  // Orders placed
  const byStatus = {};
  prs.forEach((p) => { byStatus[p.status] = (byStatus[p.status] || 0) + 1; });
  const orders = prs.map((p) => ({
    pr_number: p.pr_number, department: p.department, requested_by: p.user?.name, requested_at: p.requested_at, status: p.status,
    items: p.items.map((i) => `${i.product.name} × ${i.quantity}`).join(', '),
  }));

  // Deliveries received (on time = by the first agreed deadline)
  const deliveries = received.map((s) => {
    const agreed = s.wo.original_deadline || s.wo.delivery_deadline;
    return {
      shipment_number: s.shipment_number, vendor: s.wo.vendor.vendor_name, wo_number: s.wo.wo_number, pr_number: s.wo.request.pr_number,
      department: s.wo.request.department, received_at: s.received_at, status: s.status,
      deadline: agreed, extended: Boolean(s.wo.original_deadline),
      on_time: s.received_at < dayAfter(agreed),
      cycle_days: Math.round(span(s.wo.request.requested_at, s.received_at)),
      items: s.items.map((i) => `${i.request_item.product.name} × ${i.qty_shipped}${i.qty_accepted != null && i.qty_accepted < i.qty_shipped ? ` (${i.qty_shipped - i.qty_accepted} rejected)` : ''}`).join(', '),
    };
  });

  // Spending
  const paidTotal = round2(payments.reduce((t, p) => t + num(p.amount), 0));
  const committedTotal = round2(wosIssued.reduce((t, w) => t + num(w.agreed_price), 0));
  const prev = round2(num(prevPaid._sum.amount));
  const outstanding = round2(billsAtEnd.reduce((t, s) => t + Math.max(0, num(s.billable_amount) - s.payments.reduce((a, p) => a + num(p.amount), 0)), 0));
  const acceptedValue = reviewed.flatMap((s) => s.items.map((i) => ({ i, value: (i.qty_accepted || 0) * num(i.unit_price) })));

  // Vendor performance (activity in the month)
  const vendors = new Map();
  const v = (name) => {
    if (!vendors.has(name)) vendors.set(name, { vendor: name, invited: 0, quoted: 0, won: 0, delivered: 0, on_time: 0, mismatches: 0, shipped: 0, rejected: 0, paid: 0 });
    return vendors.get(name);
  };
  rfqs.forEach((r) => { v(r.vendor.vendor_name).invited += 1; });
  quotes.forEach((q) => { v(q.vendor.vendor_name).quoted += 1; });
  wosIssued.forEach((w) => { v(w.vendor.vendor_name).won += 1; });
  deliveries.forEach((d) => { const x = v(d.vendor); x.delivered += 1; if (d.on_time) x.on_time += 1; });
  mismatches.forEach((m) => { v(m.shipment.wo.vendor.vendor_name).mismatches += 1; });
  reviewed.forEach((s) => s.items.forEach((i) => {
    const x = v(s.wo.vendor.vendor_name);
    x.shipped += i.qty_shipped;
    x.rejected += i.qty_shipped - (i.qty_accepted || 0);
  }));
  payments.forEach((p) => { const x = v(p.shipment.wo.vendor.vendor_name); x.paid = round2(x.paid + num(p.amount)); });
  const vendorRows = [...vendors.values()].map((x) => ({
    ...x,
    win_rate: x.quoted ? Math.round((x.won / x.quoted) * 100) : null,
    on_time_rate: x.delivered ? Math.round((x.on_time / x.delivered) * 100) : null,
    rejection_rate: x.shipped ? Math.round((x.rejected / x.shipped) * 100) : null,
  })).sort((a, b) => b.paid - a.paid || b.won - a.won);

  // Overdue at the cut-off: deadline passed and quantity still open at that moment.
  const overdue = [];
  for (const w of wosAtEnd) {
    const due = dayAfter(w.delivery_deadline);
    if (due > asOf) continue;
    const atCutOff = {
      ...w,
      shipments: w.shipments
        .filter((s) => s.created_at < asOf)
        // Reviewed after the cut-off: still in flight at the cut-off.
        .map((s) => (REVIEWED.includes(s.status) && (!s.reviewed_at || s.reviewed_at >= asOf) ? { ...s, status: 'received' } : s)),
    };
    const open = quantityLedger(atCutOff).filter((l) => l.remaining + l.in_flight > 0);
    if (!open.length) continue;
    overdue.push({
      wo_number: w.wo_number, vendor: w.vendor.vendor_name, due: w.delivery_deadline,
      days_late: Math.floor((asOf - due) / DAY) + 1,
      open: open.map((l) => `${l.product?.name} × ${l.remaining + l.in_flight}`).join(', '),
    });
  }
  overdue.sort((a, b) => b.days_late - a.days_late);

  // Time per stage of the order cycle
  const lastPaid = paidBills.filter((s) => s.payments[0] && s.payments[0].paid_on >= from && s.payments[0].paid_on < to);
  const stages = [
    stage('approval', 'Raised → approved / rejected by HOD', decisions.map((l) => {
      const resubmitted = l.request.approval_logs.map((x) => x.acted_at).filter((t) => t < l.acted_at).sort((a, b) => b - a)[0];
      return { ref: l.request.pr_number, days: span(resubmitted || l.request.requested_at, l.acted_at) };
    })),
    stage('rfq', 'Approved → RFQ sent', rfqRequests
      .filter((p) => p.vendor_rfqs[0] && p.vendor_rfqs[0].sent_at >= from && p.vendor_rfqs[0].sent_at < to)
      .map((p) => ({ ref: p.pr_number, days: span(p.approval_logs[0]?.acted_at, p.vendor_rfqs[0].sent_at) }))),
    stage('quotes', 'RFQ sent → vendor selected', wosIssued.map((w) => ({ ref: w.request.pr_number, days: span(w.request.vendor_rfqs[0]?.sent_at, w.created_at) }))),
    stage('delivery', 'Work order → arrived at gate', received.map((s) => ({ ref: s.shipment_number, days: span(s.wo.created_at, s.received_at) }))),
    stage('review', 'Gate → goods reviewed', reviewed.map((s) => ({ ref: s.shipment_number, days: span(s.received_at, s.reviewed_at) }))),
    stage('bill', 'Reviewed → bill approved', billApprovals.map((s) => ({ ref: s.shipment_number, days: span(s.reviewed_at, s.bill_approved_at) }))),
    stage('payment', 'Bill approved → fully paid', lastPaid.map((s) => ({ ref: s.shipment_number, days: span(s.bill_approved_at, s.payments[0].paid_on) }))),
  ];

  // Subscriptions & warranties
  const renewalRows = renewals.map((r) => ({
    service: r.subscription.service_name, provider: r.subscription.provider, department: r.subscription.department,
    renewed_on: r.renewed_on, cost: r.cost == null ? null : num(r.cost), cycle: r.subscription.billing_cycle,
    valid_until: r.expiry_after, auto: r.auto,
  }));
  const newSubRows = newSubs.map((s) => ({
    service: s.service_name, provider: s.provider, department: s.department,
    started_on: s.start_date || s.created_at, cost: s.cost == null ? null : num(s.cost), cycle: s.billing_cycle,
  }));
  const subscriptionSpend = round2([...renewalRows, ...newSubRows].reduce((t, r) => t + (r.cost || 0), 0));
  const tracker = {
    spend: subscriptionSpend,
    renewals: renewalRows,
    new_subscriptions: newSubRows,
    warranties_registered: newWarranties,
    next_month: nextMonth,
    next_month_label: monthLabel(nextMonth),
    expiring_subscriptions: expSubs.map((s) => ({
      service: s.service_name, provider: s.provider, department: s.department, expiry_date: s.expiry_date,
      cost: s.cost == null ? null : num(s.cost), cycle: s.billing_cycle, auto_renew: s.auto_renew,
    })),
    expiring_warranties: expWarranties.map((w) => ({
      product: w.product.name, serial_number: w.serial_number, quantity: w.quantity, vendor: w.vendor?.vendor_name || null,
      department: w.department, end_date: w.end_date,
    })),
  };

  // Stock
  const activeStock = stockRows.filter((r) => r.product.is_active);
  const stockItem = (r) => ({
    product: r.product.name, unit: r.product.unit, department: r.department, category: r.product.category?.name || null,
    quantity: r.quantity_available, reorder_point: r.reorder_point,
  });
  const outRows = activeStock.filter((r) => r.quantity_available <= 0);
  const lowRows = activeStock.filter((r) => r.quantity_available > 0 && r.quantity_available <= r.reorder_point);
  const sumUnits = (rows) => rows.reduce((t, m) => t + Math.abs(m.change), 0);
  const issues = movements.filter((m) => m.kind === 'issue');
  const receipts = movements.filter((m) => m.kind === 'receipt');
  const adjustments = movements.filter((m) => m.kind === 'adjust');
  const unitsBy = (rows, keyFn) => {
    const map = new Map();
    for (const m of rows) {
      const k = keyFn(m) || '—';
      const x = map.get(k) || { name: k, quantity: 0, times: 0 };
      x.quantity += Math.abs(m.change);
      x.times += 1;
      map.set(k, x);
    }
    return [...map.values()].sort((a, b) => b.quantity - a.quantity);
  };
  const stock = {
    items: activeStock.length,
    value: round2(activeStock.reduce((t, r) => t + Math.max(0, r.quantity_available) * num(r.product.unit_price), 0)),
    low_count: lowRows.length,
    out_count: outRows.length,
    low: [...outRows, ...lowRows].sort((a, b) => a.quantity_available - b.quantity_available || a.product.name.localeCompare(b.product.name)).slice(0, 100).map(stockItem),
    received_units: sumUnits(receipts),
    issued_units: sumUnits(issues),
    adjustments: adjustments.length,
    issued_by_product: unitsBy(issues, (m) => m.inventory.product.name).slice(0, 10),
    issued_to: unitsBy(issues, (m) => m.issued_to).slice(0, 10),
    issues: issues.slice(-200).reverse().map((m) => ({
      at: m.created_at, product: m.inventory.product.name, unit: m.inventory.product.unit, department: m.inventory.department,
      quantity: Math.abs(m.change), left: m.qty_after, issued_to: m.issued_to, reason: m.reason, by: m.user?.name || null,
    })),
  };

  // Highlights
  const cycle = deliveries.length ? Math.round(deliveries.reduce((t, d) => t + d.cycle_days, 0) / deliveries.length) : null;
  const onTime = deliveries.length ? Math.round((deliveries.filter((d) => d.on_time).length / deliveries.length) * 100) : null;
  const change = prev ? Math.round(((paidTotal - prev) / prev) * 100) : null;
  const topProducts = groupSum(acceptedValue, (x) => x.i.request_item.product.name, (x) => x.value).slice(0, 5);
  const byCategory = groupSum(acceptedValue, (x) => x.i.request_item.product.category?.name || 'Uncategorised', (x) => x.value);
  const cutOff = to < now ? `at the end of the ${period.unit}` : 'right now';
  const slowest = stages.filter((s) => s.count).sort((a, b) => b.avg_days - a.avg_days)[0];

  const insights = [];
  if (change != null) insights.push(`Payments ${change >= 0 ? 'rose' : 'fell'} ${Math.abs(change)}% compared with ${period.prev}.`);
  if (cycle != null) insights.push(`On average a request took ${cycle} day(s) from raising to arrival at the gate.`);
  if (slowest && slowest.avg_days >= 1) insights.push(`Slowest step: ${slowest.label} took ${slowest.avg_days} day(s) on average (longest ${slowest.slowest}, ${slowest.max_days} days).`);
  if (onTime != null) insights.push(`${onTime}% of deliveries arrived on or before the deadline first agreed.`);
  if (topProducts[0]) insights.push(`Highest spend item: ${topProducts[0].name} (Rs. ${topProducts[0].amount.toLocaleString('en-IN')}).`);
  if (overdue.length) insights.push(`${overdue.length} work order(s) were overdue ${cutOff}.`);
  if (wosCancelled.length) insights.push(`${wosCancelled.length} work order(s) were cancelled or declined ${period.noun}.`);
  if (outstanding > 0) insights.push(`Rs. ${outstanding.toLocaleString('en-IN')} was reviewed or approved but not yet paid ${cutOff}.`);
  if (subscriptionSpend > 0) insights.push(`Rs. ${subscriptionSpend.toLocaleString('en-IN')} went on ${renewalRows.length + newSubRows.length} subscription renewal(s) or new subscription(s).`);
  const expiring = tracker.expiring_subscriptions.length + tracker.expiring_warranties.length;
  if (expiring) insights.push(`${tracker.expiring_subscriptions.length} subscription(s) and ${tracker.expiring_warranties.length} warranty record(s) expire in ${tracker.next_month_label}.`);
  const worst = vendorRows.filter((x) => x.rejection_rate).sort((a, b) => b.rejection_rate - a.rejection_rate)[0];
  if (worst && worst.rejection_rate >= 10) insights.push(`${worst.vendor} had ${worst.rejection_rate}% of shipped goods rejected.`);
  // HODs may approve their own requests; the report lists them so they can be checked.
  const selfApproved = decisions.filter((l) => l.action === 'approved' && l.approver_id === l.request.requested_by).map((l) => l.request.pr_number);
  if (selfApproved.length) insights.push(`${selfApproved.length} request(s) were self-approved by the person who raised them: ${selfApproved.slice(0, 10).join(', ')}${selfApproved.length > 10 ? ', …' : ''}.`);
  const stockParts = [stock.out_count && `${stock.out_count} item(s) are out of stock`, stock.low_count && `${stock.low_count} item(s) are at or below the reorder point`].filter(Boolean);
  if (stockParts.length) insights.push(`Right now ${stockParts.join(' and ')}.`);
  if (stock.issued_units) insights.push(`${stock.issued_units.toLocaleString('en-IN')} unit(s) were issued from stock ${period.noun}${stock.issued_by_product[0] ? `, most of all ${stock.issued_by_product[0].name} (${stock.issued_by_product[0].quantity.toLocaleString('en-IN')})` : ''}.`);
  if (!insights.length) insights.push(`No procurement activity ${period.noun}.`);

  return {
    month: period.key, label: period.label, department: dept, generated_at: now, as_of: asOf,
    period: { kind: period.kind, key: period.key, label: period.label, noun: period.noun, prev: period.prev, unit: period.unit, from, to },
    summary: {
      orders_placed: prs.length, deliveries_received: received.length, committed: committedTotal, paid: paidTotal,
      paid_last_month: prev, paid_prev: prev, change_pct: change, outstanding, on_time_pct: onTime, avg_cycle_days: cycle, overdue_orders: overdue.length,
      cancelled_orders: wosCancelled.length, subscription_spend: subscriptionSpend, expiring_next_month: expiring,
      self_approved: selfApproved.length, self_approved_refs: selfApproved,
    },
    orders: { list: orders, by_status: byStatus },
    deliveries,
    spending: {
      payments: payments.map((p) => ({
        paid_on: p.paid_on, amount: num(p.amount), mode: p.mode, ref: p.ref,
        shipment_number: p.shipment.shipment_number, invoice_number: p.shipment.invoice_number,
        wo_number: p.shipment.wo.wo_number, vendor: p.shipment.wo.vendor.vendor_name, department: p.shipment.wo.request.department,
      })),
      by_vendor: groupSum(payments, (p) => p.shipment.wo.vendor.vendor_name, (p) => num(p.amount)),
      by_department: groupSum(payments, (p) => p.shipment.wo.request.department, (p) => num(p.amount)),
      committed_by_department: groupSum(wosIssued, (w) => w.request.department, (w) => num(w.agreed_price)),
      by_category: byCategory,
      top_products: topProducts,
      trend,
    },
    stages,
    cancelled: wosCancelled.map((w) => ({
      wo_number: w.wo_number, vendor: w.vendor.vendor_name, cancelled_at: w.cancelled_at,
      by: w.cancelled_by === 'vendor' ? 'Declined by vendor' : 'Cancelled by HOD', reason: w.cancel_reason, amount: num(w.agreed_price),
    })),
    tracker,
    vendors: vendorRows,
    overdue,
    stock,
    insights,
  };
}

// ── HOD dashboard ────────────────────────────────────────────
const STAGES = [
  { status: 'pending', label: 'Awaiting approval' },
  { status: 'approved', label: 'Send RFQ' },
  { status: 'rfq_sent', label: 'Collecting quotes' },
  { status: 'wo_issued', label: 'Waiting for vendor' },
  { status: 'in_delivery', label: 'In delivery' },
];

async function dashboard(dept = null) {
  const now = new Date();
  const month = monthKey(now);
  const monthStart = monthRange(month).from;
  const today = istDayStart(now);
  const tomorrow = new Date(today.getTime() + DAY);
  const scope = deptWhere(dept);
  const woScope = { request: scope };
  const arrivalInclude = { wo: { select: { wo_number: true, vendor: { select: { vendor_name: true } }, request: { select: { pr_number: true } } } } };

  const [trend, monthWos, expected, arrivedToday, openPrs, openWos, unpaid, unapprovedBills, waitingReview, returnedBills] = await Promise.all([
    spendTrend(month, dept),
    prisma.workOrder.findMany({ where: { created_at: { gte: monthStart }, cancelled_at: null, ...woScope }, include: { vendor: { select: { vendor_name: true } }, request: { select: { department: true } } } }),
    prisma.shipment.findMany({
      where: { status: { in: ['dispatched', 'gate_blocked'] }, expected_arrival: { lt: tomorrow }, wo: woScope },
      include: arrivalInclude, orderBy: { expected_arrival: 'asc' },
    }),
    prisma.shipment.findMany({
      where: { received_at: { gte: today, lt: tomorrow }, wo: woScope },
      include: arrivalInclude, orderBy: { received_at: 'desc' },
    }),
    prisma.purchaseRequest.findMany({
      where: { status: { in: STAGES.map((s) => s.status) }, ...scope },
      include: {
        user: { select: { name: true } },
        approval_logs: { select: { acted_at: true }, orderBy: { acted_at: 'desc' }, take: 1 },
        vendor_rfqs: { select: { sent_at: true }, orderBy: { sent_at: 'asc' }, take: 1 },
        _count: { select: { vendor_rfqs: true, quote_submissions: true } },
        work_orders: {
          where: { cancelled_at: null },
          select: { created_at: true, shipments: { select: { updated_at: true }, orderBy: { updated_at: 'desc' }, take: 1 } },
          orderBy: { created_at: 'desc' },
        },
        items: { select: { quantity: true, product: { select: { name: true } } } },
      },
    }),
    prisma.workOrder.findMany({ where: { status: { in: ['issued', 'in_delivery'] }, ...woScope }, include: { ...WO_LEDGER_INCLUDE, vendor: { select: { vendor_name: true } } } }),
    prisma.shipment.findMany({ where: { status: 'bill_approved', wo: woScope }, include: { payments: { select: { amount: true } }, wo: { select: { vendor: { select: { vendor_name: true } } } } } }),
    prisma.shipment.findMany({ where: { status: 'reviewed', wo: woScope }, select: { shipment_number: true, reviewed_at: true, billable_amount: true } }),
    prisma.shipment.findMany({
      where: { status: 'received', wo: woScope },
      select: { shipment_number: true, received_at: true, wo: { select: { vendor: { select: { vendor_name: true } }, request: { select: { pr_number: true, user: { select: { name: true } } } } } } },
    }),
    prisma.shipment.findMany({
      where: { status: 'bill_returned', wo: woScope },
      select: { shipment_number: true, bill_returned_at: true, bill_return_reason: true, wo: { select: { vendor: { select: { vendor_name: true } } } } },
    }),
  ]);

  const thisMonth = trend[trend.length - 1];
  const last = trend[trend.length - 2] || { paid: 0, committed: 0 };

  // Order-cycle tracker: where each open request sits and since when.
  // A resubmitted request waits from its resubmission (its latest log entry).
  const sinceOf = (p) => {
    const lastLog = p.approval_logs[0]?.acted_at;
    if (p.status === 'pending') return lastLog && lastLog > p.requested_at ? lastLog : p.requested_at;
    if (p.status === 'approved') return lastLog || p.requested_at;
    if (p.status === 'rfq_sent') return p.vendor_rfqs[0]?.sent_at || p.requested_at;
    const wo = p.work_orders[0];
    if (p.status === 'wo_issued') return wo?.created_at || p.requested_at;
    return wo?.shipments[0]?.updated_at || wo?.created_at || p.requested_at;
  };
  const tracker = openPrs.map((p) => {
    const since = sinceOf(p);
    return {
      request_id: p.request_id, pr_number: p.pr_number, department: p.department, requested_by: p.user?.name,
      items: p.items.map((i) => `${i.product.name} × ${i.quantity}`).join(', '),
      status: p.status, stage: STAGES.findIndex((s) => s.status === p.status), stage_label: STAGES.find((s) => s.status === p.status)?.label,
      since, days: Math.max(0, Math.floor((now - new Date(since)) / DAY)),
      quotes: p._count.quote_submissions, invited: p._count.vendor_rfqs,
    };
  }).sort((a, b) => b.days - a.days);

  // Overdue & delays
  const delays = [];
  for (const w of openWos) {
    const d = daysUntil(w.delivery_deadline);
    if (d < 0) {
      const open = quantityLedger(w).filter((l) => l.remaining + l.in_flight > 0);
      delays.push({ kind: 'overdue_wo', severity: 'high', title: `${w.wo_number} is ${-d} day(s) late`, sub: `${w.vendor.vendor_name} · ${open.map((l) => `${l.product?.name} × ${l.remaining + l.in_flight}`).join(', ') || 'under review'}`, link: '/work-orders', days: -d });
    }
  }
  for (const p of tracker) {
    if (p.status === 'pending' && p.days >= 3) delays.push({ kind: 'approval', severity: 'medium', title: `${p.pr_number} waiting for approval for ${p.days} days`, sub: `${p.requested_by} · ${p.items}`, link: `/purchase-requests?id=${p.request_id}`, days: p.days });
    if (p.status === 'approved' && p.days >= 2) delays.push({ kind: 'rfq', severity: 'medium', title: `${p.pr_number} approved ${p.days} days ago, RFQ not sent`, sub: p.items, link: `/quotations?id=${p.request_id}`, days: p.days });
    if (p.status === 'rfq_sent' && p.quotes === 0 && p.days >= 3) delays.push({ kind: 'no_quotes', severity: 'medium', title: `${p.pr_number}: no quotes after ${p.days} days`, sub: `${p.invited} vendor(s) invited`, link: `/quotations?id=${p.request_id}`, days: p.days });
  }
  for (const s of waitingReview) {
    const d = Math.floor((now - new Date(s.received_at)) / DAY);
    if (d >= 2) delays.push({ kind: 'review', severity: 'medium', title: `${s.shipment_number} passed the gate ${d} days ago, goods not reviewed`, sub: [s.wo.vendor.vendor_name, s.wo.request.pr_number, s.wo.request.user?.name].filter(Boolean).join(' · '), link: '/goods-review', days: d });
  }
  for (const s of returnedBills) {
    const d = Math.floor((now - new Date(s.bill_returned_at || now)) / DAY);
    delays.push({ kind: 'bill_returned', severity: 'medium', title: `Bill ${s.shipment_number} sent back by the accountant`, sub: [s.wo.vendor.vendor_name, s.bill_return_reason].filter(Boolean).join(' · '), link: '/work-orders', days: d });
  }
  for (const s of unapprovedBills) {
    const d = Math.floor((now - new Date(s.reviewed_at)) / DAY);
    if (d >= 3) delays.push({ kind: 'bill_approval', severity: 'low', title: `Bill ${s.shipment_number} waiting for the accountant for ${d} days`, sub: `Rs. ${num(s.billable_amount).toLocaleString('en-IN')}`, link: '/billing', days: d });
  }
  for (const s of unpaid) {
    const d = Math.floor((now - new Date(s.bill_approved_at)) / DAY);
    const balance = num(s.billable_amount) - s.payments.reduce((t, p) => t + num(p.amount), 0);
    if (d >= 7 && balance > 0) delays.push({ kind: 'unpaid', severity: 'low', title: `${s.shipment_number} approved ${d} days ago, not fully paid`, sub: `${s.wo.vendor.vendor_name} · balance Rs. ${round2(balance).toLocaleString('en-IN')}`, link: '/billing?status=bill_approved', days: d });
  }
  const rank = { high: 0, medium: 1, low: 2 };
  delays.sort((a, b) => rank[a.severity] - rank[b.severity] || b.days - a.days);

  const arrival = (s) => ({
    shipment_id: s.shipment_id, shipment_number: s.shipment_number, status: s.status, vendor: s.wo.vendor.vendor_name,
    wo_number: s.wo.wo_number, pr_number: s.wo.request.pr_number, vehicle_number: s.vehicle_number, num_packages: s.num_packages,
    expected_arrival: s.expected_arrival, received_at: s.received_at, late: Boolean(s.expected_arrival && s.expected_arrival < today),
  });

  return {
    department: dept,
    spending: {
      month,
      paid: thisMonth.paid,
      committed: thisMonth.committed,
      paid_last_month: last.paid,
      committed_last_month: last.committed,
      trend,
      by_department: groupSum(monthWos, (w) => w.request.department, (w) => num(w.agreed_price)),
      by_vendor: groupSum(monthWos, (w) => w.vendor.vendor_name, (w) => num(w.agreed_price)).slice(0, 6),
    },
    today: { expected: expected.map(arrival), arrived: arrivedToday.map(arrival) },
    tracker,
    stages: STAGES,
    delays,
  };
}

// ── Today (Reports page and chatbot) ─────────────────────────
// What arrives today, what arrived, which work orders fall due today, and the spend so far this month.
async function todayView(dept = null) {
  const now = new Date();
  const month = monthKey(now);
  const today = istDayStart(now);
  const tomorrow = new Date(today.getTime() + DAY);
  const woScope = { request: deptWhere(dept) };
  const arrivalInclude = {
    wo: { select: { wo_number: true, vendor: { select: { vendor_name: true } }, request: { select: { pr_number: true, department: true } } } },
    items: { select: { qty_shipped: true, request_item: { select: { product: { select: { name: true } } } } } },
  };
  const [trend, expected, arrived, dueWos, unpaid] = await Promise.all([
    spendTrend(month, dept, 2),
    prisma.shipment.findMany({
      where: { status: { in: ['dispatched', 'gate_blocked'] }, expected_arrival: { lt: tomorrow }, wo: woScope },
      include: arrivalInclude, orderBy: { expected_arrival: 'asc' },
    }),
    prisma.shipment.findMany({ where: { received_at: { gte: today, lt: tomorrow }, wo: woScope }, include: arrivalInclude, orderBy: { received_at: 'desc' } }),
    prisma.workOrder.findMany({
      where: { status: { in: ['issued', 'in_delivery'] }, delivery_deadline: { gte: today, lt: tomorrow }, ...woScope },
      include: { ...WO_LEDGER_INCLUDE, vendor: { select: { vendor_name: true } }, request: { select: { pr_number: true, department: true } } },
    }),
    prisma.shipment.findMany({
      where: { status: { in: ['reviewed', 'bill_approved'] }, wo: woScope },
      select: { billable_amount: true, payments: { select: { amount: true } } },
    }),
  ]);
  const arrival = (s) => ({
    shipment_id: s.shipment_id, shipment_number: s.shipment_number, status: s.status, vendor: s.wo.vendor.vendor_name,
    wo_number: s.wo.wo_number, pr_number: s.wo.request.pr_number, department: s.wo.request.department,
    vehicle_number: s.vehicle_number, num_packages: s.num_packages, expected_arrival: s.expected_arrival, received_at: s.received_at,
    late: Boolean(s.expected_arrival && s.expected_arrival < today),
    items: s.items.map((i) => `${i.request_item.product.name} × ${i.qty_shipped}`).join(', '),
  });
  const due = dueWos.map((w) => ({
    wo_number: w.wo_number, vendor: w.vendor.vendor_name, pr_number: w.request.pr_number, department: w.request.department,
    deadline: w.delivery_deadline,
    open: quantityLedger(w).filter((l) => l.remaining > 0).map((l) => `${l.product?.name} × ${l.remaining}`).join(', '),
  })).filter((w) => w.open);
  const cur = trend[trend.length - 1];
  const last = trend[trend.length - 2] || { paid: 0, committed: 0 };
  return {
    department: dept,
    date: today,
    expected: expected.map(arrival),
    arrived: arrived.map(arrival),
    due_today: due,
    month: {
      key: month, label: monthLabel(month),
      paid: cur.paid, committed: cur.committed, paid_last_month: last.paid, committed_last_month: last.committed,
      unpaid_now: round2(unpaid.reduce((t, s) => t + Math.max(0, num(s.billable_amount) - s.payments.reduce((a, p) => a + num(p.amount), 0)), 0)),
    },
  };
}

module.exports = { monthlyReport, periodReport, dashboard, todayView, monthKey, shiftMonth, isMonth, monthLabel, monthRange, istDayStart, parsePeriod };
