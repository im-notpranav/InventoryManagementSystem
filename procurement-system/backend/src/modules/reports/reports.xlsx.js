// Report as an Excel workbook (exceljs), for the accounts office.
// Built from reports.data.periodReport() (a month, quarter, financial year or date range); one sheet per section, real numbers and dates
// so the sheet can be filtered and summed.
let ExcelJS = null; // loaded on first use, not at boot

const GREEN = 'FF1C6740';
const MONEY = '#,##,##0.00';
const DATE = 'dd-mmm-yyyy';
const STATUS = {
  pending: 'Pending', approved: 'Approved', rejected: 'Rejected', rfq_sent: 'RFQ sent', wo_issued: 'WO issued',
  in_delivery: 'In delivery', completed: 'Completed', withdrawn: 'Withdrawn', cancelled: 'Cancelled',
  received: 'At review', reviewed: 'Reviewed', bill_approved: 'Bill approved', bill_returned: 'Bill sent back', paid: 'Paid',
};
const d = (v) => (v ? new Date(v) : null);

// cols: [header, key, width, format?]
function sheet(wb, name, cols, rows, empty) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map(([header, key, width, fmt]) => ({ header, key, width, style: fmt ? { numFmt: fmt } : {} }));
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } };
  head.alignment = { vertical: 'middle' };
  if (rows.length) {
    ws.addRows(rows);
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  } else {
    ws.addRow([empty]).font = { italic: true, color: { argb: 'FF64748B' } };
  }
  return ws;
}

