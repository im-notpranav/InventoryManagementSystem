// Start-to-end order cycle: faculty request → HOD approval → RFQ (registered + invited
// vendor) → quotes → selection → partial delivery → gate (proof, in/out) → review with
// warranty → stock receipt → bill → part + full payment → second delivery → completed.
const { test } = require('node:test');
const {
  assert, prisma, Client, USERS, PDF, iso, isoDate, unique, productIds, vendorId,
  quote, shipAndDispatch, gateMatch, reviewAll, roles,
} = require('./helpers');

test('whole order cycle, start to end', async (t) => {
  const ctx = await roles();
  const { hod, faculty, v1, v2, guard, acc } = ctx;
  const [p1, p2] = await productIds(2);
  const stockBefore = await prisma.inventory.findUnique({ where: { product_id_department: { product_id: p1, department: 'CSM(AIML)' } } });
  let pr; let wo; let first; let second;
  const inviteEmail = `${unique('new').toLowerCase()}@vendor.example`;

  await t.test('faculty raises a request with the principal letter', async () => {
    const r = await faculty.post('/purchase-requests', {
      form: { letter: PDF, items: [{ product_id: p1, quantity: 5 }, { product_id: p2, quantity: 2 }], required_date: isoDate(30) },
    });
    assert.equal(r.status, 201, r.message);
    pr = r.data;
    assert.equal(pr.status, 'pending');
    assert.equal(pr.department, 'CSM(AIML)', 'department snapshot stored');
    assert.match(pr.pr_number, /^PR-\d{4}-CSM-/);
  });

  await t.test('HOD sees it in My tasks, then approves', async () => {
    let r = await hod.get('/tasks');
    assert.equal(r.status, 200);
    const approve = r.data.groups.find((g) => g.key === 'approve');
    assert.ok(approve && approve.items.some((i) => i.id === pr.request_id), 'request listed under "Requests to approve"');
    r = await hod.put(`/purchase-requests/${pr.request_id}/approve`, { json: { comments: 'ok' } });
    assert.equal(r.status, 200, r.message);
  });

  await t.test('HOD sends the RFQ to two vendors and one new email (invite)', async () => {
    const r = await hod.post(`/purchase-requests/${pr.request_id}/rfq`, {
      json: { vendor_ids: [await vendorId(USERS.vendor1), await vendorId(USERS.vendor2)], emails: [inviteEmail], closes_at: iso(3) },
    });
    assert.equal(r.status, 200, r.message);
    assert.equal(r.data.length, 3);
    assert.ok(r.data.find((x) => x.email === inviteEmail).invited);
  });

  await t.test('invited vendor accepts the invite link and lands signed in', async () => {
    const v = await prisma.vendor.findFirst({ where: { email: inviteEmail } });
    assert.ok(v.invite_token);
    const nv = new Client('invited');
    let r = await nv.get(`/auth/vendor-invite/${v.invite_token}`);
    assert.equal(r.status, 200);
    r = await nv.post(`/auth/vendor-invite/${v.invite_token}`, { json: { name: 'New Vendor', company_name: 'New Co', password: 'longpassword1' } });
    assert.equal(r.status, 200, r.message);
    assert.ok(nv.cookie, 'session cookie set');
    assert.equal(r.data.token, undefined, 'no token in the response body');
    r = await nv.get('/quotations/my-rfqs');
    assert.equal(r.status, 200);
    assert.ok(r.data.some((x) => x.request_id === pr.request_id));
    // The same link cannot be used twice.
    r = await new Client().post(`/auth/vendor-invite/${v.invite_token}`, { json: { name: 'x', company_name: 'y', password: 'longpassword1' } });
    assert.equal(r.status, 404);
  });

  await t.test('vendors quote; vendor 1 revises before closing', async () => {
    let r = await quote(v1, pr.request_id, 150);
    assert.equal(r.status, 200, r.message);
    r = await quote(v1, pr.request_id, 140);
    assert.equal(r.status, 200, r.message);
    assert.equal(r.message, 'Quotation updated');
    r = await quote(v2, pr.request_id, 160);
    assert.equal(r.status, 200, r.message);
    const subs = await prisma.vendorQuoteSubmission.count({ where: { request_id: pr.request_id } });
    assert.equal(subs, 2, 'one quotation per vendor');
  });

  await t.test('faculty never sees competing quotes or prices', async () => {
    const r = await faculty.get(`/purchase-requests/${pr.request_id}`);
    assert.equal(r.status, 200);
    assert.ok(!r.data.quote_submissions?.length, 'no competing quotes');
    assert.ok(!JSON.stringify(r.body).includes('total_price'));
  });

  await t.test('HOD selects vendor 1 → work order at the revised price', async () => {
    const sub = await prisma.vendorQuoteSubmission.findFirst({ where: { request_id: pr.request_id, vendor_id: await vendorId(USERS.vendor1) } });
    const r = await hod.post(`/quotations/${sub.submission_id}/select`, { json: { terms: 'Deliver to lab 3' } });
    assert.equal(r.status, 200, r.message);
    wo = r.data;
    assert.equal(Number(wo.agreed_price), 140 * 5 + 140 * 2);
    const lost = await prisma.vendorQuoteSubmission.findFirst({ where: { request_id: pr.request_id, vendor_id: await vendorId(USERS.vendor2) } });
    assert.equal(lost.status, 'rejected');
  });

  await t.test('vendor ships part of the order (3 of 5, 2 of 2) and dispatches', async () => {
    first = await shipAndDispatch(v1, wo, (i) => (i.product_id === p1 ? 3 : 2));
    assert.match(first.code, /^\d{6}$/);
    assert.ok(first.shipment.qr.startsWith('data:image/png'));
  });

  await t.test('gate: the watchman sees the truck but cannot let it in without the code', async () => {
    let r = await guard.get('/gate-entry/expected');
    const row = r.data.find((s) => s.shipment_id === first.shipment.shipment_id);
    assert.ok(row, 'listed as expected');
    assert.equal(row.gate_code, undefined, 'code is not exposed to the gate list');
    r = await guard.get(`/gate-entry/delivery/${first.shipment.shipment_id}`);
    assert.equal(r.status, 200);
    r = await guard.post(`/gate-entry/${first.shipment.shipment_id}/check`, { form: { result: 'match' } });
    assert.equal(r.status, 400, 'match without proof refused');
    r = await guard.post(`/gate-entry/${first.shipment.shipment_id}/check`, { form: { result: 'match', code: first.code === '000000' ? '111111' : '000000' } });
    assert.equal(r.status, 400, 'wrong code refused');
    r = await gateMatch(guard, first.shipment.shipment_id, first.code);
    assert.equal(r.status, 200, r.message);
    assert.equal(r.data.status, 'received');
    const check = await prisma.gateCheck.findFirst({ where: { shipment_id: first.shipment.shipment_id } });
    assert.equal(check.proof, 'code');
  });

  await t.test('gate-in / gate-out log', async () => {
    let r = await guard.get('/gate-entry/inside');
    assert.ok(r.data.some((s) => s.shipment_id === first.shipment.shipment_id), 'truck listed as inside');
    r = await guard.post(`/gate-entry/${first.shipment.shipment_id}/exit`, { json: {} });
    assert.equal(r.status, 200, r.message);
    assert.ok(r.data.gate_out_at);
    r = await guard.post(`/gate-entry/${first.shipment.shipment_id}/exit`, { json: {} });
    assert.equal(r.status, 409, 'exit only once');
    r = await guard.get('/gate-entry/inside');
    assert.ok(!r.data.some((s) => s.shipment_id === first.shipment.shipment_id));
  });

  await t.test('faculty reviews: accepts 2 of 3, rejects 1, adds warranty with serials', async () => {
    const items = await prisma.shipmentItem.findMany({ where: { shipment_id: first.shipment.shipment_id }, include: { request_item: true } });
    const big = items.find((i) => i.request_item.product_id === p1);
    let r = await reviewAll(faculty, first.shipment.shipment_id, (si) => (si.shipment_item_id === big.shipment_item_id ? 2 : si.qty_shipped));
    assert.equal(r.status, 400, 'a rejection needs remarks');
    r = await reviewAll(faculty, first.shipment.shipment_id, (si) => (si.shipment_item_id === big.shipment_item_id ? 2 : si.qty_shipped), {
      remarks: 'One unit dented',
      warranties: [{ shipment_item_id: big.shipment_item_id, months: 12, serials: ['SN-1', 'SN-2'] }],
    });
    assert.equal(r.status, 200, r.message);
    assert.equal(r.data.status, 'reviewed');
    const w = await prisma.warranty.count({ where: { shipment_id: first.shipment.shipment_id } });
    assert.equal(w, 2, 'one warranty per serial');
  });

  await t.test('accepted goods are in stock, with a receipt in the history', async () => {
    const after = await prisma.inventory.findUnique({ where: { product_id_department: { product_id: p1, department: 'CSM(AIML)' } } });
    assert.equal(after.quantity_available, (stockBefore?.quantity_available || 0) + 2);
    const r = await hod.get(`/inventory/${after.inventory_id}/movements`);
    assert.equal(r.status, 200);
    const receipt = r.data.movements.find((m) => m.ref === first.shipment.shipment_number);
    assert.ok(receipt && receipt.kind === 'receipt' && receipt.change === 2);
  });

  await t.test('accountant: trail, approve, part payment, full payment', async () => {
    const id = first.shipment.shipment_id;
    let r = await acc.get(`/billing/${id}/trail`);
    assert.equal(r.status, 200, r.message);
    r = await acc.get('/tasks');
    assert.ok(r.data.groups.find((g) => g.key === 'approve_bill')?.items.some((i) => i.id === id));
    r = await acc.post(`/billing/${id}/approve`, { json: {} });
    assert.equal(r.status, 200, r.message);
    const billable = Number(r.data.billable_amount);
    assert.equal(billable, 140 * 2 + 140 * 2);
    r = await acc.post(`/billing/${id}/pay`, { json: { amount: 100, payment_date: isoDate(0), payment_mode: 'NEFT', payment_ref: 'UTR1' } });
    assert.equal(r.status, 200, r.message);
    assert.equal(r.data.balance, billable - 100);
    r = await acc.post(`/billing/${id}/pay`, { json: { amount: billable, payment_date: isoDate(0), payment_mode: 'NEFT', payment_ref: 'UTR2' } });
    assert.equal(r.status, 400, 'cannot pay more than the balance');
    r = await acc.post(`/billing/${id}/pay`, { json: { payment_date: isoDate(0), payment_mode: 'UPI', payment_ref: 'UTR3' } });
    assert.equal(r.status, 200, r.message);
    assert.equal(r.data.status, 'paid');
    r = await acc.get('/billing/summary');
    assert.equal(r.status, 200);
    assert.ok(r.data.paid_this_month.amount >= billable);
  });

  await t.test('vendor ships the rest (2 + the 1 rejected); order completes', async () => {
    const ledger = await v1.get(`/work-orders/${wo.wo_id}`);
    const left = new Map(ledger.data.ledger.map((l) => [l.request_item_id, l.remaining]));
    second = await shipAndDispatch(v1, wo, (i) => left.get(i.item_id));
    let r = await gateMatch(guard, second.shipment.shipment_id, second.code);
    assert.equal(r.status, 200, r.message);
    r = await reviewAll(hod, second.shipment.shipment_id);
    assert.equal(r.status, 200, r.message);
    const done = await prisma.purchaseRequest.findUnique({ where: { request_id: pr.request_id } });
    assert.equal(done.status, 'completed');
    const w = await prisma.workOrder.findUnique({ where: { wo_id: wo.wo_id } });
    assert.equal(w.status, 'completed');
  });

  await t.test('nothing more can be shipped on a completed order', async () => {
    const items = await prisma.purchaseRequestItem.findMany({ where: { request_id: pr.request_id } });
    const r = await v1.post('/shipments', {
      form: { invoice_file: PDF, wo_id: wo.wo_id, invoice_number: unique('INV'), items: items.map((i) => ({ request_item_id: i.item_id, qty: 1 })) },
    });
    assert.equal(r.status, 400);
  });
});
