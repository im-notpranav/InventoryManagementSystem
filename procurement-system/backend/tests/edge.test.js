// Edge cases: double submits / races, bad input, access leaks, and the v7 workflow gaps
// (C1 invite reuse, C2 HOD close, C3 department snapshot, D1/D2 stock issue + history,
// self-approval flag, gate department scope).
const { test } = require('node:test');
const fs = require('fs');
const path = require('path');
const {
  assert, prisma, Client, as, USERS, PDF, FAKE_PDF, iso, isoDate, unique, productIds, vendorId,
  raisePR, approvedWithRfq, quote, issuedWO, shipAndDispatch, gateMatch, reviewAll, roles,
} = require('./helpers');

const statuses = (rs) => rs.map((r) => r.status).sort();
const UPLOADS = path.join(__dirname, '..', 'uploads');
const fileCount = () => (fs.existsSync(UPLOADS) ? fs.readdirSync(UPLOADS).length : 0);
const settle = () => new Promise((res) => setTimeout(res, 300));

async function approvedPR(hod, faculty) {
  const pr = await raisePR(faculty);
  const r = await hod.put(`/purchase-requests/${pr.request_id}/approve`, { json: {} });
  assert.equal(r.status, 200, r.message);
  return pr.request_id;
}

test('double submits and races', async (t) => {
  const ctx = await roles();
  const { hod, faculty, v1, v2, guard, acc } = ctx;

  await t.test('approve + withdraw at the same moment: ends withdrawn, logs match', async () => {
    const pr = await raisePR(faculty);
    const rs = await Promise.all([
      hod.put(`/purchase-requests/${pr.request_id}/approve`, { json: {} }),
      faculty.post(`/purchase-requests/${pr.request_id}/withdraw`, { json: { reason: 'not needed' } }),
    ]);
    // Withdraw is allowed from pending and approved, so it always wins; approve either lands
    // first (then both succeed) or finds the request withdrawn (409). It never ends approved.
    assert.equal(rs[1].status, 200, rs[1].message);
    assert.ok([200, 409].includes(rs[0].status), String(rs[0].status));
    assert.equal((await prisma.purchaseRequest.findUnique({ where: { request_id: pr.request_id } })).status, 'withdrawn');
    assert.equal(await prisma.approvalLog.count({ where: { request_id: pr.request_id } }), rs.filter((r) => r.status === 200).length);
  });

  await t.test('RFQ send cannot revive a withdrawn request', async () => {
    const id = await approvedPR(hod, faculty);
    await faculty.post(`/purchase-requests/${id}/withdraw`, { json: {} });
    const r = await hod.post(`/purchase-requests/${id}/rfq`, { json: { vendor_ids: [await vendorId(USERS.vendor1)], closes_at: iso(3) } });
    assert.equal(r.status, 400);
    assert.equal((await prisma.purchaseRequest.findUnique({ where: { request_id: id } })).status, 'withdrawn');
  });

  await t.test('two first-time quote submits from one vendor make one quotation', async () => {
    const id = await approvedWithRfq(hod, faculty, [USERS.vendor1]);
    const rs = await Promise.all([quote(v1, id, 50), quote(v1, id, 55)]);
    assert.ok(rs.every((r) => r.status === 200), statuses(rs).join(','));
    assert.equal(await prisma.vendorQuoteSubmission.count({ where: { request_id: id } }), 1);
  });

  await t.test('selecting two quotes at once creates one work order', async () => {
    const id = await approvedWithRfq(hod, faculty);
    const a = (await quote(v1, id, 10)).data;
    const b = (await quote(v2, id, 11)).data;
    const rs = await Promise.all([
      hod.post(`/quotations/${a.submission_id}/select`, { json: {} }),
      hod.post(`/quotations/${b.submission_id}/select`, { json: {} }),
    ]);
    assert.equal(rs.filter((r) => r.status === 200).length, 1, statuses(rs).join(','));
    assert.equal(await prisma.workOrder.count({ where: { request_id: id } }), 1);
  });

  let wo;
  await t.test('two invoices at once cannot ship more than ordered', async () => {
    ({ wo } = await issuedWO(ctx));
    const items = await prisma.purchaseRequestItem.findMany({ where: { request_id: wo.request_id } });
    const send = () => v1.post('/shipments', {
      form: { invoice_file: PDF, wo_id: wo.wo_id, invoice_number: unique('INV'), items: items.map((i) => ({ request_item_id: i.item_id, qty: i.quantity })) },
    });
    const rs = await Promise.all([send(), send()]);
    assert.equal(rs.filter((r) => r.status === 201).length, 1, statuses(rs).join(','));
  });

  let shipmentId; let code;
  await t.test('Match + Mismatch tapped together: one gate check only', async () => {
    const sh = await prisma.shipment.findFirst({ where: { wo_id: wo.wo_id, status: 'invoiced' } });
    shipmentId = sh.shipment_id;
    const r = await v1.put(`/shipments/${shipmentId}/dispatch`, { json: { vehicle_number: 'TS09XY9999', expected_arrival: isoDate(0), num_packages: 2 } });
    assert.equal(r.status, 200, r.message);
    code = (await v1.get(`/shipments/${shipmentId}/gate-pass`)).data.gate_code;
    const rs = await Promise.all([
      gateMatch(guard, shipmentId, code),
      guard.post(`/gate-entry/${shipmentId}/check`, { form: { result: 'mismatch', reason: 'boxes torn' } }),
      gateMatch(guard, shipmentId, code),
    ]);
    assert.equal(rs.filter((x) => x.status === 200).length, 1, statuses(rs).join(','));
    assert.equal(await prisma.gateCheck.count({ where: { shipment_id: shipmentId } }), 1);
  });

  await t.test('a late dispatch edit cannot undo the gate check', async () => {
    const before = (await prisma.shipment.findUnique({ where: { shipment_id: shipmentId } })).status;
    const r = await v1.put(`/shipments/${shipmentId}/dispatch`, { json: { vehicle_number: 'TS09XY9999', expected_arrival: isoDate(0), num_packages: 2 } });
    if (before === 'received') assert.equal(r.status, 400);
    const sh = await prisma.shipment.findUnique({ where: { shipment_id: shipmentId } });
    assert.notEqual(sh.status, 'dispatched');
  });

  await t.test('double review adds stock once', async () => {
    let sh = await prisma.shipment.findUnique({ where: { shipment_id: shipmentId } });
    if (sh.status === 'gate_blocked') {
      assert.equal((await hod.post(`/shipments/${shipmentId}/allow-retry`, { json: {} })).status, 200);
      const r = await gateMatch(guard, shipmentId, code);
      assert.equal(r.status, 200, r.message);
    }
    const before = await prisma.stockMovement.count();
    const rs = await Promise.all([reviewAll(faculty, shipmentId), reviewAll(hod, shipmentId)]);
    assert.equal(rs.filter((x) => x.status === 200).length, 1, statuses(rs).join(','));
    const lines = await prisma.shipmentItem.count({ where: { shipment_id: shipmentId } });
    assert.equal(await prisma.stockMovement.count() - before, lines, 'one receipt per line');
    sh = await prisma.shipment.findUnique({ where: { shipment_id: shipmentId } });
    assert.equal(sh.status, 'reviewed');
  });

  await t.test('double approve and triple full payment: no overpay', async () => {
    let rs = await Promise.all([acc.post(`/billing/${shipmentId}/approve`, { json: {} }), acc.post(`/billing/${shipmentId}/approve`, { json: {} })]);
    assert.equal(rs.filter((x) => x.status === 200).length, 1, statuses(rs).join(','));
    const pay = () => acc.post(`/billing/${shipmentId}/pay`, { json: { payment_date: isoDate(0), payment_mode: 'NEFT', payment_ref: unique('UTR') } });
    rs = await Promise.all([pay(), pay(), pay()]);
    assert.equal(rs.filter((x) => x.status === 200).length, 1, statuses(rs).join(','));
    const sh = await prisma.shipment.findUnique({ where: { shipment_id: shipmentId }, include: { payments: true } });
    assert.equal(sh.payments.reduce((s, p) => s + Number(p.amount), 0), Number(sh.billable_amount));
  });

  await t.test('a paid bill cannot be sent back', async () => {
    const r = await acc.post(`/billing/${shipmentId}/return`, { json: { reason: 'oops' } });
    assert.ok([400, 409].includes(r.status), String(r.status));
    assert.equal((await prisma.shipment.findUnique({ where: { shipment_id: shipmentId } })).status, 'paid');
  });
});