async function renderMonthlyXlsx(report) {
  ExcelJS = ExcelJS || require('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'MLRIT Procurement';
  wb.created = new Date();
  const s = report.summary;
  const P = report.period || { kind: 'month', noun: 'this month', prev: 'last month', unit: 'month' };

  // Summary
  const sum = wb.addWorksheet('Summary');
  sum.columns = [{ width: 46 }, { width: 22 }];
  sum.addRow([`MLRIT Procurement — ${P.kind === 'month' ? 'monthly' : 'procurement'} report`]).font = { bold: true, size: 14, color: { argb: GREEN } };
  sum.addRow([report.label, report.department || 'All departments']).font = { bold: true };
  sum.addRow(['Generated', d(report.generated_at)]).getCell(2).numFmt = 'dd-mmm-yyyy hh:mm';
  sum.addRow([]);
  const kpis = [
    ['Orders placed', s.orders_placed],
    ['Deliveries received', s.deliveries_received],
    ['Committed (work orders issued)', s.committed, MONEY],
    ['Paid to vendors', s.paid, MONEY],
    [`Paid ${P.prev}`, s.paid_last_month, MONEY],
    [`Change vs ${P.prev} (%)`, s.change_pct],
    ['Subscriptions renewed / started', s.subscription_spend, MONEY],
    ['Unpaid bills at cut-off', s.outstanding, MONEY],
    ['On-time deliveries (%)', s.on_time_pct],
    ['Average days, request to gate', s.avg_cycle_days],
    ['Overdue work orders at cut-off', s.overdue_orders],
    ['Work orders cancelled / declined', s.cancelled_orders],
    [`Subscriptions & warranties expiring in ${report.tracker.next_month_label}`, s.expiring_next_month],
    ...(report.stock ? [
      ['Stock items tracked (today)', report.stock.items],
      ['Out of stock (today)', report.stock.out_count],
      ['Low stock (today)', report.stock.low_count],
      ['Units issued from stock', report.stock.issued_units],
      ['Units received into stock', report.stock.received_units],
    ] : []),
  ];
  kpis.forEach(([label, value, fmt]) => {
    const row = sum.addRow([label, value ?? '—']);
    if (fmt && value != null) row.getCell(2).numFmt = fmt;
  });
  sum.addRow([]);
  sum.addRow(['Highlights']).font = { bold: true };
  report.insights.forEach((t) => sum.addRow([t]));

  sheet(wb, 'Orders', [
    ['Request', 'pr', 18], ['Department', 'dept', 14], ['Raised by', 'by', 22], ['Date', 'date', 13, DATE], ['Items', 'items', 60], ['Status', 'status', 14],
  ], report.orders.list.map((o) => ({ pr: o.pr_number, dept: o.department, by: o.requested_by, date: d(o.requested_at), items: o.items, status: STATUS[o.status] || o.status })), `No requests were raised ${P.noun}.`);

  sheet(wb, 'Deliveries', [
    ['Delivery', 'sh', 24], ['Vendor', 'vendor', 26], ['Work order', 'wo', 20], ['Request', 'pr', 18], ['Department', 'dept', 14],
    ['Received', 'date', 13, DATE], ['Agreed deadline', 'due', 15, DATE], ['On time', 'on_time', 9], ['Days from request', 'cycle', 10], ['Items', 'items', 60],
  ], report.deliveries.map((x) => ({
    sh: x.shipment_number, vendor: x.vendor, wo: x.wo_number, pr: x.pr_number, dept: x.department,
    date: d(x.received_at), due: d(x.deadline), on_time: x.on_time ? 'Yes' : 'Late', cycle: x.cycle_days, items: x.items,
  })), `No deliveries arrived ${P.noun}.`);

  const pay = sheet(wb, 'Payments', [
    ['Date', 'date', 13, DATE], ['Vendor', 'vendor', 26], ['Department', 'dept', 14], ['Invoice', 'inv', 18], ['Delivery', 'sh', 24],
    ['Work order', 'wo', 20], ['Mode', 'mode', 10], ['Reference', 'ref', 22], ['Amount (Rs.)', 'amount', 16, MONEY],
  ], report.spending.payments.map((p) => ({
    date: d(p.paid_on), vendor: p.vendor, dept: p.department, inv: p.invoice_number, sh: p.shipment_number,
    wo: p.wo_number, mode: p.mode, ref: p.ref, amount: p.amount,
  })), `No payments were made ${P.noun}.`);
  if (report.spending.payments.length) {
    const total = pay.addRow({ ref: 'Total', amount: { formula: `SUM(I2:I${report.spending.payments.length + 1})` } });
    total.font = { bold: true };
  }

  sheet(wb, 'Stage times', [
    ['Step', 'label', 40], [`Finished ${P.noun}`, 'count', 18], ['Average days', 'avg', 14, '0.0'], ['Longest days', 'max', 14, '0.0'], ['Longest item', 'slow', 26],
  ], report.stages.map((x) => ({ label: x.label, count: x.count, avg: x.avg_days, max: x.max_days, slow: x.slowest })), '—');

  sheet(wb, 'Vendors', [
    ['Vendor', 'vendor', 28], ['Invited', 'invited', 9], ['Quoted', 'quoted', 9], ['Won', 'won', 8], ['Win rate %', 'win', 11],
    ['Delivered', 'delivered', 10], ['On time %', 'ontime', 11], ['Gate mismatches', 'mm', 15], ['Rejected %', 'rej', 11], ['Paid (Rs.)', 'paid', 16, MONEY],
  ], report.vendors.map((v) => ({
    vendor: v.vendor, invited: v.invited, quoted: v.quoted, won: v.won, win: v.win_rate, delivered: v.delivered,
    ontime: v.on_time_rate, mm: v.mismatches, rej: v.rejection_rate, paid: v.paid,
  })), `No vendor activity ${P.noun}.`);

  sheet(wb, 'Overdue', [
    ['Work order', 'wo', 20], ['Vendor', 'vendor', 26], ['Was due', 'due', 13, DATE], ['Days late', 'late', 10], ['Still open', 'open', 60],
  ], report.overdue.map((o) => ({ wo: o.wo_number, vendor: o.vendor, due: d(o.due), late: o.days_late, open: o.open })), 'No work order was overdue.');

  sheet(wb, 'Cancelled', [
    ['Work order', 'wo', 20], ['Vendor', 'vendor', 26], ['Date', 'date', 13, DATE], ['By', 'by', 20], ['Reason', 'reason', 50], ['Value (Rs.)', 'amount', 16, MONEY],
  ], report.cancelled.map((c) => ({ wo: c.wo_number, vendor: c.vendor, date: d(c.cancelled_at), by: c.by, reason: c.reason, amount: c.amount })), `No work order was cancelled ${P.noun}.`);

  const t = report.tracker;
  sheet(wb, 'Subscriptions', [
    ['Type', 'type', 12], ['Service', 'service', 28], ['Provider', 'provider', 20], ['Department', 'dept', 14],
    ['Date', 'date', 13, DATE], ['Valid until', 'until', 13, DATE], ['Billing', 'cycle', 11], ['Auto', 'auto', 7], ['Cost (Rs.)', 'cost', 16, MONEY],
  ], [
    ...t.renewals.map((r) => ({ type: 'Renewed', service: r.service, provider: r.provider, dept: r.department, date: d(r.renewed_on), until: d(r.valid_until), cycle: r.cycle, auto: r.auto ? 'Yes' : 'No', cost: r.cost })),
    ...t.new_subscriptions.map((r) => ({ type: 'New', service: r.service, provider: r.provider, dept: r.department, date: d(r.started_on), cycle: r.cycle, cost: r.cost })),
    ...t.expiring_subscriptions.map((r) => ({ type: 'Expiring', service: r.service, provider: r.provider, dept: r.department, until: d(r.expiry_date), cycle: r.cycle, auto: r.auto_renew ? 'Yes' : 'No', cost: r.cost })),
  ], 'No subscription renewed, started or expiring.');

  sheet(wb, 'Warranties expiring', [
    ['Product', 'product', 30], ['Serial', 'serial', 20], ['Qty', 'qty', 6], ['Vendor', 'vendor', 26], ['Department', 'dept', 14], ['Ends', 'end', 13, DATE],
  ], t.expiring_warranties.map((w) => ({ product: w.product, serial: w.serial_number, qty: w.quantity, vendor: w.vendor, dept: w.department, end: d(w.end_date) })),
  `No warranty expires in ${t.next_month_label}.`);

  if (report.stock) {
    sheet(wb, 'Stock low or out', [
      ['Item', 'product', 30], ['Category', 'cat', 18], ['Department', 'dept', 14], ['In stock', 'qty', 10], ['Unit', 'unit', 8], ['Reorder at', 'rop', 11],
    ], report.stock.low.map((x) => ({ product: x.product, cat: x.category, dept: x.department, qty: x.quantity, unit: x.unit, rop: x.reorder_point })), 'No item is low or out of stock.');
    sheet(wb, 'Stock issued', [
      ['Date', 'date', 13, DATE], ['Item', 'product', 30], ['Department', 'dept', 14], ['Qty', 'qty', 8], ['Left after', 'left', 11],
      ['Issued to', 'to', 24], ['Reason', 'reason', 30], ['By', 'by', 20],
    ], report.stock.issues.map((x) => ({ date: d(x.at), product: x.product, dept: x.department, qty: x.quantity, left: x.left, to: x.issued_to, reason: x.reason, by: x.by })), `No stock was issued ${P.noun}.`);
  }

  return wb.xlsx.writeBuffer();
}

module.exports = { renderMonthlyXlsx };
