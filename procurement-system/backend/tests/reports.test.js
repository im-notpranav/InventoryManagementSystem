// v8: report periods (month, quarter, financial year, date range), the Today panel, the stock
// section, and the chatbot's report answers (same figures and department scope as the page).
const { test } = require('node:test');
const { assert, as, raisePR, issuedWO, shipAndDispatch, roles } = require('./helpers');

const pad = (n) => String(n).padStart(2, '0');
const IST = (d = new Date()) => new Date(d.getTime() + 330 * 60e3);
const thisMonth = () => { const x = IST(); return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}`; };
const fy = () => { const x = IST(); return x.getUTCMonth() >= 3 ? x.getUTCFullYear() : x.getUTCFullYear() - 1; };
const quarter = () => Math.floor(((IST().getUTCMonth() + 9) % 12) / 3) + 1;
const todayYmd = () => IST().toISOString().slice(0, 10);
const ask = (c, message) => c.post('/chatbot/message', { json: { message } });

test('report works for a month, a quarter, a financial year and a date range', async () => {
  const hod = await as('hodCsm');
  const firstOfMonth = `${thisMonth()}-01`;
  for (const [key, kind] of [
    [thisMonth(), 'month'], [`FY${fy()}-Q${quarter()}`, 'quarter'], [`FY${fy()}`, 'fy'], [`${firstOfMonth}_${todayYmd()}`, 'custom'],
  ]) {
    const r = await hod.get(`/reports/monthly?period=${key}`);
    assert.equal(r.status, 200, `${key}: ${r.message}`);
    assert.equal(r.data.period.kind, kind);
    assert.equal(r.data.period.key, key);
    assert.equal(r.data.department, 'CSM(AIML)', 'HOD sees own department only');
    assert.ok(r.data.stock && typeof r.data.stock.issued_units === 'number', 'stock section present');
    assert.ok(r.data.spending.trend.length >= 6);
  }
  // ?month= still works
  const old = await hod.get(`/reports/monthly?month=${thisMonth()}`);
  assert.equal(old.status, 200);
  assert.equal(old.data.period.kind, 'month');
});

test('report rejects bad and future periods', async () => {
  const acc = await as('accounts');
  for (const key of ['2026-13', 'FY2026-Q5', '2026-02-30_2026-03-01', '2024-01-01_2026-01-01', 'nonsense']) {
    const r = await acc.get(`/reports/monthly?period=${key}`);
    assert.equal(r.status, 400, key);
  }
  const r = await acc.get(`/reports/monthly?period=FY${fy() + 2}`);
  assert.equal(r.status, 400);
});

test('PDF and Excel download for a quarter', async () => {
  const acc = await as('accounts');
  const key = `FY${fy()}-Q${quarter()}`;
  const pdf = await acc.get(`/reports/monthly/pdf?period=${key}`);
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers.get('content-disposition'), new RegExp(`procurement-report-${key}\\.pdf`));
  const xlsx = await acc.get(`/reports/monthly/xlsx?period=${key}&department=CSE`);
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-disposition'), /-CSE\.xlsx/);
});

test('Today shows a delivery dispatched for today, scoped by department', async () => {
  const ctx = await roles();
  const { wo } = await issuedWO(ctx);
  const { shipment } = await shipAndDispatch(ctx.v1, wo);
  let r = await ctx.hod.get('/reports/today');
  assert.equal(r.status, 200, r.message);
  assert.ok(r.data.expected.some((s) => s.shipment_number === shipment.shipment_number), 'expected today');
  assert.ok(typeof r.data.month.paid === 'number');
  r = await (await as('hodCse')).get('/reports/today');
  assert.ok(!r.data.expected.some((s) => s.shipment_number === shipment.shipment_number), 'other HOD does not see it');
  r = await ctx.acc.get('/reports/today');
  assert.ok(r.data.expected.some((s) => s.shipment_number === shipment.shipment_number), 'accountant sees all');
  r = await ctx.faculty.get('/reports/today');
  assert.equal(r.status, 403);

  // Chatbot: same list
  r = await ask(ctx.hod, 'What orders arrive today?');
  assert.equal(r.status, 200, r.message);
  assert.equal(r.data.intent, 'REPORT_TODAY');
  assert.match(r.data.reply, new RegExp(shipment.shipment_number));
});

test('chatbot answers report questions with the report figures', async () => {
  const acc = await as('accounts');
  let r = await ask(acc, 'What did we spend this month?');
  assert.equal(r.status, 200, `accountant can use the chatbot: ${r.message}`);
  assert.equal(r.data.intent, 'REPORT_SPEND');
  assert.equal(r.data.action_result.type, 'REPORT_LINKS');
  assert.equal(r.data.action_result.period, thisMonth());
  const page = await acc.get(`/reports/monthly?period=${thisMonth()}`);
  assert.match(r.data.reply, new RegExp(`₹${Math.round(page.data.summary.paid).toLocaleString('en-IN')}`), 'same paid figure as the page');

  r = await ask(acc, 'CSE report for this quarter');
  assert.equal(r.data.intent, 'REPORT_SUMMARY');
  assert.equal(r.data.action_result.department, 'CSE');
  assert.equal(r.data.action_result.period, `FY${fy()}-Q${quarter()}`);

  // An HOD naming another department still gets their own.
  const hod = await as('hodCsm');
  r = await ask(hod, 'CSE report for last month');
  assert.equal(r.data.action_result.department, 'CSM(AIML)');

  r = await ask(hod, 'email me the report for last month');
  assert.equal(r.data.intent, 'REPORT_EMAIL');
  assert.ok(r.data.action_result.confirm_email, 'asks to confirm before sending');

  for (const q of ['top vendors this quarter', 'overdue orders', 'slowest stage this month', 'stock issued this month', 'what expires next month']) {
    r = await ask(hod, q);
    assert.equal(r.status, 200, q);
    assert.match(r.data.intent, /^REPORT_/, q);
  }

  // Questions that are not about reports keep their old answers.
  r = await ask(hod, 'show low stock');
  assert.equal(r.data.intent, 'LOW_STOCK_ALERT');
});

test('faculty get no report figures from the chatbot', async () => {
  const faculty = await as('facultyCsm');
  const r = await ask(faculty, 'What did we spend this month?');
  assert.equal(r.status, 200);
  assert.match(r.data.reply, /available to HODs/);
  assert.ok(!r.data.reply.includes('₹'));
  assert.equal(r.data.action_result, null);
});

test('accountant cannot raise requests from the chatbot', async () => {
  const r = await ask(await as('accounts'), 'order 5 laptops');
  assert.match(r.data.reply, /raised by faculty and HODs/);
});

test('chatbot request lists follow the department', async () => {
  const pr = await raisePR(await as('facultyCsm'));
  let r = await ask(await as('hodCse'), 'show all requests');
  assert.ok(!r.data.reply.includes(pr.pr_number), 'CSE HOD does not see a CSM request');
  r = await ask(await as('hodCse'), `status of ${pr.pr_number}`);
  assert.match(r.data.reply, /couldn't find/);
  r = await ask(await as('hodCsm'), 'show all requests');
  assert.ok(r.data.reply.includes(pr.pr_number), 'own HOD sees it');
});