test('bad input is refused with 400, never a 500', async (t) => {
  const { hod, faculty, v1 } = await roles();
  const [p1] = await productIds(1);
  const create = (items, date = isoDate(10), letter = PDF) => faculty.post('/purchase-requests', { form: { letter, items, required_date: date } });

  await t.test('quantities', async () => {
    for (const qty of [0, -3, 1.5, '12abc', '1e3', 99999999999, 'NaN']) {
      const r = await create([{ product_id: p1, quantity: qty }]);
      assert.equal(r.status, 400, `qty ${qty}: ${r.status} ${r.message}`);
    }
  });

  await t.test('dates', async () => {
    for (const d of ['2001-01-01', '9999-12-31', 'not-a-date', '']) {
      const r = await create([{ product_id: p1, quantity: 1 }], d);
      assert.equal(r.status, 400, `date ${d}: ${r.message}`);
    }
  });

  await t.test('duplicate items, non-object items, bad JSON', async () => {
    assert.equal((await create([{ product_id: p1, quantity: 1 }, { product_id: p1, quantity: 2 }])).status, 400);
    assert.equal((await create(['x', null])).status, 400);
    assert.equal((await create('not json')).status, 400);
  });

  await t.test('fake PDF (HTML renamed) is refused and not kept on disk', async () => {
    const before = fileCount();
    const r = await create([{ product_id: p1, quantity: 1 }], isoDate(10), FAKE_PDF);
    assert.equal(r.status, 400);
    await settle();
    assert.equal(fileCount(), before, 'refused upload deleted');
  });

  await t.test('a real PDF sent with a failing request is deleted too', async () => {
    const before = fileCount();
    assert.equal((await create([{ product_id: p1, quantity: 0 }])).status, 400);
    await settle();
    assert.equal(fileCount(), before);
  });

  await t.test('quote prices', async () => {
    const id = await approvedWithRfq(hod, faculty, [USERS.vendor1]);
    for (const price of [0, -1, '1e308', 1e12, '12.345', 'abc']) {
      const r = await quote(v1, id, price);
      assert.equal(r.status, 400, `price ${price}: ${r.message}`);
    }
    assert.equal((await quote(v1, id, '99.99')).status, 200);
  });

  await t.test('huge text, malformed JSON, oversize body', async () => {
    let r = await hod.post('/purchase-requests/1/cancel', { json: { reason: 'x'.repeat(6000) } });
    assert.equal(r.status, 400);
    r = await hod.post('/purchase-requests/1/cancel', { json: '{"reason": ' });
    assert.equal(r.status, 400);
    assert.ok(!/prisma|\.js:\d+/i.test(JSON.stringify(r.body)), 'no internals in the message');
    r = await hod.post('/purchase-requests/1/cancel', { json: { reason: 'y'.repeat(300 * 1024) } });
    assert.ok([400, 413].includes(r.status), String(r.status));
  });

  await t.test('ids that are not numbers', async () => {
    for (const p of ['/purchase-requests/abc', '/work-orders/-1', '/shipments/0', '/gate-entry/delivery/1e9']) {
      const r = await hod.get(p);
      assert.ok([400, 404].includes(r.status), `${p}: ${r.status}`);
    }
  });
});

