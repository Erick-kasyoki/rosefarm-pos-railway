// M-Pesa tests against a LOCAL fake of Safaricom's Daraja API (no internet, no real money).
//   DATABASE_URL=postgres://... node scripts/test-mpesa.mjs        (use an empty, throwaway database)
import http from 'node:http';
import assert from 'node:assert/strict';

const asked = { stk: [], query: [] };
let queryReply = { ResultCode: undefined, errorCode: '500.001.1001', errorMessage: 'The transaction is being processed' };
let n = 0;
const fake = http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const j = b ? JSON.parse(b) : {}, send = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith('/oauth/v1/generate')) {
      const ok = req.headers.authorization === 'Basic ' + Buffer.from('KEY:SECRET').toString('base64');
      return ok ? send({ access_token: 'tok123', expires_in: '3599' }) : send({ errorMessage: 'Bad credentials' }, 400);
    }
    if (req.headers.authorization !== 'Bearer tok123') return send({ errorMessage: 'Invalid Access Token' }, 401);
    if (req.url === '/mpesa/stkpush/v1/processrequest') { asked.stk.push(j); n++; return send({ MerchantRequestID: 'M' + n, CheckoutRequestID: 'ws_CO_' + n, ResponseCode: '0', ResponseDescription: 'Success', CustomerMessage: 'ok' }); }
    if (req.url === '/mpesa/stkpushquery/v1/query') { asked.query.push(j); return send(queryReply, queryReply.ResultCode === undefined ? 500 : 200); }
    send({}, 404);
  });
});
await new Promise(r => fake.listen(0, '127.0.0.1', r));

Object.assign(process.env, {
  SESSION_SECRET: 'test-secret-test-secret-test-secret-1234', ADMIN_PASSWORD: 'Adm1n-Test-Pass', SEED_SHOP: '1',
  MPESA_ENV: 'sandbox', MPESA_BASE_URL: `http://127.0.0.1:${fake.address().port}`, MPESA_CONSUMER_KEY: 'KEY', MPESA_CONSUMER_SECRET: 'SECRET',
  PUBLIC_URL: 'https://pos.example.com', MPESA_QUERY_AFTER: '0',
});
const { default: handler } = await import('../server/api.mjs');
const { callbackUrl } = await import('../server/lib/mpesa.mjs');
const { derive } = await import('../server/lib/session.mjs');

