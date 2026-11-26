// Shared helpers for the API tests (run through `npm test`, which sets API_URL and
// DATABASE_URL to the throwaway test database).
const assert = require('node:assert/strict');
const { PrismaClient } = require('@prisma/client');

const API = process.env.API_URL;
if (!API || !/_test/.test(process.env.DATABASE_URL || '')) {
  throw new Error('Run the tests with `npm test` (it sets up the throwaway test database)');
}

const prisma = new PrismaClient();
const PASSWORD = 'demo1234';

const USERS = {
  admin: 'admin@mlrit.ac.in',
  hodCsm: 'hod.csm@mlrit.ac.in',
  facultyCsm: 'faculty.csm@mlrit.ac.in',
  hodCse: 'hod.cse@mlrit.ac.in',
  facultyCse: 'faculty.cse@mlrit.ac.in',
  watchman: 'watchman@mlrit.ac.in',
  accounts: 'accounts@mlrit.ac.in',
  vendor1: 'vendor1@techsupply.com',
  vendor2: 'vendor2@officeworld.com',
  vendor3: 'vendor3@printmaster.com',
};

// A tiny but real PDF (starts with %PDF) and PNG, for upload fields.
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const FAKE_PDF = Buffer.from('<html><script>alert(1)</script></html>');

class Client {
  constructor(name = 'anon') {
    this.name = name;
    this.cookie = null;
    this.user = null;
  }

  async req(method, path, { json, form, background, csrf = true, headers = {} } = {}) {
    const h = { ...headers };
    if (csrf) h['X-Requested-With'] = 'XMLHttpRequest';
    if (background) h['X-Background'] = '1';
    if (this.cookie) h.Cookie = this.cookie;
    let body;
    if (form) {
      body = new FormData();
      for (const [k, v] of Object.entries(form)) {
        if (v == null) continue;
        if (Buffer.isBuffer(v)) {
          const photo = k.includes('photo');
          body.append(k, new Blob([v], { type: photo ? 'image/png' : 'application/pdf' }), photo ? 'photo.png' : 'doc.pdf');
        }
        else if (v && v.buffer && v.name) body.append(k, new Blob([v.buffer]), v.name);
        else body.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
      }
    } else if (json !== undefined) {
      h['Content-Type'] = 'application/json';
      body = typeof json === 'string' ? json : JSON.stringify(json);
    }
    const res = await fetch(API + path, { method, headers: h, body, redirect: 'manual' });
    const set = res.headers.getSetCookie?.() || [];
    for (const c of set) {
      const [pair] = c.split(';');
      const [k, ...rest] = pair.split('=');
      if (k.trim() === 'ps_sid') {
        const v = rest.join('=');
        this.cookie = v ? `ps_sid=${v}` : null;
        this.lastSetCookie = c;
      }
    }
    let data = null;
    const text = await res.text();
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, body: data, data: data?.data, message: data?.message, headers: res.headers };
  }

  get(p, o) { return this.req('GET', p, o); }
  post(p, o) { return this.req('POST', p, o); }
  put(p, o) { return this.req('PUT', p, o); }
  del(p, o) { return this.req('DELETE', p, o); }

  async login(email, password = PASSWORD) {
    const r = await this.post('/auth/login', { json: { email, password } });
    if (r.status === 200) this.user = r.data.user;
    return r;
  }
}

async function as(key) {
  const c = new Client(key);
  const r = await c.login(USERS[key] || key);
  assert.equal(r.status, 200, `login ${key}: ${r.message}`);
  return c;
}

const iso = (days) => new Date(Date.now() + days * 864e5).toISOString();
const isoDate = (days) => iso(days).slice(0, 10);

let seq = 0;
const unique = (p = 'T') => `${p}-${Date.now().toString(36)}-${(seq += 1)}`;

// ── Order-cycle step helpers ─────────────────────────────────
async function productIds(n = 2) {
  const rows = await prisma.product.findMany({ take: n, orderBy: { product_id: 'asc' }, select: { product_id: true } });
  return rows.map((r) => r.product_id);
}

async function vendorId(email) {
  const v = await prisma.vendor.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
  return v.vendor_id;
}

// Faculty raises a request; returns the request.
async function raisePR(faculty, items) {
  const ids = await productIds(2);
  const list = items || [{ product_id: ids[0], quantity: 4 }, { product_id: ids[1], quantity: 2 }];
  const r = await faculty.post('/purchase-requests', { form: { letter: PDF, items: list, required_date: isoDate(20) } });
  assert.equal(r.status, 201, `raise PR: ${r.message}`);
  return r.data;
}