test('access: nobody sees what is not theirs', async (t) => {
  const ctx = await roles();
  const { hod, faculty, v1, v2, guard } = ctx;
  const hodCse = await as('hodCse');
  const facultyCse = await as('facultyCse');
  const { wo } = await issuedWO(ctx);
  const { shipment, code } = await shipAndDispatch(v1, wo);

  await t.test('watchman: no work orders, shipments, requests or prices', async () => {
    assert.deepEqual((await guard.get('/work-orders')).data, []);
    assert.deepEqual((await guard.get('/shipments')).data, []);
    assert.equal((await guard.get(`/work-orders/${wo.wo_id}`)).status, 403);
    assert.equal((await guard.get(`/purchase-requests/${wo.request_id}`)).status, 403);
    assert.equal((await guard.get('/purchase-requests')).status, 403);
    const r = await guard.get('/gate-entry/expected');
    assert.ok(!/price|amount|gate_code/.test(JSON.stringify(r.data)));
  });

  await t.test('vendor 2 cannot read vendor 1\'s work order, shipment or profile', async () => {
    assert.equal((await v2.get(`/work-orders/${wo.wo_id}`)).status, 403);
    assert.equal((await v2.get(`/shipments/${shipment.shipment_id}`)).status, 404);
    assert.equal((await v2.get(`/shipments/${shipment.shipment_id}/gate-pass`)).status, 404);
    assert.equal((await v2.get(`/vendors/${await vendorId(USERS.vendor1)}`)).status, 403);
  });

  await t.test('HOD CSE cannot see or check a CSM delivery at the gate', async () => {
    assert.equal((await hodCse.get(`/gate-entry/lookup/${code}`)).status, 404);
    assert.equal((await hodCse.get(`/gate-entry/delivery/${shipment.shipment_id}`)).status, 404);
    assert.equal((await gateMatch(hodCse, shipment.shipment_id, code)).status, 403);
    assert.ok(!(await hodCse.get('/gate-entry/expected')).data.some((s) => s.shipment_id === shipment.shipment_id));
  });

  await t.test('HOD CSE and faculty CSE cannot read or act on CSM orders', async () => {
    assert.equal((await hodCse.get(`/purchase-requests/${wo.request_id}`)).status, 403);
    assert.equal((await hodCse.get(`/work-orders/${wo.wo_id}`)).status, 403);
    assert.equal((await hodCse.post(`/work-orders/${wo.wo_id}/extend`, { json: { deadline: isoDate(30) } })).status, 403);
    assert.equal((await facultyCse.get(`/purchase-requests/${wo.request_id}`)).status, 403);
    assert.equal((await facultyCse.get(`/shipments/${shipment.shipment_id}`)).status, 404);
  });

  await t.test('faculty never gets prices from any list', async () => {
    for (const p of ['/work-orders', '/shipments', `/work-orders/${wo.wo_id}`, '/purchase-requests']) {
      const r = await faculty.get(p);
      assert.ok(!/"(unit_price|agreed_price|invoice_amount|total_price)"/.test(JSON.stringify(r.body)), `${p} leaks a price`);
    }
  });

  await t.test('files: other vendors and faculty cannot open a quotation PDF', async () => {
    const sub = await prisma.vendorQuoteSubmission.findFirst({ where: { request_id: wo.request_id, vendor_id: await vendorId(USERS.vendor1) } });
    const name = sub.quotation_file_url.split('/').pop();
    assert.equal((await v2.get(`/files/${name}`)).status, 404);
    assert.equal((await faculty.get(`/files/${name}`)).status, 404);
    assert.equal((await hod.get(`/files/${name}`)).status, 200);
    assert.equal((await hod.get('/files/..%2F..%2Fpackage.json')).status, 404);
  });

  await t.test('gate retry: only the owning HOD, only once', async () => {
    const r = await guard.post(`/gate-entry/${shipment.shipment_id}/check`, { form: { result: 'mismatch', reason: 'wrong vehicle' } });
    assert.equal(r.status, 200, r.message);
    assert.equal((await hodCse.post(`/shipments/${shipment.shipment_id}/allow-retry`, { json: {} })).status, 403);
    assert.equal((await hod.post(`/shipments/${shipment.shipment_id}/allow-retry`, { json: {} })).status, 200);
    assert.equal((await hod.post(`/shipments/${shipment.shipment_id}/allow-retry`, { json: {} })).status, 400);
  });
});

