// Report as a PDF (pdfkit). Built from reports.data.periodReport() (a month, quarter, financial year or date range).
// The standard PDF fonts have no rupee glyph, so amounts are written "Rs. 1,23,000".
let PDFDocument = null; // loaded on first use, not at boot

const C = { green: '#1c6740', leaf: '#8dc04a', orange: '#ed7a1d', ink: '#0f172a', text: '#334155', muted: '#64748b', line: '#e2e8f0', soft: '#f7f6f3' };
const M = 40; // page margin

const rs = (n) => `Rs. ${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const d = (v) => (v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '—');
const pct = (v) => (v == null ? '—' : `${v}%`);
const days = (v) => (v == null ? '—' : `${v} d`);
const STATUS = {
  pending: 'Pending', approved: 'Approved', rejected: 'Rejected', rfq_sent: 'RFQ sent', wo_issued: 'WO issued',
  in_delivery: 'In delivery', completed: 'Completed', withdrawn: 'Withdrawn', cancelled: 'Cancelled',
  received: 'At review', reviewed: 'Reviewed', bill_approved: 'Bill approved', bill_returned: 'Bill sent back', paid: 'Paid',
};

function renderMonthlyPdf(report) {
  PDFDocument = PDFDocument || require('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Title: `Procurement report ${report.label}`, Author: 'MLRIT Procurement' } });
  const W = doc.page.width - M * 2;
  const P = report.period || { kind: 'month', noun: 'this month', prev: 'last month', unit: 'month' };
  const atEnd = new Date(report.as_of) < new Date(report.generated_at) - 60e3 ? `the end of the ${P.unit}` : 'today';

  // ── Header ──
  doc.rect(0, 0, doc.page.width, 6).fill(C.green);
  doc.rect(0, 0, doc.page.width * 0.34, 6).fill(C.leaf);
  doc.fillColor(C.orange).font('Helvetica-Bold').fontSize(22).text('MLRIT', M, 26);
  doc.fillColor(C.green).font('Helvetica-Bold').fontSize(8).text('MLR INSTITUTE OF TECHNOLOGY  ·  PROCUREMENT', M, 52, { characterSpacing: 1 });
  doc.fillColor(C.ink).font('Helvetica-Bold').fontSize(18).text(`${P.kind === 'month' ? 'Monthly report' : 'Procurement report'}: ${report.label}`, M, 74);
  doc.fillColor(C.muted).font('Helvetica').fontSize(10)
    .text(`${report.department ? `Department: ${report.department}` : 'All departments'}  ·  Generated ${d(report.generated_at)}`, M, 97);
  doc.moveTo(M, 116).lineTo(M + W, 116).strokeColor(C.line).lineWidth(1).stroke();
  doc.y = 128;

  // ── KPI tiles ──
  const s = report.summary;
  const tiles = [
    ['Orders placed', String(s.orders_placed)],
    ['Deliveries received', String(s.deliveries_received)],
    ['Committed (WOs issued)', rs(s.committed)],
    ['Paid to vendors', rs(s.paid)],
    ['Unpaid bills', rs(s.outstanding)],
    ['On-time deliveries', pct(s.on_time_pct)],
    ['Avg. request to arrival', s.avg_cycle_days == null ? '—' : `${s.avg_cycle_days} days`],
    ['Overdue work orders', String(s.overdue_orders)],
    ['Subscriptions renewed', rs(s.subscription_spend)],
    ['WOs cancelled / declined', String(s.cancelled_orders)],
    [`Expiring in ${report.tracker.next_month_label}`, String(s.expiring_next_month)],
    [`Paid ${P.prev}`, rs(s.paid_last_month)],
  ];
  const tw = (W - 3 * 8) / 4;
  const top = doc.y;
  tiles.forEach(([label, value], i) => {
    const x = M + (i % 4) * (tw + 8);
    const y = top + Math.floor(i / 4) * 54;
    doc.roundedRect(x, y, tw, 46, 6).fillAndStroke(C.soft, C.line);
    doc.fillColor(C.muted).font('Helvetica').fontSize(7.5).text(label.toUpperCase(), x + 8, y + 8, { width: tw - 16 });
    doc.fillColor(C.ink).font('Helvetica-Bold').fontSize(13).text(value, x + 8, y + 22, { width: tw - 16 });
  });
  doc.y = top + Math.ceil(tiles.length / 4) * 54 + 6;
  doc.fillColor(C.muted).font('Helvetica-Oblique').fontSize(8)
    .text(`Unpaid bills and overdue orders are as of ${atEnd}. Stock levels are as of today. On time = by the deadline first agreed.`, M, doc.y, { width: W });
  doc.moveDown(0.4);

  // ── Highlights ──
  section(doc, 'Highlights', W);
  report.insights.forEach((t) => {
    if (doc.y + 16 > doc.page.height - M - 20) doc.addPage();
    doc.fillColor(C.text).font('Helvetica').fontSize(10).text(`•  ${t}`, M, doc.y, { width: W });
  });
  doc.moveDown(0.6);

  // ── 6-month trend (bars) ──
  if (doc.y + 160 > doc.page.height - M - 20) doc.addPage();
  section(doc, 'Spending trend (by month)', W);
  const chartTop = doc.y + 8;
  barChart(doc, report.spending.trend, M, chartTop, W, 110);
  doc.y = chartTop + 124;

  // ── Tables ──
  table(doc, `Time per stage (steps finished ${P.noun})`, [
    ['Step', W - 4 * 70], ['Finished', 70, 'right'], ['Average', 70, 'right'], ['Longest', 70, 'right'], ['Longest item', 70],
  ], report.stages.map((x) => [x.label, x.count, days(x.avg_days), days(x.max_days), x.slowest || '—']), W, `No step was finished ${P.noun}.`);

  table(doc, 'Orders placed', [
    ['Request', 78], ['Department', 66], ['Raised by', 78], ['Date', 62], ['Items', W - 78 - 66 - 78 - 62 - 66], ['Status', 66],
  ], report.orders.list.map((o) => [o.pr_number, o.department, o.requested_by, d(o.requested_at), o.items, STATUS[o.status] || o.status]), W, `No requests were raised ${P.noun}.`);

  table(doc, 'Deliveries received at the gate', [
    ['Delivery', 80], ['Vendor', 90], ['Request', 78], ['Received', 62], ['Items', W - 80 - 90 - 78 - 62 - 46], ['On time', 46],
  ], report.deliveries.map((x) => [x.shipment_number, x.vendor, x.pr_number, d(x.received_at), x.items, x.on_time ? 'Yes' : 'Late']), W, `No deliveries arrived ${P.noun}.`);

  table(doc, 'Payments made', [
    ['Date', 62], ['Vendor', 104], ['Invoice', 76], ['Work order', 90], ['Mode / ref', W - 62 - 104 - 76 - 90 - 80], ['Amount', 80, 'right'],
  ], report.spending.payments.map((p) => [d(p.paid_on), p.vendor, p.invoice_number, p.wo_number, [p.mode, p.ref].filter(Boolean).join(' · '), rs(p.amount)]), W, `No payments were made ${P.noun}.`);

  const split = (title, rows) => table(doc, title, [['Name', W - 120], ['Amount', 120, 'right']], rows.map((r) => [r.name, rs(r.amount)]), W, 'Nothing to show.');
  if (!report.department) split('Committed by department (work orders issued)', report.spending.committed_by_department);
  split('Paid by vendor', report.spending.by_vendor);
  if (report.spending.by_category.length) split('Accepted goods by category', report.spending.by_category);

  table(doc, 'Vendor performance', [
    ['Vendor', W - 8 * 50], ['Invited', 50, 'right'], ['Quoted', 50, 'right'], ['Won', 50, 'right'], ['Delivered', 50, 'right'],
    ['On time', 50, 'right'], ['Mismatch', 50, 'right'], ['Rejected', 50, 'right'], ['Paid (Rs.)', 50, 'right'],
  ], report.vendors.map((v) => [v.vendor, v.invited, v.quoted, v.won, v.delivered, pct(v.on_time_rate), v.mismatches, pct(v.rejection_rate), Number(v.paid).toLocaleString('en-IN')]), W, `No vendor activity ${P.noun}.`);

  table(doc, `Overdue work orders (as of ${atEnd})`, [
    ['Work order', 90], ['Vendor', 110], ['Was due', 70], ['Days late', 56, 'right'], ['Still open', W - 90 - 110 - 70 - 56],
  ], report.overdue.map((o) => [o.wo_number, o.vendor, d(o.due), o.days_late, o.open]), W, 'No work order was overdue.');

  if (report.cancelled.length) {
    table(doc, 'Work orders cancelled or declined', [
      ['Work order', 90], ['Vendor', 100], ['Date', 62], ['By', 90], ['Reason', W - 90 - 100 - 62 - 90 - 70], ['Value', 70, 'right'],
    ], report.cancelled.map((c) => [c.wo_number, c.vendor, d(c.cancelled_at), c.by, c.reason, rs(c.amount)]), W, '');
  }

  // ── Subscriptions & warranties ──
  const t = report.tracker;
  table(doc, `Subscriptions renewed or started (${rs(t.spend)})`, [
    ['Service', W - 80 - 66 - 66 - 60 - 80], ['Department', 80], ['Date', 66], ['Valid until', 66], ['Billing', 60], ['Cost', 80, 'right'],
  ], [
    ...t.renewals.map((r) => [`${r.service}${r.provider ? ` (${r.provider})` : ''}${r.auto ? ' · auto' : ''}`, r.department, d(r.renewed_on), d(r.valid_until), r.cycle, r.cost == null ? '—' : rs(r.cost)]),
    ...t.new_subscriptions.map((r) => [`${r.service}${r.provider ? ` (${r.provider})` : ''} · new`, r.department, d(r.started_on), '—', r.cycle, r.cost == null ? '—' : rs(r.cost)]),
  ], W, `No subscription was renewed or started ${P.noun}.`);

  table(doc, `Expiring in ${t.next_month_label}`, [
    ['Item', W - 70 - 80 - 66 - 90], ['Type', 70], ['Department', 80], ['Expires', 66], ['Note', 90],
  ], [
    ...t.expiring_subscriptions.map((x) => [`${x.service}${x.provider ? ` (${x.provider})` : ''}`, 'Subscription', x.department, d(x.expiry_date), x.auto_renew ? 'Auto-renews' : (x.cost == null ? '' : `${rs(x.cost)} / ${x.cycle}`)]),
    ...t.expiring_warranties.map((x) => [`${x.product}${x.serial_number ? ` · SN ${x.serial_number}` : ''}${x.quantity > 1 ? ` × ${x.quantity}` : ''}`, 'Warranty', x.department, d(x.end_date), x.vendor || '']),
  ], W, `Nothing expires in ${t.next_month_label}.`);
  if (t.warranties_registered) {
    doc.fillColor(C.muted).font('Helvetica').fontSize(9).text(`${t.warranties_registered} warranty record(s) were registered ${P.noun}.`, M, doc.y, { width: W });
  }

  // ── Stock ──
  const st = report.stock;
  if (st) {
    table(doc, `Stock: ${st.items} item(s) tracked, ${st.out_count} out of stock, ${st.low_count} low (as of today)`, [
      ['Item', W - 80 - 60 - 70], ['Department', 80], ['In stock', 60, 'right'], ['Reorder at', 70, 'right'],
    ], st.low.map((x) => [x.product, x.department, `${x.quantity} ${x.unit || ''}`.trim(), x.reorder_point]), W, 'No item is low or out of stock.');
    table(doc, `Stock issued ${P.noun} (${st.issued_units} unit(s); ${st.received_units} received)`, [
      ['Date', 62], ['Item', W - 62 - 80 - 50 - 110], ['Department', 80], ['Qty', 50, 'right'], ['Issued to', 110],
    ], st.issues.map((x) => [d(x.at), x.product, x.department, x.quantity, x.issued_to || x.reason || '—']), W, `No stock was issued ${P.noun}.`);
  }

  // ── Footer on every page ──
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    // The footer sits inside the bottom margin; lift the margin so pdfkit does not add a page.
    const keep = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.fillColor(C.muted).font('Helvetica').fontSize(8)
      .text(`MLRIT Procurement  ·  ${report.label}${report.department ? `  ·  ${report.department}` : ''}  ·  Page ${i + 1} of ${range.count}`,
        M, doc.page.height - M + 4, { width: W, align: 'center', lineBreak: false });
    doc.page.margins.bottom = keep;
  }
  doc.end();
  return doc; // a readable stream
}

function section(doc, title, W) {
  if (doc.y + 40 > doc.page.height - M - 20) doc.addPage();
  doc.moveDown(0.4);
  doc.fillColor(C.ink).font('Helvetica-Bold').fontSize(12).text(title, M, doc.y, { width: W });
  doc.moveDown(0.3);
}

function table(doc, title, cols, rows, W, empty) {
  section(doc, title, W);
  const pad = 5;
  const header = () => {
    const y = doc.y;
    doc.rect(M, y, W, 18).fill(C.green);
    let x = M;
    cols.forEach(([label, w, align]) => {
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8).text(label, x + pad, y + 5, { width: w - pad * 2, align: align || 'left', lineBreak: false });
      x += w;
    });
    doc.y = y + 18;
  };
  if (!rows.length) {
    doc.fillColor(C.muted).font('Helvetica-Oblique').fontSize(9).text(empty, M, doc.y, { width: W });
    doc.moveDown(0.8);
    return;
  }
  header();
  rows.forEach((row, ri) => {
    doc.font('Helvetica').fontSize(8.5);
    const h = Math.max(16, ...row.map((cell, i) => doc.heightOfString(String(cell ?? '—'), { width: cols[i][1] - pad * 2 }) + 8));
    if (doc.y + h > doc.page.height - M - 20) { doc.addPage(); header(); }
    const y = doc.y;
    if (ri % 2) doc.rect(M, y, W, h).fill(C.soft);
    let x = M;
    row.forEach((cell, i) => {
      const [, w, align] = cols[i];
      doc.fillColor(C.text).font('Helvetica').fontSize(8.5).text(String(cell ?? '—'), x + pad, y + 4, { width: w - pad * 2, align: align || 'left' });
      x += w;
    });
    doc.moveTo(M, y + h).lineTo(M + W, y + h).strokeColor(C.line).lineWidth(0.5).stroke();
    doc.y = y + h;
  });
  doc.moveDown(0.8);
}

// Grouped bars per month: committed (green) and paid (orange).
function barChart(doc, trend, x, y, w, h) {
  const max = Math.max(1, ...trend.flatMap((t) => [t.committed, t.paid]));
  const plotH = h - 18;
  const slot = w / trend.length;
  const bw = Math.min(22, slot / 3);
  trend.forEach((t, i) => {
    const cx = x + slot * i + slot / 2;
    const ch = (t.committed / max) * (plotH - 14);
    const ph = (t.paid / max) * (plotH - 14);
    if (ch > 0) doc.rect(cx - bw - 1, y + plotH - ch, bw, ch).fill(C.green);
    if (ph > 0) doc.rect(cx + 1, y + plotH - ph, bw, ph).fill(C.orange);
    doc.fillColor(C.muted).font('Helvetica').fontSize(8).text(t.label, cx - 20, y + plotH + 4, { width: 40, align: 'center', lineBreak: false });
  });
  doc.moveTo(x, y + plotH).lineTo(x + w, y + plotH).strokeColor(C.line).lineWidth(1).stroke();
  doc.rect(x + w - 150, y - 6, 8, 8).fill(C.green);
  doc.fillColor(C.text).font('Helvetica').fontSize(8).text('Committed', x + w - 138, y - 6, { lineBreak: false });
  doc.rect(x + w - 70, y - 6, 8, 8).fill(C.orange);
  doc.fillColor(C.text).fontSize(8).text('Paid', x + w - 58, y - 6, { lineBreak: false });
  doc.fillColor(C.muted).fontSize(7.5).text(`Highest bar: ${rs(max)}`, x, y - 6, { lineBreak: false });
}

module.exports = { renderMonthlyPdf };