// pending → approved → RFQ to the given vendor emails. Returns the request id.
async function approvedWithRfq(hod, faculty, vendorEmails = [USERS.vendor1, USERS.vendor2], items) {
  const pr = await raisePR(faculty, items);
  let r = await hod.put(`/purchase-requests/${pr.request_id}/approve`, { json: {} });
  assert.equal(r.status, 200, `approve: ${r.message}`);
  const ids = [];
  for (const e of vendorEmails) ids.push(await vendorId(e));
  r = await hod.post(`/purchase-requests/${pr.request_id}/rfq`, { json: { vendor_ids: ids, closes_at: iso(5) } });
  assert.equal(r.status, 200, `rfq: ${r.message}`);
  return pr.request_id;
}

async function quote(vendor, requestId, price = 100) {
  const pr = await prisma.purchaseRequest.findUnique({ where: { request_id: requestId }, include: { items: true } });
  const r = await vendor.post('/quotations/submit', {
    form: {
      quotation_file: PDF, request_id: requestId, expected_delivery: isoDate(10),
      items: pr.items.map((i) => ({ request_item_id: i.item_id, unit_price: price })),
    },
  });
  return r;
}

// Full path up to an issued work order. Returns { requestId, wo }.
async function issuedWO(ctx, items) {
  const requestId = await approvedWithRfq(ctx.hod, ctx.faculty, [USERS.vendor1, USERS.vendor2], items);
  let r = await quote(ctx.v1, requestId, 100);
  assert.equal(r.status, 200, `quote v1: ${r.message}`);
  const sub = r.data;
  r = await quote(ctx.v2, requestId, 120);
  assert.equal(r.status, 200, `quote v2: ${r.message}`);
  r = await ctx.hod.post(`/quotations/${sub.submission_id}/select`, { json: { terms: 'Net 30' } });
  assert.equal(r.status, 200, `select: ${r.message}`);
  return { requestId, wo: r.data };
}

// Vendor invoices (qty per request item) and dispatches. Returns { shipment, code }.
async function shipAndDispatch(vendor, wo, qtyFor = (item) => item.quantity) {
  const pr = await prisma.purchaseRequest.findUnique({ where: { request_id: wo.request_id }, include: { items: true } });
  let r = await vendor.post('/shipments', {
    form: {
      invoice_file: PDF, wo_id: wo.wo_id, invoice_number: unique('INV'),
      items: pr.items.map((i) => ({ request_item_id: i.item_id, qty: qtyFor(i) })),
    },
  });
  assert.equal(r.status, 201, `invoice: ${r.message}`);
  const shipment = r.data;
  r = await vendor.put(`/shipments/${shipment.shipment_id}/dispatch`, { json: { vehicle_number: 'TS09AB1234', expected_arrival: isoDate(0), num_packages: 3 } });
  assert.equal(r.status, 200, `dispatch: ${r.message}`);
  r = await vendor.get(`/shipments/${shipment.shipment_id}/gate-pass`);
  assert.equal(r.status, 200, `gate pass: ${r.message}`);
  return { shipment: { ...shipment, ...r.data }, code: r.data.gate_code };
}

async function gateMatch(guard, shipmentId, code) {
  return guard.post(`/gate-entry/${shipmentId}/check`, { form: { result: 'match', code, proof: 'code' } });
}

async function reviewAll(reviewer, shipmentId, acceptFor = (si) => si.qty_shipped, extra = {}) {
  const items = await prisma.shipmentItem.findMany({ where: { shipment_id: shipmentId } });
  return reviewer.post(`/shipments/${shipmentId}/review`, {
    json: { items: items.map((si) => ({ shipment_item_id: si.shipment_item_id, qty_accepted: acceptFor(si) })), ...extra },
  });
}

async function roles() {
  const [hod, faculty, v1, v2, guard, acc] = await Promise.all([
    as('hodCsm'), as('facultyCsm'), as('vendor1'), as('vendor2'), as('watchman'), as('accounts'),
  ]);
  return { hod, faculty, v1, v2, guard, acc };
}

module.exports = {
  assert, prisma, Client, as, USERS, PASSWORD, PDF, PNG, FAKE_PDF, iso, isoDate, unique,
  productIds, vendorId, raisePR, approvedWithRfq, quote, issuedWO, shipAndDispatch, gateMatch, reviewAll, roles,
};