test('C1: re-sending an RFQ keeps the invite link valid', async () => {
  const { hod, faculty } = await roles();
  const email = `${unique('c1').toLowerCase()}@vendor.example`;
  const pr1 = await approvedPR(hod, faculty);
  let r = await hod.post(`/purchase-requests/${pr1}/rfq`, { json: { emails: [email], closes_at: iso(3) } });
  assert.equal(r.status, 200, r.message);
  const first = (await prisma.vendor.findFirst({ where: { email } })).invite_token;
  const pr2 = await approvedPR(hod, faculty);
  r = await hod.post(`/purchase-requests/${pr2}/rfq`, { json: { emails: [email], closes_at: iso(3) } });
  assert.equal(r.status, 200, r.message);
  const second = (await prisma.vendor.findFirst({ where: { email } })).invite_token;
  assert.equal(second, first, 'same link in both emails');
  r = await new Client().get(`/auth/vendor-invite/${first}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.open_rfqs, 2);
});

test('RFQ to a staff email is refused', async () => {
  const { hod, faculty } = await roles();
  const id = await approvedPR(hod, faculty);
  const r = await hod.post(`/purchase-requests/${id}/rfq`, { json: { emails: [USERS.accounts], closes_at: iso(3) } });
  assert.equal(r.status, 400);
});

test('C2: HOD closes a stuck request', async (t) => {
  const { hod, faculty, v1 } = await roles();
  const hodCse = await as('hodCse');
  const id = await approvedWithRfq(hod, faculty, [USERS.vendor1]);
  await quote(v1, id, 20);

  await t.test('needs a reason; other department refused', async () => {
    assert.equal((await hod.post(`/purchase-requests/${id}/cancel`, { json: {} })).status, 400);
    assert.equal((await hodCse.post(`/purchase-requests/${id}/cancel`, { json: { reason: 'x' } })).status, 403);
  });

  await t.test('cancel rejects open quotes and closes the RFQ', async () => {
    const r = await hod.post(`/purchase-requests/${id}/cancel`, { json: { reason: 'Faculty left the college' } });
    assert.equal(r.status, 200, r.message);
    const pr = await prisma.purchaseRequest.findUnique({ where: { request_id: id }, include: { quote_submissions: true } });
    assert.equal(pr.status, 'cancelled');
    assert.ok(pr.quote_submissions.every((q) => q.status === 'rejected'));
    assert.equal((await quote(v1, id, 21)).status, 400, 'vendor can no longer quote');
    assert.equal((await hod.post(`/purchase-requests/${id}/cancel`, { json: { reason: 'again' } })).status, 400);
  });

  await t.test('a pending request must be rejected, not cancelled', async () => {
    const pr = await raisePR(faculty);
    assert.equal((await hod.post(`/purchase-requests/${pr.request_id}/cancel`, { json: { reason: 'x' } })).status, 400);
  });
});

test('C3: orders stay with the department they were raised in', async () => {
  const ctx = await roles();
  const hodCse = await as('hodCse');
  const { wo } = await issuedWO(ctx);
  const facultyUser = await prisma.user.findUnique({ where: { email: USERS.facultyCsm } });
  await prisma.user.update({ where: { user_id: facultyUser.user_id }, data: { department: 'CSE' } });
  try {
    assert.equal((await ctx.hod.get(`/purchase-requests/${wo.request_id}`)).status, 200, 'CSM HOD keeps it');
    assert.equal((await hodCse.get(`/purchase-requests/${wo.request_id}`)).status, 403, 'CSE HOD does not get it');
    assert.equal((await hodCse.get(`/work-orders/${wo.wo_id}`)).status, 403);
    const { shipment, code } = await shipAndDispatch(ctx.v1, wo);
    assert.equal((await gateMatch(ctx.guard, shipment.shipment_id, code)).status, 200);
    const r = await reviewAll(ctx.hod, shipment.shipment_id);
    assert.equal(r.status, 200, r.message);
    const move = await prisma.stockMovement.findFirst({ where: { ref: shipment.shipment_number }, include: { inventory: true } });
    assert.equal(move.inventory.department, 'CSM(AIML)', 'stock goes to the request\'s department');
  } finally {
    await prisma.user.update({ where: { user_id: facultyUser.user_id }, data: { department: 'CSM(AIML)' } });
  }
});

test('D1 + D2: stock issue and history', async (t) => {
  const hod = await as('hodCsm');
  const hodCse = await as('hodCse');
  const faculty = await as('facultyCsm');
  const [p1] = await productIds(1);
  let r = await hod.post('/inventory', { json: { product_id: p1, quantity_available: 10, reason: 'Stock count' } });
  assert.equal(r.status, 200, r.message);
  const row = r.data;

  await t.test('issue lowers stock and is logged; never below zero', async () => {
    r = await hod.post(`/inventory/${row.inventory_id}/issue`, { json: { qty: 3, issued_to: 'Lab 2', reason: 'Practicals' } });
    assert.equal(r.status, 200, r.message);
    const left = r.data.quantity_available;
    r = await hod.post(`/inventory/${row.inventory_id}/issue`, { json: { qty: left + 1, issued_to: 'Lab 2' } });
    assert.equal(r.status, 400);
    const rs = await Promise.all(Array.from({ length: left + 3 }, () => hod.post(`/inventory/${row.inventory_id}/issue`, { json: { qty: 1, issued_to: 'Lab 9' } })));
    assert.equal(rs.filter((x) => x.status === 200).length, left, 'only what is in stock');
    assert.equal((await prisma.inventory.findUnique({ where: { inventory_id: row.inventory_id } })).quantity_available, 0);
  });

  await t.test('issue needs a recipient and a whole positive qty; own department only', async () => {
    assert.equal((await hod.post(`/inventory/${row.inventory_id}/issue`, { json: { qty: 1 } })).status, 400);
    assert.equal((await hod.post(`/inventory/${row.inventory_id}/issue`, { json: { qty: -1, issued_to: 'x' } })).status, 400);
    assert.equal((await faculty.post(`/inventory/${row.inventory_id}/issue`, { json: { qty: 1, issued_to: 'x' } })).status, 403);
    assert.equal((await hodCse.post(`/inventory/${row.inventory_id}/issue`, { json: { qty: 1, issued_to: 'x' } })).status, 403);
  });

  await t.test('manual quantity edit needs a reason and is logged', async () => {
    assert.equal((await hod.put(`/inventory/${row.inventory_id}`, { json: { quantity_available: 7 } })).status, 400);
    assert.equal((await hod.put(`/inventory/${row.inventory_id}`, { json: { quantity_available: 'abc', reason: 'x' } })).status, 400);
    r = await hod.put(`/inventory/${row.inventory_id}`, { json: { quantity_available: 7, reason: 'Recount' } });
    assert.equal(r.status, 200, r.message);
    r = await hod.put(`/inventory/${row.inventory_id}`, { json: { reorder_point: 2 } });
    assert.equal(r.status, 200, 'levels other than quantity need no reason');
    r = await faculty.get(`/inventory/${row.inventory_id}/movements`);
    assert.equal(r.status, 200);
    const kinds = r.data.movements.map((m) => m.kind);
    assert.ok(kinds.includes('issue') && kinds.includes('adjust'));
    const last = r.data.movements[0];
    assert.equal(last.change, 7);
    assert.equal(last.qty_after, 7);
    assert.equal(last.reason, 'Recount');
  });
});

test('self-approval is allowed but flagged (request, accountant, report)', async () => {
  const hod = await as('hodCsm');
  const acc = await as('accounts');
  const pr = await raisePR(hod);
  let r = await hod.put(`/purchase-requests/${pr.request_id}/approve`, { json: {} });
  assert.equal(r.status, 200);
  assert.match(r.message, /self-approved/);
  assert.equal((await hod.get(`/purchase-requests/${pr.request_id}`)).data.self_approved, true);
  assert.equal((await acc.get(`/purchase-requests/${pr.request_id}`)).data.self_approved, true);
  const other = await raisePR(await as('facultyCsm'));
  await hod.put(`/purchase-requests/${other.request_id}/approve`, { json: {} });
  assert.equal((await hod.get(`/purchase-requests/${other.request_id}`)).data.self_approved, false);
  const month = new Date().toISOString().slice(0, 7);
  r = await hod.get(`/reports/monthly?month=${month}`);
  assert.equal(r.status, 200, r.message);
  assert.ok(r.data.summary.self_approved >= 1);
  assert.ok(r.data.summary.self_approved_refs.includes(pr.pr_number));
});

test('My tasks per role', async () => {
  for (const key of ['hodCsm', 'admin', 'facultyCsm', 'vendor1', 'accounts', 'watchman']) {
    const c = await as(key);
    const r = await c.get('/tasks');
    assert.equal(r.status, 200, `${key}: ${r.message}`);
    assert.ok(Array.isArray(r.data.groups));
    for (const g of r.data.groups) assert.ok(g.count > 0 && g.items.length <= 5 && g.link);
  }
  const r = await (await as('facultyCsm')).get('/tasks');
  assert.ok(!JSON.stringify(r.body).includes('₹'), 'faculty tasks carry no amounts');
});
