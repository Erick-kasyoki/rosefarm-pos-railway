// Safaricom Daraja client: M-Pesa Express (STK push). Sandbox by default.
//   Sandbox credentials: https://developer.safaricom.co.ke  > My Apps > create an app with "Lipa Na M-Pesa Sandbox".
import { derive } from './session.mjs';
import { ApiError, TZ } from './db.mjs';

const env = () => (process.env.MPESA_ENV || 'sandbox').toLowerCase() === 'production' ? 'production' : 'sandbox';
const baseUrl = () => (process.env.MPESA_BASE_URL || (env() === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke')).replace(/\/+$/, '');
// The public sandbox test shortcode and passkey, published in Safaricom's own docs (they work only in the sandbox).
const SANDBOX_SHORTCODE = '174379';
const SANDBOX_PASSKEY = 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919';

export function publicBase() {
  const u = process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : '');
  return u.replace(/\/+$/, '');
}
export function config() {
  const sandbox = env() === 'sandbox';
  return {
    env: env(),
    key: process.env.MPESA_CONSUMER_KEY || '',
    secret: process.env.MPESA_CONSUMER_SECRET || '',
    shortcode: process.env.MPESA_SHORTCODE || (sandbox ? SANDBOX_SHORTCODE : ''),
    passkey: process.env.MPESA_PASSKEY || (sandbox ? SANDBOX_PASSKEY : ''),
    // Paybill = CustomerPayBillOnline (default). For a Till number set MPESA_TXN_TYPE=CustomerBuyGoodsOnline.
    txnType: process.env.MPESA_TXN_TYPE || 'CustomerPayBillOnline',
    // Till numbers: the money goes to the till, the prompt is sent for the shortcode that owns it.
    partyB: process.env.MPESA_PARTY_B || process.env.MPESA_SHORTCODE || (sandbox ? SANDBOX_SHORTCODE : ''),
  };
}
export const enabled = () => { const c = config(); return !!(c.key && c.secret && c.shortcode && c.passkey && publicBase()); };
export function setupHint() {
  const c = config(), miss = [];
  if (!c.key) miss.push('MPESA_CONSUMER_KEY'); if (!c.secret) miss.push('MPESA_CONSUMER_SECRET');
  if (!c.shortcode) miss.push('MPESA_SHORTCODE'); if (!c.passkey) miss.push('MPESA_PASSKEY');
  if (!publicBase()) miss.push('PUBLIC_URL (your https:// web address)');
  return miss.length ? 'M-Pesa is not set up: add ' + miss.join(', ') + ' under Railway > your service > Variables.' : '';
}
export const callbackUrl = () => `${publicBase()}/api?route=pay_cb&k=${derive('mpesa-callback')}`;
export const callbackOk = k => { const a = Buffer.from(String(k || '')), b = Buffer.from(derive('mpesa-callback')); return a.length === b.length && Buffer.compare(a, b) === 0; };

/** 0712345678 / 0112345678 / +254712345678 / 254712345678 / 712345678  ->  254712345678, or null. */
export function normalizePhone(v) {
  let p = String(v ?? '').replace(/[\s\-()+]/g, '');
  if (/^0[17]\d{8}$/.test(p)) p = '254' + p.slice(1);
  else if (/^[17]\d{8}$/.test(p)) p = '254' + p;
  return /^254[17]\d{8}$/.test(p) ? p : null;
}
export const maskPhone = p => String(p || '').replace(/^(\d{5})\d{4}(\d{3})$/, '$1****$2');

function stamp() {   // yyyyMMddHHmmss in the shop's time zone
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const o = {}; for (const p of f.formatToParts(new Date())) o[p.type] = p.value;
  return `${o.year}${o.month}${o.day}${o.hour}${o.minute}${o.second}`;
}

async function call(path, init, what) {
  let res, text;
  try {
    res = await fetch(baseUrl() + path, { ...init, signal: AbortSignal.timeout(20000) });
    text = await res.text();
  } catch (e) {
    console.error('[mpesa]', what, 'network error:', e && e.message);
    throw new ApiError('Could not reach Safaricom right now. Please try again in a moment.', 502);
  }
  let data = {}; try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { ok: res.ok, status: res.status, data, text };
}

let tok = { v: '', exp: 0 };
export const resetToken = () => { tok = { v: '', exp: 0 }; };   // (used by tests)
async function token() {
  if (tok.v && Date.now() < tok.exp) return tok.v;
  const c = config();
  const r = await call('/oauth/v1/generate?grant_type=client_credentials',
    { headers: { Authorization: 'Basic ' + Buffer.from(`${c.key}:${c.secret}`).toString('base64') } }, 'token');
  if (!r.ok || !r.data.access_token) {
    console.error('[mpesa] token failed', r.status, r.text.slice(0, 200));
    throw new ApiError('Safaricom refused the app credentials. Check MPESA_CONSUMER_KEY and MPESA_CONSUMER_SECRET (and that MPESA_ENV matches them).', 502);
  }
  tok = { v: r.data.access_token, exp: Date.now() + Math.max(60, (parseInt(r.data.expires_in, 10) || 3599) - 120) * 1000 };
  return tok.v;
}
async function post(path, body, what) {
  const run = async () => call(path, { method: 'POST', headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, what);
  let r = await run();
  if (r.status === 401) { tok = { v: '', exp: 0 }; r = await run(); }   // token expired early: get a fresh one once
  return r;
}
const pw = (c, ts) => Buffer.from(c.shortcode + c.passkey + ts).toString('base64');

/** Send the PIN prompt to the customer's phone. amount must be a whole number of shillings. */
export async function stkPush({ phone, amount, reference, desc }) {
  const c = config(), ts = stamp();
  const r = await post('/mpesa/stkpush/v1/processrequest', {
    BusinessShortCode: c.shortcode, Password: pw(c, ts), Timestamp: ts, TransactionType: c.txnType,
    Amount: amount, PartyA: phone, PartyB: c.partyB, PhoneNumber: phone, CallBackURL: callbackUrl(),
    AccountReference: String(reference).slice(0, 12), TransactionDesc: String(desc).slice(0, 13),
  }, 'stkpush');
  if (!r.ok || String(r.data.ResponseCode) !== '0') {
    console.error('[mpesa] stkpush failed', r.status, r.text.slice(0, 300));
    throw new ApiError(`M-Pesa request was not accepted: ${r.data.errorMessage || r.data.ResponseDescription || 'unknown error'}`, 502);
  }
  return { checkoutRequestId: r.data.CheckoutRequestID, merchantRequestId: r.data.MerchantRequestID };
}

/** Ask Safaricom where a prompt stands. Returns { done, ok, code, desc }. */
export async function stkQuery(checkoutRequestId) {
  const c = config(), ts = stamp();
  const r = await post('/mpesa/stkpushquery/v1/query', { BusinessShortCode: c.shortcode, Password: pw(c, ts), Timestamp: ts, CheckoutRequestID: checkoutRequestId }, 'stkquery');
  // While the customer has not answered yet Safaricom replies with an error body: that just means "still pending".
  if (r.data.ResultCode === undefined || r.data.ResultCode === null || r.data.ResultCode === '') return { done: false };
  const code = parseInt(r.data.ResultCode, 10);
  return { done: true, ok: code === 0, code, desc: String(r.data.ResultDesc || '') };
}

/** Parse the callback Safaricom POSTs to us. */
export function parseCallback(body) {
  const cb = body && body.Body && body.Body.stkCallback;
  if (!cb || !cb.CheckoutRequestID) return null;
  const items = (cb.CallbackMetadata && cb.CallbackMetadata.Item) || [];
  const get = n => { const i = items.find(x => x.Name === n); return i ? i.Value : null; };
  const code = parseInt(cb.ResultCode, 10);
  return {
    checkoutRequestId: String(cb.CheckoutRequestID), ok: code === 0, code, desc: String(cb.ResultDesc || ''),
    amount: get('Amount'), receipt: get('MpesaReceiptNumber') ? String(get('MpesaReceiptNumber')) : null,
    phone: get('PhoneNumber') ? String(get('PhoneNumber')) : null,
  };
}