function client() {
  let cookie = '';
  return async (route, { method = 'GET', params = {}, body, xrw = true, raw } = {}) => {
    const qs = new URLSearchParams({ route, ...params }).toString();
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (xrw) headers['x-requested-with'] = 'XMLHttpRequest';
    if (body) headers['content-type'] = 'application/json';
    const res = await handler(new Request(`https://pos.example.com/api?${qs}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), { ip: '203.0.113.7' });
    const sc = res.headers.get('set-cookie'); if (sc) { const kv = sc.split(';')[0]; cookie = kv.endsWith('=') ? '' : kv; }
    return { status: res.status, data: await res.json() };
  };
}
let passed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ' + name); } catch (e) { console.error('FAIL  ' + name + '\n', e); process.exitCode = 1; } };
const admin = client(), cashier = client(), safaricom = client();
const K = derive('mpesa-callback');
const cb = (checkout, { code = 0, amount, receipt = 'SGL1AB2CD3', desc } = {}) => safaricom('pay_cb', { method: 'POST', params: { k: K }, xrw: false, body: { Body: { stkCallback: {
  MerchantRequestID: 'x', CheckoutRequestID: checkout, ResultCode: code, ResultDesc: desc || (code === 0 ? 'The service request is processed successfully.' : 'failed'),
  ...(code === 0 ? { CallbackMetadata: { Item: [{ Name: 'Amount', Value: amount }, { Name: 'MpesaReceiptNumber', Value: receipt }, { Name: 'TransactionDate', Value: 20261125083000 }, { Name: 'PhoneNumber', Value: 254708374149 }] } } : {}) } } } });

await admin('login', { method: 'POST', body: { username: 'admin', password: 'Adm1n-Test-Pass' } });
await admin('users', { method: 'POST', body: { username: 'till1', full_name: 'Till One', password: 'Tillpass-9981', role: 'cashier' } });
await cashier('login', { method: 'POST', body: { username: 'till1', password: 'Tillpass-9981' } });
const prods = (await admin('products')).data;
const eggs = prods.find(p => p.sku === 'EGG001'), oil = prods.find(p => p.sku === 'OIL003');   // 18 each / 340 each
const stock = async id => Number((await admin('products')).data.find(p => p.id === id).stock);
const cart = (id, qty) => ({ items: [{ product_id: id, qty }] });

await ok('settings report M-Pesa on, sandbox; no secrets leak', async () => {
  const s = (await cashier('me')).data.settings;
  assert.equal(s.mpesa_enabled, '1'); assert.equal(s.mpesa_env, 'sandbox');
  assert.ok(!JSON.stringify(s).includes('SECRET'));
});
await ok('callback URL is on the public domain and carries the secret token', async () => {
  assert.equal(callbackUrl(), `https://pos.example.com/api?route=pay_cb&k=${K}`);
});
await ok('cashier cannot just type in an M-Pesa sale; admin still can (manual fallback)', async () => {
  assert.equal((await cashier('sales', { method: 'POST', body: { ...cart(eggs.id, 1), payment_method: 'mpesa' } })).status, 403);
  assert.equal((await admin('sales', { method: 'POST', body: { ...cart(eggs.id, 1), payment_method: 'mpesa' } })).status, 201);
});
await ok('bad phone, empty cart and fractional totals are refused before anything is sent', async () => {
  assert.equal((await cashier('mpesa_pay', { method: 'POST', body: { ...cart(eggs.id, 2), phone: '12345' } })).status, 400);
  assert.equal((await cashier('mpesa_pay', { method: 'POST', body: { items: [], phone: '0708374149' } })).status, 400);
  const r = await cashier('mpesa_pay', { method: 'POST', body: { ...cart(eggs.id, 1), discount: 0.5, phone: '0708374149' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /whole shillings/);
  assert.equal(asked.stk.length, 0);
});
await ok('login needed for payments', async () => { assert.equal((await safaricom('mpesa_pay', { method: 'POST', body: {} })).status, 401); });

let pay1, before = await stock(eggs.id);
await ok('STK push is sent with the right amount, phone, callback and sandbox shortcode', async () => {
  const r = await cashier('mpesa_pay', { method: 'POST', body: { ...cart(eggs.id, 5), phone: '0708 374 149' } });
  assert.equal(r.status, 202); assert.equal(r.data.amount, 90); assert.equal(r.data.status, 'pending'); assert.equal(r.data.phone, '25470****149');
  pay1 = r.data.id;
  const s = asked.stk[0];
  assert.equal(s.Amount, 90); assert.equal(s.PartyA, '254708374149'); assert.equal(s.PhoneNumber, '254708374149'); assert.equal(s.BusinessShortCode, '174379');
  assert.equal(s.TransactionType, 'CustomerPayBillOnline'); assert.equal(s.CallBackURL, callbackUrl());
  assert.match(s.Timestamp, /^\d{14}$/);
  assert.equal(Buffer.from(s.Password, 'base64').toString(), '174379' + 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919' + s.Timestamp);
});
await ok('double-click does not send a second prompt', async () => {
  const r = await cashier('mpesa_pay', { method: 'POST', body: { ...cart(eggs.id, 5), phone: '0708374149' } });
  assert.equal(r.data.id, pay1); assert.equal(asked.stk.length, 1);
});
await ok('while pending: no sale yet, stock untouched', async () => {
  queryReply = { errorCode: '500.001.1001', errorMessage: 'still processing' };   // Safaricom: not answered yet
  const r = await cashier('mpesa_status', { params: { id: pay1 } });
  assert.equal(r.data.status, 'pending'); assert.equal(r.data.sale, null); assert.equal(await stock(eggs.id), before);
});
await ok('another cashier cannot read this payment', async () => {
  const other = client(); await admin('users', { method: 'POST', body: { username: 'till2', full_name: 'Till Two', password: 'Tillpass-7712', role: 'cashier' } });
  await other('login', { method: 'POST', body: { username: 'till2', password: 'Tillpass-7712' } });
  assert.equal((await other('mpesa_status', { params: { id: pay1 } })).status, 403);
});
await ok('callback with a wrong token is ignored', async () => {
  const bad = await safaricom('pay_cb', { method: 'POST', params: { k: 'nope' }, xrw: false, body: { Body: { stkCallback: { CheckoutRequestID: 'ws_CO_1', ResultCode: 0, CallbackMetadata: { Item: [{ Name: 'Amount', Value: 90 }] } } } } });
  assert.equal(bad.status, 200);
  assert.equal((await cashier('mpesa_status', { params: { id: pay1 } })).data.status, 'pending');
});
await ok('good callback: payment paid, sale recorded with the M-Pesa code, stock down', async () => {
  const r = await cb('ws_CO_1', { amount: 90 });
  assert.equal(r.status, 200); assert.equal(r.data.ResultCode, 0);
  const s = (await cashier('mpesa_status', { params: { id: pay1 } })).data;
  assert.equal(s.status, 'paid'); assert.equal(s.receipt, 'SGL1AB2CD3');
  assert.equal(s.sale.payment_method, 'mpesa'); assert.equal(s.sale.mpesa_receipt, 'SGL1AB2CD3'); assert.equal(Number(s.sale.total), 90); assert.equal(s.sale.cashier, 'Till One');
  assert.equal(await stock(eggs.id), before - 5);
});
await ok('replayed callback does not create a second sale', async () => {
  await cb('ws_CO_1', { amount: 90 });
  const sales = (await admin('sales', { params: { from: '2000-01-01', to: '2100-01-01' } })).data.filter(x => x.payment_method === 'mpesa');
  assert.equal(sales.length, 2);   // the admin's manual one + this one
  assert.equal(await stock(eggs.id), before - 5);
});
await ok('customer cancels the prompt: cancelled, no sale', async () => {
  const r = await cashier('mpesa_pay', { method: 'POST', body: { ...cart(eggs.id, 2), phone: '0708374149' } });
  const s0 = await stock(eggs.id);
  await cb('ws_CO_' + (asked.stk.length), { code: 1032 });
  const s = (await cashier('mpesa_status', { params: { id: r.data.id } })).data;
  assert.equal(s.status, 'cancelled'); assert.match(s.message, /cancelled/); assert.equal(s.sale, null); assert.equal(await stock(eggs.id), s0);
});
await ok('no callback arrives: we ask Safaricom and still settle', async () => {
  const r = await cashier('mpesa_pay', { method: 'POST', body: { ...cart(oil.id, 1), phone: '254708374149' } });
  queryReply = { ResultCode: '0', ResultDesc: 'The service request is processed successfully.', ResponseCode: '0' };
  const s = (await cashier('mpesa_status', { params: { id: r.data.id } })).data;
  assert.equal(s.status, 'paid'); assert.equal(Number(s.sale.total), 340); assert.equal(asked.query.at(-1).CheckoutRequestID, 'ws_CO_' + asked.stk.length);
  // the late callback fills in the M-Pesa code
  await cb('ws_CO_' + asked.stk.length, { amount: 340, receipt: 'SGL9ZZ9ZZ9' });
  assert.equal((await cashier('mpesa_status', { params: { id: r.data.id } })).data.sale.mpesa_receipt, 'SGL9ZZ9ZZ9');
});
await ok('customer timed out / wrong PIN reported through the query path', async () => {
  const r = await cashier('mpesa_pay', { method: 'POST', body: { ...cart(eggs.id, 1), phone: '0112345678' } });
  assert.equal(asked.stk.at(-1).PartyA, '254112345678');
  queryReply = { ResultCode: '1032', ResultDesc: 'Request cancelled by user' };
  assert.equal((await cashier('mpesa_status', { params: { id: r.data.id } })).data.status, 'cancelled');
});
await ok('amount paid differs from the sale: flagged for review, no sale', async () => {
  const r = await cashier('mpesa_pay', { method: 'POST', body: { ...cart(eggs.id, 3), phone: '0708374149' } });
  await cb('ws_CO_' + asked.stk.length, { amount: 10 });
  const s = (await cashier('mpesa_status', { params: { id: r.data.id } })).data;
  assert.equal(s.status, 'review'); assert.equal(s.sale, null);
});
await ok('paid but stock vanished meanwhile: flagged for review, nothing half-written', async () => {
  const left = await stock(eggs.id);
  const r = await cashier('mpesa_pay', { method: 'POST', body: { ...cart(eggs.id, 2), phone: '0722000111' } });
  await admin('stock_add', { method: 'POST', body: { product_id: eggs.id, qty: 1, cost: 1 } });
  await admin('sales', { method: 'POST', body: { ...cart(eggs.id, left + 1), payment_method: 'cash', amount_paid: 99999 } });   // sell everything
  await cb('ws_CO_' + asked.stk.length, { amount: 36 });
  const s = (await cashier('mpesa_status', { params: { id: r.data.id } })).data;
  assert.equal(s.status, 'review'); assert.match(s.message, /Insufficient stock/); assert.equal(s.sale, null); assert.equal(await stock(eggs.id), 0);
});
await ok('manager sees the M-Pesa list; cashier does not', async () => {
  const r = await admin('mpesa_payments');
  assert.equal(r.data.enabled, true); assert.ok(r.data.rows.length >= 6); assert.ok(r.data.rows.some(x => x.status === 'paid' && x.receipt_no));
  assert.equal((await cashier('mpesa_payments')).status, 403);
});
await ok('wrong Daraja credentials give a clear message and send nothing', async () => {
  const { resetToken } = await import('../server/lib/mpesa.mjs');
  process.env.MPESA_CONSUMER_SECRET = 'WRONG'; resetToken();
  const sent = asked.stk.length;
  const r = await cashier('mpesa_pay', { method: 'POST', body: { ...cart(oil.id, 1), phone: '0708374149' } });
  assert.equal(r.status, 502); assert.match(r.data.error, /refused the app credentials/); assert.equal(asked.stk.length, sent);
  process.env.MPESA_CONSUMER_SECRET = 'SECRET'; resetToken();
});
await ok('with no M-Pesa configuration the app falls back to manual M-Pesa entry for everyone', async () => {
  const keep = process.env.MPESA_CONSUMER_KEY; delete process.env.MPESA_CONSUMER_KEY;
  assert.equal((await cashier('me')).data.settings.mpesa_enabled, '0');
  const r = await cashier('mpesa_pay', { method: 'POST', body: { ...cart(oil.id, 1), phone: '0708374149' } });
  assert.equal(r.status, 503); assert.match(r.data.error, /MPESA_CONSUMER_KEY/);
  assert.equal((await cashier('sales', { method: 'POST', body: { ...cart(oil.id, 1), payment_method: 'mpesa' } })).status, 201);
  process.env.MPESA_CONSUMER_KEY = keep;
});
console.log(`\n${passed} M-Pesa checks passed`);
fake.close(); setTimeout(() => process.exit(process.exitCode || 0), 100);
