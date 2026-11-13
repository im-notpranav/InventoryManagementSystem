// Faculty ("Department User") never see prices: not of quotes, products, work orders,
// invoices or payments. This filter runs on every API response and removes price fields
// (and documents that carry prices) when the signed-in user is faculty, so a new route
// cannot leak a price by accident. Other roles get the response unchanged.
const PRICE_KEYS = new Set([
  'unit_price', 'total_price', 'agreed_price', 'invoice_amount', 'billable_amount',
  'amount', 'paid_total', 'balance', 'total_value', 'committed', 'paid', 'cost', 'annual_cost',
  'payment_ref', 'payment_mode', 'payment_date',
]);
// Documents with prices on them, and lists of competing quotes / payments.
const DROP_KEYS = new Set(['quotation_file_url', 'invoice_url', 'quote_submissions', 'payments', 'quote_items']);

function scrub(value) {
  if (Array.isArray(value)) return value.map(scrub);
  if (value === null || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (PRICE_KEYS.has(k) || DROP_KEYS.has(k)) continue;
    out[k] = scrub(v);
  }
  return out;
}

function hidePricesForFaculty(req, res, next) {
  const json = res.json.bind(res);
  // req.user is set later by requireAuth, so decide when the response is sent.
  // The JSON round-trip turns Dates and Prisma Decimals into plain values first.
  res.json = (body) => json(req.user?.role === 'Department User' ? scrub(JSON.parse(JSON.stringify(body))) : body);
  next();
}

module.exports = { hidePricesForFaculty, scrubPrices: scrub };
