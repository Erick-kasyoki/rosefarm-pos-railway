// RoseFarm POS API handler (Web Request -> Response). server/server.mjs serves it at /api, e.g. /api?route=products
// This is a 1:1 port of the old PHP public/api/index.php: same routes, same JSON, same rules.
import bcrypt from 'bcryptjs';
import { ApiError, withDb, TZ } from './lib/db.mjs';
import { readSession, cookieFor } from './lib/session.mjs';
import * as mpesa from './lib/mpesa.mjs';
import { publish } from './lib/events.mjs';
import { makeExtra } from './extra.mjs';
import { SCHEMA_VERSION, SCHEMA_SQL, MIGRATE_SQL, SEED_SQL } from './lib/sql.mjs';


// ---------- small helpers ----------
const out = (data, status = 200) => ({ data, status });
const DEBUG = process.env.DEBUG === '1';

// PHP-style round(): halves go away from zero.
const round = (x, d = 0) => { const f = 10 ** d, v = Number(x) * f; return Math.sign(v) * Math.round(Math.abs(v) + 1e-9) / f; };
const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const num3 = v => round(num(v), 3);
const str = v => (v === null || v === undefined) ? '' : String(v);
const trim = v => str(v).trim();
const boolStr = v => (v === true || v === 1 || v === '1' || v === 'true' || v === 'on') ? 'true' : 'false';
const nul = v => { v = typeof v === 'string' ? v.trim() : v; return (v === '' || v === null || v === undefined) ? null : v; };
const ymd = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const isDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);

// Units that can be sold in fractions (1.25 kg, 0.5 L). Everything else (pc, tray, pack...) is sold whole.
const isDecimalUnit = u => u === 'kg' || u === 'L';
function cleanUnit(v) {
  const u = trim(v);
  if (u === '') return 'pc';
  if (u.length > 20) throw new ApiError('Unit is too long (max 20 characters)');
  return u.toLowerCase() === 'l' ? 'L' : (u.toLowerCase() === 'kg' ? 'kg' : u);
}

const WEAK_PASSWORDS = ['admin123', 'cashier123', 'password', 'password1', '12345678', '123456789', 'qwerty123', 'letmein123'];
function pwCheck(pw, username = '') {
  if (pw.length < 8) throw new ApiError('Password must be at least 8 characters');
  if (pw.length > 200) throw new ApiError('Password is too long');
  if (WEAK_PASSWORDS.includes(pw.toLowerCase()) || (username !== '' && pw.toLowerCase() === username.toLowerCase()))
    throw new ApiError('That password is too easy to guess. Choose a different one.');
}
function usernameCheck(un) {
  if (!/^[A-Za-z0-9._-]{3,50}$/.test(un)) throw new ApiError('Username must be 3-50 characters: letters, numbers, dot, dash or underscore');
}
const hash = pw => bcrypt.hashSync(pw, 10);
// A valid bcrypt hash used when the username does not exist, so response time does not reveal which usernames exist.
const DUMMY_HASH = '$2y$10$HEFeB7dpq9IEdPnfmFkssuceM/TILZ1VMVpFUceXbaujNWuFbIIrq';

const LOGGED = {
  'POST login': 'Signed in', 'POST logout': 'Signed out', 'POST change_password': 'Changed own password',
  'PUT settings': 'Updated settings', 'POST categories': 'Created category', 'PUT categories': 'Edited category',
  'DELETE categories': 'Deleted category', 'POST products': 'Created product', 'PUT products': 'Edited product',
  'DELETE products': 'Archived product', 'POST customers': 'Created customer', 'PUT customers': 'Edited customer',
  'DELETE customers': 'Deleted customer', 'POST sales': 'Recorded sale', 'POST void': 'Voided sale',
  'POST returns': 'Recorded sale return', 'POST customer_payment': 'Recorded customer payment',
  'POST customer_groups': 'Created customer group', 'PUT customer_groups': 'Edited customer group',
  'DELETE customer_groups': 'Deleted customer group', 'POST customer_group_assign': 'Updated customer group members',
  'POST sales_clear': 'Cleared sales', 'POST sales_import': 'Imported sales',
  'POST products_import': 'Imported products', 'POST products_clear': 'Cleared products',
  'POST categories_import': 'Imported categories', 'POST categories_clear': 'Cleared categories',
  'POST stock_clear': 'Cleared stock', 'POST stock_import': 'Imported stock',
  'POST suppliers': 'Created supplier', 'PUT suppliers': 'Edited supplier', 'DELETE suppliers': 'Deleted supplier',
  'POST stock_add': 'Received stock', 'POST stock_set': 'Adjusted stock', 'POST expenses': 'Recorded expense',
  'POST expense_save': 'Saved expense', 'PUT expense_save': 'Edited expense', 'PUT expense_decision': 'Reviewed expense',
  'POST expense_payment': 'Recorded expense payment', 'DELETE expense_payment': 'Deleted expense payment',
  'POST recurring_expenses': 'Created recurring expense', 'PUT recurring_expenses': 'Edited recurring expense',
  'DELETE recurring_expenses': 'Deleted recurring expense', 'POST recurring_run': 'Created recurring expenses',
  'POST purchases': 'Created purchase', 'PUT purchases': 'Edited purchase', 'DELETE purchases': 'Deleted purchase',
  'POST purchase_receive': 'Received purchase', 'POST purchase_returns': 'Returned purchase',
  'POST supplies': 'Created supply', 'PUT supplies': 'Edited supply', 'DELETE supplies': 'Deleted supply',
  'POST supply_categories': 'Created supply category', 'PUT supply_categories': 'Edited supply category',
  'DELETE supply_categories': 'Deleted supply category', 'POST supply_receive': 'Received supply',
  'POST supply_issue': 'Issued supply', 'POST supply_requests': 'Created supply request',
  'PUT supply_requests': 'Reviewed supply request', 'DELETE supply_requests': 'Deleted supply request',
  'PUT mpesa_payments': 'Edited M-Pesa payment', 'DELETE mpesa_payments': 'Deleted M-Pesa payment',
  'POST mpesa_refresh': 'Refreshed M-Pesa payment', 'POST users_status': 'Updated user status',
  'POST users_delete': 'Deleted user', 'POST users_import': 'Imported users', 'POST seed_shop': 'Loaded starter products',
  'POST users': 'Created user', 'PUT users': 'Edited user', 'DELETE users': 'Deleted user',
};

async function recordActivity(db, uid, method, routeName, id, body, data) {
  try {
    const action = LOGGED[`${method} ${routeName}`];
    if (!action) return;
    const bits = [];
    for (const key of ['receipt_no', 'return_no', 'batch_no'])
      if (data && data[key]) bits.push(String(data[key]));
    for (const key of ['name', 'sku', 'full_name', 'username', 'role', 'category', 'description', 'qty', 'amount', 'payment_method']) {
      const value = body[key];
      if (value !== undefined && value !== '' && key !== 'password') bits.push(`${key}: ${String(value).slice(0, 60)}`);
    }
    if (routeName === 'settings') bits.push('fields: ' + Object.keys(body).filter(key => key !== 'password').join(', '));
    if (data && data.total !== undefined) bits.push('total ' + data.total);
    if (data && data.refund !== undefined) bits.push('refund ' + data.refund);
    const dataId = data && Number.isInteger(Number(data.id)) ? Number(data.id) : 0;
    await db.q(
      'INSERT INTO activity_log (user_id, username, action, entity, entity_id, detail) VALUES (?, (SELECT username FROM users WHERE id = ?), ?, ?, ?, ?)',
      [uid || null, uid || null, action, routeName, dataId || id || null, bits.join(' · ').slice(0, 500)],
    );
  } catch (e) {
    console.error('[pos] activity log failed:', e && e.message);
  }
}

async function dupGuard(fn, msg) {
  try { return await fn(); } catch (e) { if (e && e.code === '23505') throw new ApiError(msg, 409); throw e; }
}

// ---------- first-run install / upgrade (replaces setup.php and bin/install.php) ----------
let ready = false;
async function ensureInstalled(db) {
  if (ready) return;
  await db.tx(async t => {
    await t.q('SELECT pg_advisory_xact_lock(727001)');   // two cold starts cannot install at the same time
    let fresh = false;
    if (!(await t.val("SELECT to_regclass('public.users')"))) { await t.raw(SCHEMA_SQL); fresh = true; }
    const v = await t.val("SELECT value FROM settings WHERE name = 'schema_version'");
    if (v !== SCHEMA_VERSION) {
      await t.raw(MIGRATE_SQL);
      await t.q("INSERT INTO settings (name, value) VALUES ('schema_version', ?) ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value", [SCHEMA_VERSION]);
    }
    if (fresh && process.env.SEED_SHOP === '1') await t.raw(SEED_SQL);
    // First admin: only when the system has none. An existing admin is never touched.
    if ((await t.val("SELECT COUNT(*) FROM users WHERE role = 'admin'")) === 0) {
      const user = trim(process.env.ADMIN_USERNAME) || 'admin';
      const pass = str(process.env.ADMIN_PASSWORD);
      if (!/^[A-Za-z0-9._-]{3,50}$/.test(user)) throw new ApiError('ADMIN_USERNAME must be 3-50 characters: letters, numbers, dot, dash or underscore.', 503);
      if (pass.length < 8) throw new ApiError('No administrator exists yet. In Railway > your service > Variables set ADMIN_PASSWORD (8+ characters) and optionally ADMIN_USERNAME, then redeploy and reload this page.', 503);
      await t.q("INSERT INTO users (username, full_name, password_hash, role) VALUES (?, 'Administrator', ?, 'admin') ON CONFLICT (username) DO UPDATE SET role = 'admin', active = TRUE, password_hash = EXCLUDED.password_hash", [user, hash(pass)]);
    }
  });
  ready = true;
}

// ---------- session / permission helpers ----------
async function me(c) {
  if (!c.sess.uid) return null;
  return await c.db.one('SELECT id, username, full_name, role FROM users WHERE id = ? AND active', [c.sess.uid]);
}
async function needLogin(c, allowPending = false) {
  const u = await me(c);
  if (!u) throw new ApiError('Please log in', 401);
  if (!allowPending && c.sess.mc) throw new ApiError('Please set a new password before continuing.', 403);
  return u;
}
const isManager = u => u.role === 'admin' || u.role === 'manager';
async function needManager(c) { const u = await needLogin(c); if (!isManager(u)) throw new ApiError('Manager access required', 403); return u; }
async function needAdmin(c) { const u = await needLogin(c); if (u.role !== 'admin') throw new ApiError('Admin access required', 403); return u; }
const cleanRole = v => (v === 'admin' || v === 'manager') ? v : 'cashier';
const userPayload = (c, u) => ({ id: u.id, username: u.username, full_name: u.full_name, role: u.role, must_change: !!c.sess.mc });

async function settings(db) {
  const o = {};
  for (const r of await db.all("SELECT name, value FROM settings WHERE name <> 'schema_version'")) o[r.name] = r.value;
  o.mpesa_enabled = mpesa.enabled() ? '1' : '0';   // read-only, comes from the server's configuration
  o.mpesa_env = mpesa.config().env;
  return o;
}

// ---------- login throttling ----------
async function attempts(db, kind, ip, name, minutes) {
  let sql = `SELECT COUNT(*) FROM login_attempts WHERE kind = ? AND ip = ? AND created_at > NOW() - INTERVAL '${parseInt(minutes, 10)} minutes'`;
  const p = [kind, ip];
  if (name !== null) { sql += ' AND username = ?'; p.push(name); }
  return await db.val(sql, p);
}
async function logAttempt(db, kind, ip, name = '') {
  await db.q('INSERT INTO login_attempts (ip, username, kind) VALUES (?,?,?)', [ip, name.toLowerCase().slice(0, 50), kind]);
  if (Math.random() < 0.05) await db.q("DELETE FROM login_attempts WHERE created_at < NOW() - INTERVAL '2 days'");
}

// ---------- handlers ----------
async function login(c) {
  const b = c.body, db = c.db;
  const name = trim(b.username), pw = str(b.password), ip = c.ip;
  // 5 wrong tries for the same account from one place, or 30 from one place, pauses logins for 15 minutes.
  if (await attempts(db, 'login', ip, name.toLowerCase(), 15) >= 5 || await attempts(db, 'login', ip, null, 15) >= 30)
    throw new ApiError('Too many failed attempts. Please wait 15 minutes and try again.', 429);
  const u = await db.one('SELECT * FROM users WHERE LOWER(username) = LOWER(?) ORDER BY (username = ?) DESC LIMIT 1', [name, name]);
  const ok = bcrypt.compareSync(pw, u ? u.password_hash : DUMMY_HASH) && u;
  if (!ok) { await logAttempt(db, 'login', ip, name); throw new ApiError('Invalid username or password', 401); }
  if (u.active !== true) throw new ApiError('Your account is waiting for an admin to activate it.', 403);
  await db.q("DELETE FROM login_attempts WHERE kind = 'login' AND ip = ? AND username = ?", [ip, name.toLowerCase()]);
  // Accounts still using a shipped/guessable password must choose a new one before doing anything else.
  const mc = WEAK_PASSWORDS.includes(pw.toLowerCase()) || pw.toLowerCase() === u.username.toLowerCase();
  c.sess = { uid: u.id, mc: mc ? 1 : 0 };
  return out({ user: userPayload(c, u), settings: await settings(db) });
}

async function changePassword(c) {
  const u = await needLogin(c, true), b = c.body, db = c.db;
  const cur = str(b.current_password), nw = str(b.new_password);
  if (await attempts(db, 'login', c.ip, u.username.toLowerCase(), 15) >= 5) throw new ApiError('Too many failed attempts. Please wait 15 minutes and try again.', 429);
  const row = await db.one('SELECT password_hash FROM users WHERE id = ?', [u.id]);
  if (!row || !bcrypt.compareSync(cur, row.password_hash)) { await logAttempt(db, 'login', c.ip, u.username); throw new ApiError('Your current password is not correct', 400); }
  if (nw === cur) throw new ApiError('The new password must be different from the current one');
  pwCheck(nw, u.username);
  await db.q('UPDATE users SET password_hash = ? WHERE id = ?', [hash(nw), u.id]);
  c.sess = { uid: u.id, mc: 0 };
  return out({ ok: true });
}

async function categoriesSave(c, m, id) {
  await needManager(c);
  const name = trim(c.body.name);
  if (name === '') throw new ApiError('Name is required');
  await dupGuard(() => m === 'POST' ? c.db.q('INSERT INTO categories (name) VALUES (?)', [name]) : c.db.q('UPDATE categories SET name = ? WHERE id = ?', [name, id]), 'Category already exists');
  return out({ ok: true });
}

function productFields(b) {
  const name = trim(b.name), sku = trim(b.sku);
  if (name === '' || sku === '') throw new ApiError('SKU and name are required');
  const price = num(b.price), cost = num(b.cost);
  if (price < 0 || cost < 0) throw new ApiError('Price and cost cannot be negative');
  const unit = cleanUnit(b.unit ?? 'pc');
  let stock = num3(b.stock ?? 0), rl = num3(b.reorder_level ?? 5);
  if (!isDecimalUnit(unit)) { stock = round(stock); rl = round(rl); }   // whole units only
  return [sku, nul(b.barcode), name, nul(b.category_id), nul(b.supplier_id), unit, price, cost, stock, rl, boolStr(b.active ?? true)];
}

async function getSale(db, id) {
  const s = await db.one(`SELECT s.*, u.full_name AS cashier, c.name AS customer_name
            FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id WHERE s.id = ?`, [id]);
  if (!s) throw new ApiError('Sale not found', 404);
  s.items = await db.all('SELECT id, name, qty::float AS qty, unit, price, line_total, returned_qty::float AS returned_qty FROM sale_items WHERE sale_id = ? ORDER BY id', [id]);
  s.returns = await db.all('SELECT r.id, r.return_no, r.total::float AS total, r.refund_method, r.reason, r.created_at, u.full_name AS returned_by FROM sale_returns r LEFT JOIN users u ON u.id = r.user_id WHERE r.sale_id = ? ORDER BY r.id', [id]);
  s.returned_total = round(s.returns.reduce((a, r) => a + r.total, 0), 2);
  return s;
}

/** Validates the cart, takes the stock and writes the sale. Must run inside a transaction (t).
 *  opts.dry: only work out the total (nothing is written).  opts.mpesa: { receipt, phone, amount } for a confirmed M-Pesa payment. */
async function sellInTx(t, u, b, opts = {}) {
  const raw = Array.isArray(b.items) ? b.items : [];
  if (!raw.length) throw new ApiError('Cart is empty');
  const pm = opts.pm ?? b.payment_method ?? 'cash';
  if (!['cash', 'card', 'mpesa', 'credit'].includes(pm)) throw new ApiError('Invalid payment method');

  // Merge repeated products. An item may carry a quantity or (for kg / L items) an amount of money,
  // e.g. "KES 100 of cooking oil"; the quantity is then worked out from the stored price.
  const merged = new Map();
  for (const it of raw) {
    const pid = parseInt(it?.product_id, 10) || 0;
    if (pid < 1) throw new ApiError('Invalid cart item');
    if (!merged.has(pid)) merged.set(pid, []);
    merged.get(pid).push(it);
  }
  const pids = [...merged.keys()].sort((a, z) => a - z);   // consistent lock order avoids deadlocks

  {
    let subtotal = 0; const lines = [];
    for (const pid of pids) {
      const p = await t.one('SELECT id, name, unit, price, cost, stock::float AS stock FROM products WHERE id = ? AND active FOR UPDATE', [pid]);
      if (!p) throw new ApiError(`Product #${pid} not found or inactive`);
      const dec = isDecimalUnit(p.unit), price = num(p.price);
      let qty = 0, line = 0;
      for (const it of merged.get(pid)) {
        if (dec && it.amount !== undefined && num(it.amount) > 0 && price > 0) {
          const amt = round(num(it.amount), 2), q1 = round(amt / price, 3);
          if (q1 <= 0) throw new ApiError(`Amount is too small for ${p.name}`);
          qty += q1; line += amt;
        } else {
          const q1 = num3(it.qty ?? 0);
          if (q1 <= 0) throw new ApiError(`Invalid quantity for ${p.name}`);
          if (!dec && Math.abs(q1 - Math.round(q1)) > 1e-9) throw new ApiError(`${p.name} is sold in whole ${p.unit} only`);
          qty += q1; line += round(price * q1, 2);
        }
      }
      qty = round(qty, 3); line = round(line, 2);
      if (qty <= 0) throw new ApiError(`Invalid quantity for ${p.name}`);
      if (p.stock + 1e-9 < qty) {
        const left = String(parseFloat(p.stock.toFixed(3)));
        throw new ApiError(`Insufficient stock for ${p.name} (only ${left} ${p.unit} left)`, 409);
      }
      subtotal += line;
      lines.push([p, qty, line]);
    }
    subtotal = round(subtotal, 2);
    const discount = Math.max(0, Math.min(num(b.discount), subtotal));
    const rate = num((await settings(t)).tax_rate ?? 0);
    const tax = round((subtotal - discount) * rate / 100, 2);
    const total = round(subtotal - discount + tax, 2);
    if (opts.dry) return { total };
    if (opts.mpesa && Math.abs(total - num(opts.mpesa.amount)) > 0.004) throw new ApiError(`The total is now ${total.toFixed(2)} but ${num(opts.mpesa.amount).toFixed(2)} was paid (prices changed while waiting)`, 409);
    let paid, due = 0;
    if (pm === 'credit') {   // sold on credit: the customer owes the rest (an optional deposit may be paid now)
      if (!nul(b.customer_id)) throw new ApiError('Choose a customer for a credit sale');
      paid = Math.min(Math.max(0, num(b.amount_paid)), total); due = round(total - paid, 2);
    } else paid = pm === 'cash' ? num(b.amount_paid) : total;
    if (pm !== 'credit' && paid + 0.001 < total) throw new ApiError('Amount paid is less than the total');
    const change = pm === 'credit' ? 0 : round(paid - total, 2);

    const seq = await t.val("SELECT nextval('receipt_seq')");
    const receipt = 'RC' + String(seq).padStart(6, '0');
    const id = await t.val(`INSERT INTO sales (receipt_no, user_id, customer_id, subtotal, discount, tax, total, payment_method, amount_paid, change_due, mpesa_receipt, mpesa_phone, amount_due)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`,
      [receipt, u.id, nul(b.customer_id), subtotal, discount, tax, total, pm, paid, change, opts.mpesa?.receipt ?? null, opts.mpesa?.phone ?? null, due]);
    for (const [p, qty, line] of lines) {
      await t.q('INSERT INTO sale_items (sale_id, product_id, name, unit, qty, price, cost, line_total) VALUES (?,?,?,?,?,?,?,?)',
        [id, p.id, p.name, p.unit, qty, p.price, p.cost, line]);
      await t.q('UPDATE products SET stock = stock - ? WHERE id = ?', [qty, p.id]);
    }
    return id;
  }
}

async function createSale(c, u) {
  const b = c.body;
  // With M-Pesa connected, cashiers must use the prompt so the payment is confirmed by Safaricom, not typed in.
  if ((b.payment_method ?? 'cash') === 'mpesa' && mpesa.enabled() && u.role === 'cashier')
    throw new ApiError('Use "Send M-Pesa request" so the payment is confirmed by M-Pesa. A manager can record an M-Pesa sale manually if the network is down.', 403);
  const sid = await c.db.tx(t => sellInTx(t, u, b));
  return out(await getSale(c.db, sid), 201);
}

// ---------- M-Pesa (Daraja STK push) ----------
const lastAsk = new Map();   // payment id -> when we last asked Safaricom (keeps us under their rate limit)

async function mpesaPay(c, u) {
  const b = c.body, db = c.db;
  if (!mpesa.enabled()) throw new ApiError(mpesa.setupHint(), 503);
  const phone = mpesa.normalizePhone(b.phone);
  if (!phone) throw new ApiError("Enter the customer's Safaricom number, e.g. 0712 345 678");
  const cart = { items: b.items, discount: b.discount, customer_id: nul(b.customer_id) };
  const { total } = await db.tx(t => sellInTx(t, u, cart, { dry: true, pm: 'mpesa' }));   // validates stock and prices
  const whole = Math.floor(total + 0.004);
  if (Math.abs(total - Math.round(total)) > 0.004)
    throw new ApiError(`The total is ${total.toFixed(2)}, but M-Pesa only takes whole shillings. Add a discount of ${(total - whole).toFixed(2)} to make it ${whole}.`);
  const amount = Math.round(total);
  if (amount < 1) throw new ApiError('The total must be at least 1 shilling to send an M-Pesa request');
  // Double-click guard: the same cashier asking the same phone again within 20 seconds gets the same prompt back.
  const dup = await db.one("SELECT id FROM mpesa_payments WHERE user_id = ? AND phone = ? AND amount = ? AND status = 'pending' AND created_at > NOW() - INTERVAL '20 seconds' ORDER BY id DESC LIMIT 1", [u.id, phone, amount]);
  if (dup) return out({ id: dup.id, status: 'pending', amount, phone: mpesa.maskPhone(phone) }, 202);
  const sent = await mpesa.stkPush({ phone, amount, reference: (await settings(db)).store_name || 'POS', desc: 'Payment' });
  const id = await db.val('INSERT INTO mpesa_payments (checkout_request_id, merchant_request_id, phone, amount, payload, user_id) VALUES (?,?,?,?,?,?) RETURNING id',
    [sent.checkoutRequestId, sent.merchantRequestId, phone, amount, JSON.stringify(cart), u.id]);
  return out({ id, status: 'pending', amount, phone: mpesa.maskPhone(phone) }, 202);
}

/** Apply the outcome of a prompt (from Safaricom's callback or from asking them). Safe to call twice: it only acts on 'pending'. */
async function settlePayment(db, r) {
  const p = await db.tx(async t => {
    const p = await t.one('SELECT * FROM mpesa_payments WHERE checkout_request_id = ? FOR UPDATE', [r.checkoutRequestId]);
    if (!p) return null;
    if (p.status === 'paid' && r.ok && r.receipt && !p.mpesa_receipt) {   // the callback arrived after we had already confirmed by asking
      await t.q('UPDATE mpesa_payments SET mpesa_receipt = ? WHERE id = ?', [r.receipt, p.id]);
      if (p.sale_id) await t.q('UPDATE sales SET mpesa_receipt = ? WHERE id = ?', [r.receipt, p.sale_id]);
      return { ...p, mpesa_receipt: r.receipt, changed: false };
    }
    if (p.status !== 'pending') return { ...p, changed: false };
    const done = (status, desc, sale = null) => t.q('UPDATE mpesa_payments SET status = ?, result_desc = ?, mpesa_receipt = ?, sale_id = ?, updated_at = NOW() WHERE id = ?',
      [status, String(desc || '').slice(0, 255), r.receipt || null, sale, p.id]);
    if (!r.ok) {
      const why = { 1032: 'The customer cancelled the M-Pesa request.', 1: 'The customer has insufficient M-Pesa balance.', 2001: 'The customer entered a wrong M-Pesa PIN.', 1037: 'The customer did not respond in time.' }[r.code] || r.desc || 'The payment was not completed.';
      await done(r.code === 1032 ? 'cancelled' : 'failed', why);
      return { ...p, status: r.code === 1032 ? 'cancelled' : 'failed', result_desc: why, changed: true };
    }
    if (r.amount != null && Math.round(num(r.amount)) !== Math.round(num(p.amount))) {
      const why = `Customer paid ${num(r.amount)} but the sale was ${num(p.amount)}. Check with the customer.`;
      await done('review', why); return { ...p, status: 'review', result_desc: why, changed: true };
    }
    await t.q('SAVEPOINT sp');
    try {
      const sid = await sellInTx(t, { id: p.user_id }, p.payload, { pm: 'mpesa', mpesa: { receipt: r.receipt, phone: p.phone, amount: p.amount } });
      await t.q('RELEASE SAVEPOINT sp');
      await done('paid', 'Paid', sid);
      return { ...p, status: 'paid', sale_id: sid, mpesa_receipt: r.receipt, changed: true };
    } catch (e) {
      await t.q('ROLLBACK TO SAVEPOINT sp');
      if (!(e instanceof ApiError)) console.error('[pos] settle error', e && e.message);
      const why = 'Money was received but the sale could not be recorded: ' + (e instanceof ApiError ? e.message : 'server error') + '. Record the sale manually.';
      await done('review', why); return { ...p, status: 'review', result_desc: why, changed: true };
    }
  });
  if (p && p.changed) { await publish(db, 'mpesa', { id: p.id, status: p.status }); if (p.status === 'paid') await publish(db, 'change', { r: 'sales' }); }
  return p;
}

async function mpesaStatus(c, u, id) {
  const db = c.db;
  let p = await db.one('SELECT *, EXTRACT(EPOCH FROM (NOW() - created_at))::int AS age FROM mpesa_payments WHERE id = ?', [id]);
  if (!p) throw new ApiError('Payment not found', 404);
  if (p.user_id !== u.id && !isManager(u)) throw new ApiError('Not allowed', 403);
  if (p.status === 'pending' && mpesa.enabled()) {
    // The callback normally settles it within seconds. If it has not, ask Safaricom ourselves (at most every 7 s).
    if (p.age >= (parseInt(process.env.MPESA_QUERY_AFTER ?? '10', 10) || 0) && Date.now() - (lastAsk.get(p.id) || 0) >= 7000) {
      lastAsk.set(p.id, Date.now());
      try {
        const q = await mpesa.stkQuery(p.checkout_request_id);
        if (q.done) p = await settlePayment(db, { checkoutRequestId: p.checkout_request_id, ok: q.ok, code: q.code, desc: q.desc, amount: null, receipt: null }) || p;
      } catch (e) { console.error('[pos] mpesa query failed:', e && e.message); }
    }
    if (p.status === 'pending' && p.age > 600)
      p = await settlePayment(db, { checkoutRequestId: p.checkout_request_id, ok: false, code: 1037, desc: 'No response from M-Pesa', amount: null, receipt: null }) || p;
  }
  if (lastAsk.size > 500) lastAsk.clear();
  return out({ id: p.id, status: p.status, amount: num(p.amount), message: p.result_desc, receipt: p.mpesa_receipt, sale: p.sale_id ? await getSale(db, p.sale_id) : null });
}

async function mpesaCallback(c) {
  if (!mpesa.callbackOk(c.query.get('k'))) { console.error('[pos] mpesa callback with a bad token ignored'); return out({ ResultCode: 0, ResultDesc: 'Accepted' }); }
  const r = mpesa.parseCallback(c.body);
  if (r) { try { await settlePayment(c.db, r); } catch (e) { console.error('[pos] mpesa callback error:', e && e.message); } }
  return out({ ResultCode: 0, ResultDesc: 'Accepted' });   // always acknowledge, so Safaricom does not keep retrying
}

async function voidSale(c, id) {
  await c.db.tx(async t => {
    const s = await t.one('SELECT status FROM sales WHERE id = ? FOR UPDATE', [id]);
    if (!s) throw new ApiError('Sale not found', 404);
    if (s.status === 'voided') throw new ApiError('Sale is already voided');
    for (const it of await t.all('SELECT product_id, (qty - returned_qty) AS qty FROM sale_items WHERE sale_id = ?', [id]))
      if (it.product_id) await t.q('UPDATE products SET stock = stock + ? WHERE id = ?', [it.qty, it.product_id]);
    await t.q("UPDATE sales SET status = 'voided', amount_due = 0 WHERE id = ?", [id]);
  });
  return out(await getSale(c.db, id));
}

async function dashboardReport(c) {
  const db = c.db;
  const sum = async cond => {
    const r = await db.one(`SELECT COALESCE(SUM(total),0) AS total, COUNT(*) AS count FROM sales WHERE status='completed' AND ${cond}`);
    return { total: num(r.total), count: r.count };
  };
  const profit = num(await db.val(`SELECT COALESCE(SUM(si.line_total - si.cost * si.qty),0) FROM sale_items si JOIN sales s ON s.id = si.sale_id
                        WHERE s.status='completed' AND s.created_at::date = CURRENT_DATE`));
  const expToday = num(await db.val('SELECT COALESCE(SUM(amount),0) FROM expenses WHERE status = \'approved\' AND expense_date = CURRENT_DATE'));
  return out({
    counts: await db.one(`SELECT (SELECT COUNT(*) FROM customers)::int AS customers, (SELECT COUNT(*) FROM suppliers)::int AS suppliers,
                              (SELECT COUNT(*) FROM products WHERE active)::int AS products,
                              (SELECT COUNT(*) FROM products WHERE active AND stock > 0)::int AS in_stock,
                              (SELECT COUNT(*) FROM products WHERE active AND stock > 0 AND stock <= reorder_level)::int AS low,
                              (SELECT COUNT(*) FROM products WHERE active AND stock <= 0)::int AS out`),
    expenses_today: expToday,
    net_profit_today: round(profit - expToday, 2),
    today: await sum('created_at::date = CURRENT_DATE'),
    week: await sum("created_at >= date_trunc('week', NOW())"),
    month: await sum("created_at >= date_trunc('month', NOW())"),
    profit_today: profit,
    daily: await db.all(`SELECT to_char(d, 'Dy DD') AS label, COALESCE(SUM(s.total),0)::float AS total
                      FROM generate_series(CURRENT_DATE - 6, CURRENT_DATE, '1 day') d
                      LEFT JOIN sales s ON s.created_at::date = d::date AND s.status='completed'
                      GROUP BY d ORDER BY d`),
    top: await db.all(`SELECT si.name, MAX(si.unit) AS unit, SUM(si.qty)::float AS qty, SUM(si.line_total)::float AS revenue
                    FROM sale_items si JOIN sales s ON s.id = si.sale_id
                    WHERE s.status='completed' AND s.created_at >= NOW() - INTERVAL '30 days'
                    GROUP BY si.name ORDER BY qty DESC LIMIT 5`),
    low_stock: await db.all('SELECT id, name, sku, unit, stock::float AS stock, reorder_level::float AS reorder_level FROM products WHERE active AND stock <= reorder_level ORDER BY stock LIMIT 20'),
    by_payment: await db.all(`SELECT payment_method, COUNT(*)::int AS count, SUM(total)::float AS total FROM sales
                           WHERE status='completed' AND created_at::date = CURRENT_DATE GROUP BY payment_method`),
  });
}

async function stockAdd(c, u) {
  const b = c.body, pid = parseInt(b.product_id, 10) || 0, qty = num3(b.qty ?? 0);
  if (qty <= 0) throw new ApiError('Enter a quantity greater than zero');
  await c.db.tx(async t => {
    const p = await t.one('SELECT p.id, p.name, p.unit, p.cost, p.supplier_id, sp.name AS supplier FROM products p LEFT JOIN suppliers sp ON sp.id = p.supplier_id WHERE p.id = ? FOR UPDATE OF p', [pid]);
    if (!p) throw new ApiError('Product not found', 404);
    if (!isDecimalUnit(p.unit) && Math.abs(qty - Math.round(qty)) > 1e-9) throw new ApiError(`${p.name} is counted in whole ${p.unit} only`);
    let cost = round(num(b.cost ?? 0), 2);
    if (cost < 0) throw new ApiError('Cost cannot be negative');
    if (cost > 0) await t.q('UPDATE products SET stock = stock + ?, cost = ? WHERE id = ?', [qty, cost, pid]);   // latest buying price becomes the cost
    else { await t.q('UPDATE products SET stock = stock + ? WHERE id = ?', [qty, pid]); cost = num(p.cost); }
    await t.q('INSERT INTO stock_receipts (product_id, product_name, qty, cost, supplier_id, supplier_name, note, user_id) VALUES (?,?,?,?,?,?,?,?)',
      [pid, p.name, qty, cost, p.supplier_id, p.supplier, trim(b.note).slice(0, 255) || null, u.id]);
  });
  return out({ ok: true, stock: num(await c.db.val('SELECT stock FROM products WHERE id = ?', [pid])) }, 201);
}

// Searches (almost) everything the signed-in user is allowed to see. Plain substring match, case-insensitive.
async function searchAll(c, u) {
  const db = c.db, t = trim(c.query.get('q')).toLowerCase();
  if (t === '') return out([]);
  const mgr = isManager(u), adm = u.role === 'admin';
  const m = cols => '(' + cols.map(col => `POSITION(? IN LOWER(COALESCE(${col}::text,''))) > 0`).join(' OR ') + ')';
  const ps = n => Array(n).fill(t);
  const r = {};
  r.products = (await db.all(`SELECT p.id, p.name, p.sku, p.unit, p.price, p.stock::float AS stock, c.name AS category FROM products p LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN suppliers sp ON sp.id = p.supplier_id
           WHERE p.active AND ${m(['p.name', 'p.sku', 'p.barcode', 'c.name', 'sp.name'])} ORDER BY p.name LIMIT 6`, ps(5)));
  r.customers = await db.all(`SELECT id, name, phone, address FROM customers WHERE ${m(['name', 'phone', 'email', 'address'])} ORDER BY name LIMIT 5`, ps(4));
  const sp = ps(5); let sw = '';
  if (!mgr) { sw = ' AND s.user_id = ?'; sp.push(u.id); }
  r.sales = await db.all(`SELECT s.id, s.receipt_no, s.total, s.status, s.payment_method, s.created_at, cu.name AS customer FROM sales s JOIN users us ON us.id = s.user_id LEFT JOIN customers cu ON cu.id = s.customer_id
           WHERE ${m(['s.receipt_no', 'cu.name', 'us.full_name', 's.payment_method', 's.total'])}${sw} ORDER BY s.id DESC LIMIT 6`, sp);
  if (mgr) {
    r.suppliers = await db.all(`SELECT id, name, phone FROM suppliers WHERE ${m(['name', 'phone', 'email', 'address'])} ORDER BY name LIMIT 5`, ps(4));
    r.categories = await db.all(`SELECT id, name FROM categories WHERE ${m(['name'])} ORDER BY name LIMIT 4`, ps(1));
    r.expenses = await db.all(`SELECT id, expense_date::text AS expense_date, category, description, amount::float AS amount FROM expenses WHERE ${m(['description', 'category', 'amount', 'expense_date', 'payment_method'])} ORDER BY expense_date DESC LIMIT 6`, ps(5));
    r.deliveries = await db.all(`SELECT id, created_at, product_name, qty::float AS qty, supplier_name FROM stock_receipts WHERE ${m(['product_name', 'supplier_name', 'note'])} ORDER BY id DESC LIMIT 5`, ps(3));
  }
  if (adm) r.users = await db.all(`SELECT id, username, full_name, role FROM users WHERE ${m(['username', 'full_name', 'role'])} ORDER BY username LIMIT 5`, ps(3));
  return out(r);
}

function dateRange(c, defaults = true) {
  let from = c.query.get('from') || '', to = c.query.get('to') || '';
  if (!isDate(from)) from = defaults ? ymd().slice(0, 8) + '01' : null;
  if (!isDate(to)) to = defaults ? ymd() : null;
  return [from, to];
}

function expenseFields(b) {
  const cat = trim(b.category); if (cat === '') throw new ApiError('Category is required');
  const amt = round(num(b.amount ?? 0), 2); if (amt <= 0) throw new ApiError('Amount must be greater than zero');
  const pm = b.payment_method ?? 'cash'; if (!['cash', 'bank', 'mpesa'].includes(pm)) throw new ApiError('Invalid payment method');
  let date = b.expense_date ?? ''; if (!isDate(String(date))) date = ymd();
  return [date, cat.slice(0, 60), trim(b.description).slice(0, 255), amt, pm];
}

async function rpt(c) {
  const db = c.db, type = c.query.get('type') || '';
  const [from, to] = dateRange(c);
  const sd = "s.status = 'completed' AND s.created_at >= ?::date AND s.created_at < (?::date + 1)";
  const rg = [from, to];
  const exp = async () => num(await db.val('SELECT COALESCE(SUM(amount),0) FROM expenses WHERE status = \'approved\' AND expense_date BETWEEN ?::date AND ?::date', rg));

  switch (type) {
    case 'sales': {
      const rows = await db.all(`SELECT s.id, s.receipt_no, s.created_at, u.full_name AS cashier, c.name AS customer_name, s.subtotal::float AS subtotal, s.discount::float AS discount,
                              s.tax::float AS tax, s.total::float AS total, s.payment_method, s.status
                       FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id
                       WHERE s.created_at >= ?::date AND s.created_at < (?::date + 1) ORDER BY s.id DESC LIMIT 3000`, rg);
      const sum = await db.one(`SELECT COUNT(*)::int AS count, COALESCE(SUM(subtotal),0)::float AS subtotal, COALESCE(SUM(discount),0)::float AS discount,
                             COALESCE(SUM(tax),0)::float AS tax, COALESCE(SUM(total),0)::float AS total FROM sales s WHERE ${sd}`, rg);
      const voided = await db.val("SELECT COUNT(*) FROM sales s WHERE s.status = 'voided' AND s.created_at >= ?::date AND s.created_at < (?::date + 1)", rg);
      const by = await db.all(`SELECT payment_method, COUNT(*)::int AS count, SUM(total)::float AS total FROM sales s WHERE ${sd} GROUP BY payment_method ORDER BY total DESC`, rg);
      return out({ from, to, rows, summary: { ...sum, voided }, by_payment: by });
    }
    case 'stock': {
      const rows = await db.all(`SELECT p.sku, p.name, COALESCE(c.name,'') AS category, p.unit, p.stock::float AS stock, p.reorder_level::float AS reorder_level,
                              p.cost::float AS cost, p.price::float AS price, (p.stock * p.cost)::float AS stock_value, (p.stock * p.price)::float AS retail_value,
                              CASE WHEN p.stock <= 0 THEN 'Out of stock' WHEN p.stock <= p.reorder_level THEN 'Low stock' ELSE 'In stock' END AS status
                       FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.active ORDER BY p.name`);
      const t = { items: rows.length, stock_value: 0, retail_value: 0, low: 0, out: 0 };
      for (const r of rows) {
        t.stock_value += r.stock_value; t.retail_value += r.retail_value;
        if (r.status === 'Low stock') t.low++;
        if (r.status === 'Out of stock') t.out++;
      }
      return out({ rows, summary: t });
    }
    case 'product': {
      const rows = await db.all(`SELECT p.sku, p.name, COALESCE(c.name,'') AS category, p.unit, p.price::float AS price, p.cost::float AS cost,
                              CASE WHEN p.price > 0 THEN ROUND(((p.price - p.cost) / p.price * 100)::numeric, 1) ELSE 0 END::float AS margin_pct,
                              p.stock::float AS stock, (p.stock * p.cost)::float AS stock_value,
                              COALESCE(x.qty,0)::float AS qty_sold, COALESCE(x.revenue,0)::float AS revenue,
                              CASE WHEN p.stock <= 0 THEN 'Out of stock' WHEN p.stock <= p.reorder_level THEN 'Low stock' ELSE 'In stock' END AS status
                       FROM products p LEFT JOIN categories c ON c.id = p.category_id
                       LEFT JOIN (SELECT si.product_id, SUM(si.qty) AS qty, SUM(si.line_total) AS revenue FROM sale_items si JOIN sales s ON s.id = si.sale_id
                                  WHERE ${sd} GROUP BY si.product_id) x ON x.product_id = p.id
                       WHERE p.active ORDER BY x.revenue DESC NULLS LAST, p.name`, rg);
      return out({ from, to, rows });
    }
    case 'expense': {
      const rows = await db.all(`SELECT e.id, e.expense_date::text AS expense_date, e.category, e.description, e.amount::float AS amount, e.payment_method, u.full_name AS recorded_by
                       FROM expenses e LEFT JOIN users u ON u.id = e.user_id WHERE e.status = 'approved' AND e.expense_date BETWEEN ?::date AND ?::date ORDER BY e.expense_date DESC, e.id DESC`, rg);
      return out({
        from, to, rows, total: await exp(),
        by_category: await db.all('SELECT category, COUNT(*)::int AS count, SUM(amount)::float AS total FROM expenses WHERE status = \'approved\' AND expense_date BETWEEN ?::date AND ?::date GROUP BY category ORDER BY total DESC', rg),
        by_payment: await db.all('SELECT payment_method, COUNT(*)::int AS count, SUM(amount)::float AS total FROM expenses WHERE status = \'approved\' AND expense_date BETWEEN ?::date AND ?::date GROUP BY payment_method ORDER BY total DESC', rg),
      });
    }
    case 'pnl': {
      const r = await db.one(`SELECT COUNT(*)::int AS count, COALESCE(SUM(s.subtotal - s.discount),0)::float AS net_sales, COALESCE(SUM(s.tax),0)::float AS tax FROM sales s WHERE ${sd}`, rg);
      const cogs = num(await db.val(`SELECT COALESCE(SUM(si.cost * si.qty),0) FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE ${sd}`, rg));
      const e = await exp();
      const gross = round(r.net_sales - cogs, 2);
      return out({
        from, to, sales_count: r.count, net_sales: r.net_sales, tax_collected: r.tax, cogs: round(cogs, 2),
        gross_profit: gross, gross_margin: r.net_sales > 0 ? round(gross / r.net_sales * 100, 1) : 0,
        expenses: e, net_profit: round(gross - e, 2),
        expenses_by_category: await db.all('SELECT category, SUM(amount)::float AS total FROM expenses WHERE status = \'approved\' AND expense_date BETWEEN ?::date AND ?::date GROUP BY category ORDER BY total DESC', rg),
      });
    }
  }
  throw new ApiError('Unknown report');
}

// ---------- release 8: sales tools, returns, customers (groups, credit, debts), imports, stock tools, dashboard charts ----------
const CONFIRM = b => { if (str(b.confirm) !== 'CLEAR') throw new ApiError('Type CLEAR to confirm this action'); };
const pageRows = (b, max = 500) => {
  const r = Array.isArray(b.rows) ? b.rows : [];
  if (!r.length) throw new ApiError('No rows to import');
  if (r.length > max) throw new ApiError(`Send at most ${max} rows at a time`);
  return r;
};
const cs = (v, n) => trim(v).slice(0, n);
const hasKey = (r, k) => r[k] !== undefined && r[k] !== null;
const PAYS = ['cash', 'card', 'mpesa', 'credit'];

// Shared filter for the sales list, the sales statistics and the item export.
function salesFilter(c, u) {
  const q = c.query, w = [], p = [];
  if (q.get('range') !== 'all') {
    const f = q.get('from'), t = q.get('to');
    w.push('s.created_at >= ?::date', 's.created_at < (?::date + 1)');
    p.push(isDate(f) ? f : ymd(), isDate(t) ? t : ymd());
  }
  if (!isManager(u)) { w.push('s.user_id = ?'); p.push(u.id); }
  else if (parseInt(q.get('cashier'), 10) > 0) { w.push('s.user_id = ?'); p.push(parseInt(q.get('cashier'), 10)); }
  const term = trim(q.get('q')).toLowerCase();
  if (term) {
    w.push(`(LOWER(s.receipt_no) LIKE ? OR LOWER(COALESCE(c.name,'')) LIKE ? OR LOWER(u.full_name) LIKE ? OR LOWER(COALESCE(s.mpesa_receipt,'')) LIKE ?
             OR EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id AND LOWER(si.name) LIKE ?))`);
    const t = '%' + term + '%'; p.push(t, t, t, t, t);
  }
  const pay = q.get('payment'); if (PAYS.includes(pay)) { w.push('s.payment_method = ?'); p.push(pay); }
  const st = q.get('status'); if (st === 'completed' || st === 'voided') { w.push('s.status = ?'); p.push(st); }
  const cu = parseInt(q.get('customer_id'), 10); if (cu > 0) { w.push('s.customer_id = ?'); p.push(cu); }
  const mn = parseFloat(q.get('min')), mx = parseFloat(q.get('max'));
  if (Number.isFinite(mn)) { w.push('s.total >= ?'); p.push(mn); }
  if (Number.isFinite(mx)) { w.push('s.total <= ?'); p.push(mx); }
  if (q.get('owing') === '1') w.push('s.amount_due > 0');
  if (q.get('returned') === '1') w.push('EXISTS (SELECT 1 FROM sale_returns r WHERE r.sale_id = s.id)');
  return { where: w.length ? w.join(' AND ') : 'TRUE', p };
}
const SALES_FROM = 'FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id';

async function salesList(c, u) {
  const { where, p } = salesFilter(c, u);
  return out(await c.db.all(`SELECT s.id, s.receipt_no, s.total, s.amount_paid, s.amount_due, s.payment_method, s.status, s.created_at, s.customer_id,
        u.full_name AS cashier, c.name AS customer_name,
        (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id)::int AS items,
        COALESCE((SELECT SUM(r.total) FROM sale_returns r WHERE r.sale_id = s.id),0)::float AS returned
      ${SALES_FROM} WHERE ${where} ORDER BY s.id DESC LIMIT 2000`, p));
}

async function salesStats(c, u) {
  const db = c.db, { where, p } = salesFilter(c, u), ok = "s.status = 'completed'";
  const t = await db.one(`SELECT COUNT(*)::int AS count,
      COUNT(*) FILTER (WHERE ${ok})::int AS completed, COUNT(*) FILTER (WHERE s.status = 'voided')::int AS voided,
      COALESCE(SUM(s.total) FILTER (WHERE ${ok}),0)::float AS total, COALESCE(SUM(s.subtotal) FILTER (WHERE ${ok}),0)::float AS subtotal,
      COALESCE(SUM(s.discount) FILTER (WHERE ${ok}),0)::float AS discount, COALESCE(SUM(s.tax) FILTER (WHERE ${ok}),0)::float AS tax,
      COALESCE(SUM(s.amount_due) FILTER (WHERE ${ok}),0)::float AS outstanding,
      COALESCE(SUM(s.total) FILTER (WHERE s.status = 'voided'),0)::float AS voided_total
      ${SALES_FROM} WHERE ${where}`, p);
  const ret = num(await db.val(`SELECT COALESCE(SUM(r.total),0) FROM sale_returns r JOIN sales s ON s.id = r.sale_id JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id WHERE ${where}`, p));
  const it = await db.one(`SELECT COALESCE(SUM(si.qty - si.returned_qty),0)::float AS units,
      COALESCE(SUM((si.line_total / NULLIF(si.qty,0) - si.cost) * (si.qty - si.returned_qty)),0)::float AS profit
      FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id WHERE ${ok} AND ${where}`, p);
  const grp = (label, sel, extra = '') => db.all(`SELECT ${sel} AS label, COUNT(*)::int AS count, SUM(s.total)::float AS total ${SALES_FROM} WHERE ${ok} AND ${where} GROUP BY 1 ${extra}`, p);
  const byDay = (await grp('d', "to_char(s.created_at::date, 'YYYY-MM-DD')", 'ORDER BY 1 DESC LIMIT 62')).reverse();
  return out({
    ...t, returns: round(ret, 2), net: round(t.total - ret, 2), avg: t.completed ? round(t.total / t.completed, 2) : 0,
    units: it.units, profit: isManager(u) ? round(it.profit, 2) : null,
    by_payment: await grp('p', 's.payment_method', 'ORDER BY total DESC'), by_day: byDay,
    by_cashier: await grp('c', 'u.full_name', 'ORDER BY total DESC LIMIT 10'),
    by_hour: await db.all(`SELECT EXTRACT(HOUR FROM s.created_at)::int AS hour, COUNT(*)::int AS count, SUM(s.total)::float AS total ${SALES_FROM} WHERE ${ok} AND ${where} GROUP BY 1 ORDER BY 1`, p),
    top: await db.all(`SELECT si.name, MAX(si.unit) AS unit, SUM(si.qty - si.returned_qty)::float AS qty, SUM(si.line_total * (si.qty - si.returned_qty) / NULLIF(si.qty,0))::float AS revenue
      FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id
      WHERE ${ok} AND ${where} GROUP BY si.name ORDER BY revenue DESC NULLS LAST LIMIT 10`, p),
  });
}

async function salesItemsExport(c, u) {
  const { where, p } = salesFilter(c, u);
  return out(await c.db.all(`SELECT s.receipt_no, s.created_at AS date, COALESCE(c.name,'') AS customer, u.full_name AS cashier, s.payment_method, s.status,
        COALESCE(pr.sku,'') AS sku, si.name AS product, si.qty::float AS qty, si.unit, si.price::float AS price, si.line_total::float AS line_total, s.discount::float AS discount, s.tax::float AS tax
      FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN products pr ON pr.id = si.product_id
      WHERE ${where} ORDER BY s.id DESC, si.id LIMIT 20000`, p));
}

async function saleDelete(c, id) {
  await c.db.tx(async t => {
    const s = await t.one('SELECT status FROM sales WHERE id = ? FOR UPDATE', [id]);
    if (!s) throw new ApiError('Sale not found', 404);
    if (s.status === 'completed')
      for (const it of await t.all('SELECT product_id, (qty - returned_qty) AS qty FROM sale_items WHERE sale_id = ?', [id]))
        if (it.product_id) await t.q('UPDATE products SET stock = stock + ? WHERE id = ?', [it.qty, it.product_id]);
    await t.q('DELETE FROM sales WHERE id = ?', [id]);
  });
  return out({ ok: true });
}

async function salesClear(c) {
  const b = c.body; CONFIRM(b);
  await c.db.tx(async t => {
    if (b.restock) await t.q(`UPDATE products p SET stock = p.stock + x.q FROM (SELECT si.product_id, SUM(si.qty - si.returned_qty) AS q FROM sale_items si JOIN sales s ON s.id = si.sale_id
        WHERE s.status = 'completed' AND si.product_id IS NOT NULL GROUP BY si.product_id) x WHERE x.product_id = p.id`);
    await t.q('DELETE FROM sales');                 // items and returns go with them
    await t.q('DELETE FROM customer_payments');     // debts are gone, so their payments are too
    await t.q('ALTER SEQUENCE receipt_seq RESTART WITH 1');
    await t.q('ALTER SEQUENCE return_seq RESTART WITH 1');
  });
  return out({ ok: true });
}

// Historical sales from CSV. Does NOT touch stock. One row per item; rows with the same receipt_no form one sale.
async function salesImport(c, u) {
  const rows = pageRows(c.body, 600), db = c.db, groups = new Map(), errors = [];
  rows.forEach((r, i) => { const k = cs(r.receipt_no, 20) || `__row${i}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push([r, i + 2]); });
  let imported = 0, skipped = 0;
  for (const [key, lines] of groups) {
    const rowNo = lines[0][1];
    try {
      const head = lines[0][0], given = key.startsWith('__row') ? '' : key;
      const rn = given ? ('IM-' + given).slice(0, 20) : '';
      if (given && await db.val('SELECT 1 FROM sales WHERE receipt_no = ? OR receipt_no = ?', [given, rn])) { skipped++; continue; }
      const when = trim(head.date);
      if (!/^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/.test(when)) throw new ApiError('date must look like 2026-11-30 or 2026-11-30 14:05');
      let pm = trim(head.payment_method).toLowerCase(); if (!['cash', 'card', 'mpesa'].includes(pm)) pm = 'cash';
      const cust = cs(head.customer, 120) ? await db.val('SELECT id FROM customers WHERE LOWER(name) = LOWER(?) LIMIT 1', [cs(head.customer, 120)]) : null;
      const built = []; let subtotal = 0;
      for (const [r, n] of lines) {
        const qty = num3(r.qty), price = round(num(r.price), 2);
        if (qty <= 0) throw new ApiError(`row ${n}: qty must be above zero`);
        const p = (cs(r.sku, 50) || cs(r.product, 150)) ? await db.one('SELECT id, name, unit, cost FROM products WHERE LOWER(sku) = LOWER(?) OR LOWER(name) = LOWER(?) LIMIT 1', [cs(r.sku, 50), cs(r.product, 150)]) : null;
        const name = cs(r.product, 150) || (p && p.name); if (!name) throw new ApiError(`row ${n}: product name or SKU is required`);
        const line = hasKey(r, 'line_total') && trim(r.line_total) !== '' ? round(num(r.line_total), 2) : round(price * qty, 2);
        built.push([p ? p.id : null, name, cs(r.unit, 20) || (p && p.unit) || 'pc', qty, price, p ? p.cost : 0, line]); subtotal += line;
      }
      subtotal = round(subtotal, 2);
      const discount = Math.max(0, Math.min(round(num(head.discount), 2), subtotal)), tax = Math.max(0, round(num(head.tax), 2));
      const total = round(subtotal - discount + tax, 2), status = trim(head.status).toLowerCase() === 'voided' ? 'voided' : 'completed';
      await db.tx(async t => {
        const receipt = rn || 'RC' + String(await t.val("SELECT nextval('receipt_seq')")).padStart(6, '0');
        const sid = await t.val(`INSERT INTO sales (receipt_no, user_id, customer_id, subtotal, discount, tax, total, payment_method, amount_paid, change_due, status, created_at)
          VALUES (?,?,?,?,?,?,?,?,?,0,?,?::timestamp) RETURNING id`, [receipt, u.id, cust, subtotal, discount, tax, total, pm, total, status, when.replace('T', ' ')]);
        for (const b of built) await t.q('INSERT INTO sale_items (sale_id, product_id, name, unit, qty, price, cost, line_total) VALUES (?,?,?,?,?,?,?,?)', [sid, ...b]);
      });
      imported++;
    } catch (e) { errors.push(`Row ${rowNo}: ${e.message}`); }
  }
  return out({ imported, skipped, errors: errors.slice(0, 30), error_count: errors.length });
}

async function saleReturn(c, u) {
  const b = c.body, sid = parseInt(b.sale_id, 10) || 0, req = Array.isArray(b.items) ? b.items : [];
  if (!req.length) throw new ApiError('Choose at least one item to return');
  await c.db.tx(async t => {
    const s = await t.one('SELECT id, status, amount_due::float AS due FROM sales WHERE id = ? FOR UPDATE', [sid]);
    if (!s) throw new ApiError('Sale not found', 404);
    if (s.status !== 'completed') throw new ApiError('Only completed sales can have returns');
    let total = 0; const lines = [];
    for (const r of req) {
      const q = num3(r.qty); if (q <= 0) continue;
      const it = await t.one('SELECT id, product_id, name, unit, qty::float AS qty, returned_qty::float AS rq, line_total::float AS lt, price FROM sale_items WHERE id = ? AND sale_id = ? FOR UPDATE', [parseInt(r.sale_item_id, 10) || 0, sid]);
      if (!it) throw new ApiError('Item not found on this sale');
      const avail = round(it.qty - it.rq, 3);
      if (q > avail + 1e-9) throw new ApiError(`Only ${avail} ${it.unit} of ${it.name} can still be returned`);
      if (!isDecimalUnit(it.unit) && Math.abs(q - Math.round(q)) > 1e-9) throw new ApiError(`${it.name} is returned in whole ${it.unit} only`);
      const line = round(it.lt / it.qty * q, 2);
      lines.push([it, q, line]); total += line;
    }
    if (!lines.length) throw new ApiError('Enter a quantity to return');
    total = round(total, 2);
    const applied = Math.min(s.due, total);   // a credit sale: the return first reduces what the customer still owes
    const method = applied > 0 && applied >= total - 0.004 ? 'account' : (['cash', 'mpesa', 'card'].includes(b.refund_method) ? b.refund_method : 'cash');
    const seq = await t.val("SELECT nextval('return_seq')");
    const rid = await t.val('INSERT INTO sale_returns (return_no, sale_id, total, refund_method, reason, user_id) VALUES (?,?,?,?,?,?) RETURNING id',
      ['RT' + String(seq).padStart(6, '0'), sid, total, method, cs(b.reason, 255) || null, u.id]);
    for (const [it, q, line] of lines) {
      await t.q('INSERT INTO sale_return_items (return_id, sale_item_id, product_id, name, unit, qty, price, line_total) VALUES (?,?,?,?,?,?,?,?)', [rid, it.id, it.product_id, it.name, it.unit, q, it.price, line]);
      await t.q('UPDATE sale_items SET returned_qty = returned_qty + ? WHERE id = ?', [q, it.id]);
      if (it.product_id && b.restock !== false) await t.q('UPDATE products SET stock = stock + ? WHERE id = ?', [q, it.product_id]);
    }
    if (applied > 0) await t.q('UPDATE sales SET amount_due = amount_due - ? WHERE id = ?', [round(applied, 2), sid]);
  });
  return out(await getSale(c.db, sid), 201);
}

async function returnsList(c) {
  return out(await c.db.all(`SELECT r.id, r.return_no, r.created_at, r.total::float AS total, r.refund_method, r.reason, s.id AS sale_id, s.receipt_no, u.full_name AS processed_by,
      (SELECT string_agg(i.name || ' x' || (i.qty::float)::text, ', ') FROM sale_return_items i WHERE i.return_id = r.id) AS items
    FROM sale_returns r JOIN sales s ON s.id = r.sale_id LEFT JOIN users u ON u.id = r.user_id ORDER BY r.id DESC LIMIT 500`));
}

// ----- customers: overview, history, payments, debts, groups -----
const CUST_SQL = `SELECT c.id, c.name, c.first_name, c.last_name, c.phone, c.email, c.address, c.group_id, g.name AS group_name, c.created_at,
    COALESCE((SELECT SUM(s.amount_due) FROM sales s WHERE s.customer_id = c.id AND s.status = 'completed'),0)::float AS balance,
    COALESCE((SELECT SUM(s.total) FROM sales s WHERE s.customer_id = c.id AND s.status = 'completed'),0)::float AS total_spent,
    (SELECT COUNT(*) FROM sales s WHERE s.customer_id = c.id AND s.status = 'completed')::int AS orders,
    (SELECT MAX(s.created_at) FROM sales s WHERE s.customer_id = c.id AND s.status = 'completed') AS last_purchase
  FROM customers c LEFT JOIN customer_groups g ON g.id = c.group_id`;

async function customerOverview(c) {
  const db = c.db;
  const t = await db.one(`SELECT (SELECT COUNT(*) FROM customers)::int AS customers,
      (SELECT COUNT(*) FROM customers WHERE created_at >= date_trunc('month', NOW()))::int AS new_month,
      (SELECT COUNT(*) FROM customers WHERE group_id IS NULL)::int AS ungrouped,
      (SELECT COUNT(*) FROM customer_groups)::int AS groups,
      COALESCE((SELECT SUM(amount_due) FROM sales WHERE status = 'completed'),0)::float AS debt,
      (SELECT COUNT(DISTINCT customer_id) FROM sales WHERE status = 'completed' AND amount_due > 0)::int AS debtors,
      COALESCE((SELECT SUM(amount) FROM customer_payments WHERE created_at >= date_trunc('month', NOW())),0)::float AS collected_month,
      COALESCE((SELECT SUM(total) FROM sales WHERE status = 'completed' AND customer_id IS NOT NULL AND created_at >= date_trunc('month', NOW())),0)::float AS spend_month`);
  t.top = await db.all(`SELECT c.id, c.name, COUNT(*)::int AS orders, SUM(s.total)::float AS total FROM sales s JOIN customers c ON c.id = s.customer_id
      WHERE s.status = 'completed' GROUP BY c.id, c.name ORDER BY total DESC LIMIT 8`);
  t.by_group = await db.all(`SELECT COALESCE(g.name, 'No group') AS label, COUNT(*)::int AS value FROM customers c LEFT JOIN customer_groups g ON g.id = c.group_id GROUP BY 1 ORDER BY value DESC`);
  return out(t);
}

async function customerHistory(c) {
  const db = c.db, id = parseInt(c.query.get('id'), 10) || 0;
  const cu = id ? await db.one(CUST_SQL + ' WHERE c.id = ?', [id]) : null;
  if (id && !cu) throw new ApiError('Customer not found', 404);
  const w = id ? 's.customer_id = ?' : 's.customer_id IS NOT NULL', p = id ? [id] : [];
  const sales = await db.all(`SELECT s.id, s.receipt_no, s.created_at, s.total, s.amount_paid, s.amount_due, s.payment_method, s.status, s.customer_id, cu.name AS customer_name,
      (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id)::int AS items, COALESCE((SELECT SUM(r.total) FROM sale_returns r WHERE r.sale_id = s.id),0)::float AS returned
    FROM sales s JOIN customers cu ON cu.id = s.customer_id WHERE ${w} ORDER BY s.id DESC LIMIT 500`, p);
  const products = await db.all(`SELECT si.name, MAX(si.unit) AS unit, SUM(si.qty - si.returned_qty)::float AS qty, SUM(si.line_total)::float AS spent, COUNT(DISTINCT si.sale_id)::int AS orders
    FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.status = 'completed' AND ${w} GROUP BY si.name ORDER BY spent DESC LIMIT 15`, p);
  return out({ customer: cu, sales, products });
}

async function customerPayments(c) {
  const id = parseInt(c.query.get('id'), 10) || 0;
  return out(await c.db.all(`SELECT * FROM (
      SELECT 'Debt payment' AS kind, cp.created_at, cp.amount::float AS amount, cp.method, COALESCE(cp.note,'') AS ref, cp.customer_id, cu.name AS customer
        FROM customer_payments cp JOIN customers cu ON cu.id = cp.customer_id
      UNION ALL
      SELECT 'Sale payment', s.created_at, (CASE WHEN s.payment_method = 'credit' THEN s.amount_paid ELSE s.total END)::float, s.payment_method, s.receipt_no, s.customer_id, cu.name
        FROM sales s JOIN customers cu ON cu.id = s.customer_id WHERE s.status = 'completed' AND (s.payment_method <> 'credit' OR s.amount_paid > 0)
    ) x WHERE (? = 0 OR x.customer_id = ?) ORDER BY x.created_at DESC LIMIT 500`, [id, id]));
}

async function customerPay(c, u) {
  const b = c.body, cid = parseInt(b.customer_id, 10) || 0, amt = round(num(b.amount), 2);
  if (amt <= 0) throw new ApiError('Enter an amount greater than zero');
  const method = ['cash', 'mpesa', 'card', 'bank'].includes(b.method) ? b.method : 'cash';
  const balance = await c.db.tx(async t => {
    if (!(await t.one('SELECT id FROM customers WHERE id = ? FOR UPDATE', [cid]))) throw new ApiError('Customer not found', 404);
    const due = await t.all("SELECT id, amount_due::float AS d FROM sales WHERE customer_id = ? AND status = 'completed' AND amount_due > 0 ORDER BY created_at, id FOR UPDATE", [cid]);
    const owed = round(due.reduce((a, r) => a + r.d, 0), 2);
    if (owed <= 0) throw new ApiError('This customer owes nothing');
    if (amt > owed + 0.004) throw new ApiError(`That is more than the debt (${owed.toFixed(2)} owed)`);
    let left = amt;   // oldest credit sale is settled first
    for (const r of due) {
      if (left <= 0) break;
      const take = round(Math.min(left, r.d), 2);
      await t.q('UPDATE sales SET amount_due = amount_due - ? WHERE id = ?', [take, r.id]); left = round(left - take, 2);
    }
    await t.q('INSERT INTO customer_payments (customer_id, amount, method, note, user_id) VALUES (?,?,?,?,?)', [cid, amt, method, cs(b.note, 255) || null, u.id]);
    return round(owed - amt, 2);
  });
  return out({ ok: true, balance }, 201);
}

async function debtsList(c) {
  return out(await c.db.all(`SELECT c.id, c.name, c.phone, g.name AS group_name, SUM(s.amount_due)::float AS balance, COUNT(*)::int AS credit_sales, MIN(s.created_at) AS oldest,
      (SELECT MAX(created_at) FROM customer_payments WHERE customer_id = c.id) AS last_payment
    FROM sales s JOIN customers c ON c.id = s.customer_id LEFT JOIN customer_groups g ON g.id = c.group_id
    WHERE s.status = 'completed' AND s.amount_due > 0 GROUP BY c.id, c.name, c.phone, g.name ORDER BY balance DESC`));
}

async function groupSave(c, m, id) {
  await needManager(c);
  const name = cs(c.body.name, 80); if (!name) throw new ApiError('Group name is required');
  const f = [name, cs(c.body.description, 255) || null];
  if (m === 'POST') await dupGuard(() => c.db.q('INSERT INTO customer_groups (name, description) VALUES (?,?)', f), 'A group with that name already exists');
  else await dupGuard(() => c.db.q('UPDATE customer_groups SET name = ?, description = ? WHERE id = ?', [...f, id]), 'A group with that name already exists');
  return out({ ok: true }, m === 'POST' ? 201 : 200);
}

// ----- imports (products, categories, stock) and the "clear all" actions -----
async function productsImport(c) {
  const rows = pageRows(c.body), db = c.db, cats = new Map(), sups = new Map(), errors = [];
  let created = 0, updated = 0;
  const lookup = async (cache, table, nameIn) => {
    const nm = cs(nameIn, 120); if (!nm) return null; const k = nm.toLowerCase();
    if (!cache.has(k)) {
      let id = await db.val(`SELECT id FROM ${table} WHERE LOWER(name) = LOWER(?) LIMIT 1`, [nm]);
      if (!id) id = await db.val(`INSERT INTO ${table} (name) VALUES (?) RETURNING id`, [nm]);
      cache.set(k, id);
    }
    return cache.get(k);
  };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    try {
      const sku = cs(r.sku, 50), name = cs(r.name, 150);
      if (!sku || !name) throw new ApiError('SKU and name are required');
      const price = num(r.price), cost = num(r.cost);
      if (price < 0 || cost < 0) throw new ApiError('Price and cost cannot be negative');
      const unit = hasKey(r, 'unit') ? cleanUnit(r.unit) : 'pc';
      const st = num3(r.stock), stock = isDecimalUnit(unit) ? st : Math.max(0, Math.round(st));
      const reorder = trim(r.reorder_level) === '' || !hasKey(r, 'reorder_level') ? 5 : num3(r.reorder_level);
      const active = !hasKey(r, 'active') || trim(r.active) === '' ? true : !['0', 'false', 'no', 'inactive'].includes(trim(r.active).toLowerCase());
      const cid = hasKey(r, 'category') ? await lookup(cats, 'categories', r.category) : null;
      const sid = hasKey(r, 'supplier') ? await lookup(sups, 'suppliers', r.supplier) : null;
      const upd = ['name = EXCLUDED.name'];
      if (hasKey(r, 'unit')) upd.push('unit = EXCLUDED.unit');
      if (hasKey(r, 'price')) upd.push('price = EXCLUDED.price');
      if (hasKey(r, 'cost')) upd.push('cost = EXCLUDED.cost');
      if (hasKey(r, 'stock')) upd.push('stock = EXCLUDED.stock');
      if (hasKey(r, 'reorder_level')) upd.push('reorder_level = EXCLUDED.reorder_level');
      if (hasKey(r, 'barcode')) upd.push('barcode = EXCLUDED.barcode');
      if (hasKey(r, 'category')) upd.push('category_id = EXCLUDED.category_id');
      if (hasKey(r, 'supplier')) upd.push('supplier_id = EXCLUDED.supplier_id');
      if (hasKey(r, 'active')) upd.push('active = EXCLUDED.active');
      const row = await dupGuard(() => db.one(`INSERT INTO products (sku, barcode, name, category_id, supplier_id, unit, price, cost, stock, reorder_level, active) VALUES (?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (sku) DO UPDATE SET ${upd.join(', ')} RETURNING (xmax = 0) AS inserted`, [sku, nul(r.barcode), name, cid, sid, unit, price, cost, stock, reorder, active]), 'barcode is already used by another product');
      if (row.inserted) created++; else updated++;
    } catch (e) { errors.push(`Row ${i + 2}: ${e.message}`); }
  }
  return out({ created, updated, errors: errors.slice(0, 30), error_count: errors.length });
}

async function productsClear(c) {
  CONFIRM(c.body);
  const n = await c.db.val('SELECT COUNT(*)::int FROM products');
  await c.db.q('DELETE FROM products');   // past sales keep their lines (the product link is just emptied)
  return out({ ok: true, removed: n });
}

async function categoriesImport(c) {
  const rows = pageRows(c.body, 1000), db = c.db; let created = 0, skipped = 0;
  for (const r of rows) {
    const nm = cs(r.name, 100); if (!nm) continue;
    if (await db.val('SELECT 1 FROM categories WHERE LOWER(name) = LOWER(?)', [nm])) { skipped++; continue; }
    await db.q('INSERT INTO categories (name) VALUES (?)', [nm]); created++;
  }
  return out({ created, skipped });
}

async function categoriesClear(c) {
  CONFIRM(c.body);
  const n = await c.db.val('SELECT COUNT(*)::int FROM categories');
  await c.db.q('DELETE FROM categories');   // products stay, just uncategorised
  return out({ ok: true, removed: n });
}

async function stockSet(c, u) {
  const b = c.body, pid = parseInt(b.product_id, 10) || 0, ns = num3(b.stock);
  if (ns < 0) throw new ApiError('Stock cannot be negative');
  await c.db.tx(async t => {
    const p = await t.one('SELECT id, name, unit, stock::float AS stock FROM products WHERE id = ? FOR UPDATE', [pid]);
    if (!p) throw new ApiError('Product not found', 404);
    if (!isDecimalUnit(p.unit) && Math.abs(ns - Math.round(ns)) > 1e-9) throw new ApiError(`${p.name} is counted in whole ${p.unit} only`);
    await t.q('UPDATE products SET stock = ? WHERE id = ?', [ns, pid]);
    await t.q('INSERT INTO stock_adjustments (product_id, product_name, old_qty, new_qty, note, user_id) VALUES (?,?,?,?,?,?)', [pid, p.name, p.stock, ns, cs(b.note, 255) || null, u.id]);
  });
  return out({ ok: true, stock: ns });
}

async function stockLogDelete(c, id) {
  await c.db.tx(async t => {
    const r = await t.one('SELECT id, product_id, qty FROM stock_receipts WHERE id = ? FOR UPDATE', [id]);
    if (!r) throw new ApiError('Entry not found', 404);
    if (c.query.get('reverse') === '1' && r.product_id) await t.q('UPDATE products SET stock = GREATEST(stock - ?, 0) WHERE id = ?', [r.qty, r.product_id]);
    await t.q('DELETE FROM stock_receipts WHERE id = ?', [id]);
  });
  return out({ ok: true });
}

async function stockClear(c, u) {
  const b = c.body; CONFIRM(b);
  if (!b.levels && !b.log) throw new ApiError('Choose what to clear');
  await c.db.tx(async t => {
    if (b.levels) {
      await t.q("INSERT INTO stock_adjustments (product_id, product_name, old_qty, new_qty, note, user_id) SELECT id, name, stock, 0, 'Clear all stock', ?::int FROM products WHERE stock <> 0", [u.id]);
      await t.q('UPDATE products SET stock = 0');
    }
    if (b.log) await t.q('DELETE FROM stock_receipts');
  });
  return out({ ok: true });
}

async function stockImport(c, u) {
  const rows = pageRows(c.body), mode = c.body.mode === 'add' ? 'add' : 'set'; let updated = 0; const errors = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    try {
      const sku = cs(r.sku, 50); if (!sku) throw new ApiError('SKU is required');
      const raw = trim(r.stock ?? r.qty ?? ''); if (raw === '' || !Number.isFinite(parseFloat(raw))) throw new ApiError('Stock quantity is required');
      const qty = num3(raw), cost = round(num(r.cost), 2);
      await c.db.tx(async t => {
        const p = await t.one('SELECT id, name, unit, cost, supplier_id, stock::float AS stock FROM products WHERE LOWER(sku) = LOWER(?) FOR UPDATE', [sku]);
        if (!p) throw new ApiError(`SKU "${sku}" was not found`);
        if (!isDecimalUnit(p.unit) && Math.abs(qty - Math.round(qty)) > 1e-9) throw new ApiError(`${p.name} is counted in whole ${p.unit} only`);
        if (mode === 'add') {
          if (qty <= 0) throw new ApiError('Quantity to add must be above zero');
          if (cost > 0) await t.q('UPDATE products SET stock = stock + ?, cost = ? WHERE id = ?', [qty, cost, p.id]); else await t.q('UPDATE products SET stock = stock + ? WHERE id = ?', [qty, p.id]);
          await t.q('INSERT INTO stock_receipts (product_id, product_name, qty, cost, supplier_id, note, user_id) VALUES (?,?,?,?,?,?,?)', [p.id, p.name, qty, cost > 0 ? cost : p.cost, p.supplier_id, 'CSV import', u.id]);
        } else {
          if (qty < 0) throw new ApiError('Stock cannot be negative');
          if (cost > 0) await t.q('UPDATE products SET stock = ?, cost = ? WHERE id = ?', [qty, cost, p.id]); else await t.q('UPDATE products SET stock = ? WHERE id = ?', [qty, p.id]);
          await t.q('INSERT INTO stock_adjustments (product_id, product_name, old_qty, new_qty, note, user_id) VALUES (?,?,?,?,?,?)', [p.id, p.name, p.stock, qty, 'CSV import', u.id]);
        }
      });
      updated++;
    } catch (e) { errors.push(`Row ${i + 2}: ${e.message}`); }
  }
  return out({ updated, errors: errors.slice(0, 30), error_count: errors.length });
}

async function dashCharts(c) {
  const db = c.db;
  const days = "generate_series(CURRENT_DATE - 29, CURRENT_DATE, '1 day') d";
  const sales = await db.all(`SELECT to_char(d, 'DD Mon') AS label, COALESCE(SUM(s.total),0)::float AS total, COUNT(s.id)::int AS count FROM ${days} LEFT JOIN sales s ON s.created_at::date = d::date AND s.status = 'completed' GROUP BY d ORDER BY d`);
  const exp = await db.all(`SELECT COALESCE(SUM(e.amount),0)::float AS total FROM ${days} LEFT JOIN expenses e ON e.expense_date = d::date AND e.status = 'approved' GROUP BY d ORDER BY d`);
  const lines = "FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.status = 'completed' AND s.created_at >= NOW() - INTERVAL '30 days'";
  return out({
    labels: sales.map(r => r.label), sales: sales.map(r => r.total), counts: sales.map(r => r.count), expenses: exp.map(r => r.total),
    by_category: await db.all(`SELECT COALESCE(cg.name, 'Uncategorised') AS label, SUM(si.line_total)::float AS value FROM sale_items si JOIN sales s ON s.id = si.sale_id
      LEFT JOIN products p ON p.id = si.product_id LEFT JOIN categories cg ON cg.id = p.category_id WHERE s.status = 'completed' AND s.created_at >= NOW() - INTERVAL '30 days' GROUP BY 1 ORDER BY value DESC LIMIT 8`),
    top_rev: await db.all(`SELECT si.name AS label, SUM(si.line_total)::float AS value ${lines} GROUP BY si.name ORDER BY value DESC LIMIT 8`),
    scatter: await db.all("SELECT (EXTRACT(HOUR FROM created_at) + EXTRACT(MINUTE FROM created_at) / 60.0)::float AS x, total::float AS y FROM sales WHERE status = 'completed' AND created_at >= NOW() - INTERVAL '30 days' ORDER BY id DESC LIMIT 400"),
  });
}

// ---------- router ----------
const extraRoute = makeExtra({ out, num, num3, round, str, trim, nul, boolStr, isDate, ymd, isDecimalUnit, needManager, needAdmin, hash, pwCheck, usernameCheck, cleanRole, mpesa, settlePayment, lastAsk, publish });

async function route(c) {
  const { db, query, body: b } = c;
  const r = query.get('route') || '';
  const m = c.method;
  const id = parseInt(query.get('id'), 10) || 0;

  const ex = await extraRoute(c); if (ex) return ex;   // release 9 routes (server/extra.mjs)

  switch (`${m} ${r}`) {
    // ----- auth -----
    case 'POST login': return login(c);
    case 'POST logout': c.sess = {}; return out({ ok: true });
    case 'POST change_password': return changePassword(c);
    case 'GET me': {
      const u = await me(c);
      if (!u) {
        const n = await db.one("SELECT value FROM settings WHERE name = 'store_name'");
        return out({ user: null, brand: { store_name: n ? n.value : null } });
      }
      return out({ user: userPayload(c, u), settings: c.sess.mc ? {} : await settings(db) });
    }
    case 'GET activity': {
      await needAdmin(c);
      const [from, to] = dateRange(c, false);
      const where = [], params = [];
      if (from) { where.push('a.created_at >= ?::date'); params.push(from); }
      if (to) { where.push('a.created_at < (?::date + 1)'); params.push(to); }
      const username = trim(query.get('user')).toLowerCase();
      if (username) { where.push("LOWER(COALESCE(a.username,'')) = ?"); params.push(username); }
      const search = trim(query.get('q')).toLowerCase();
      if (search) { where.push("(LOWER(a.action) LIKE ? OR LOWER(COALESCE(a.detail,'')) LIKE ?)"); params.push(`%${search}%`, `%${search}%`); }
      return out(await db.all(
        `SELECT a.id, a.created_at, COALESCE(a.username, '(deleted user)') AS username,
                a.action, COALESCE(a.detail, '') AS detail
         FROM activity_log a ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
         ORDER BY a.id DESC LIMIT 1000`,
        params,
      ));
    }

    // ----- settings -----
    case 'PUT settings':
      await needAdmin(c);
      for (const k of ['store_name', 'address', 'phone', 'currency', 'tax_rate', 'receipt_footer'])
        if (k in b) await db.q('INSERT INTO settings (name, value) VALUES (?,?) ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value', [k, str(b[k])]);
      return out(await settings(db));

    // ----- categories -----
    case 'GET categories':
      await needLogin(c);
      return out(await db.all('SELECT c.id, c.name, COUNT(p.id)::int AS products FROM categories c LEFT JOIN products p ON p.category_id = c.id AND p.active GROUP BY c.id ORDER BY c.name'));
    case 'POST categories':
    case 'PUT categories': return categoriesSave(c, m, id);
    case 'DELETE categories':
      await needManager(c); await db.q('DELETE FROM categories WHERE id = ?', [id]); return out({ ok: true });

    // ----- products -----
    case 'GET products': {
      const mgr = isManager(await needLogin(c));
      const where = [], p = [];
      const all = query.get('all');
      if (!all || all === '0') where.push('p.active');
      const qq = query.get('q');
      if (qq) { where.push('(LOWER(p.name) LIKE ? OR LOWER(p.sku) LIKE ? OR p.barcode = ?)'); const t = '%' + qq.toLowerCase() + '%'; p.push(t, t, qq); }
      const rows = await db.all('SELECT p.*, c.name AS category, sp.name AS supplier FROM products p LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN suppliers sp ON sp.id = p.supplier_id'
        + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY p.name', p);
      return out(rows.map(x => {
        x.stock = num(x.stock); x.reorder_level = num(x.reorder_level);
        if (!mgr) { delete x.cost; delete x.supplier; delete x.supplier_id; }   // buying prices and suppliers are not for cashiers
        return x;
      }));
    }
    case 'POST products': {
      await needManager(c); const f = productFields(b);
      await dupGuard(() => db.q('INSERT INTO products (sku, barcode, name, category_id, supplier_id, unit, price, cost, stock, reorder_level, active) VALUES (?,?,?,?,?,?,?,?,?,?,?)', f), 'SKU or barcode already exists');
      return out({ ok: true }, 201);
    }
    case 'PUT products': {
      await needManager(c); const f = productFields(b); f.push(id);
      await dupGuard(() => db.q('UPDATE products SET sku=?, barcode=?, name=?, category_id=?, supplier_id=?, unit=?, price=?, cost=?, stock=?, reorder_level=?, active=? WHERE id=?', f), 'SKU or barcode already exists');
      return out({ ok: true });
    }
    case 'DELETE products':
      await needManager(c); await db.q('UPDATE products SET active = FALSE WHERE id = ?', [id]); return out({ ok: true });

    // ----- customers -----
    case 'GET customers': {
      await needLogin(c);
      const w = [], p = [], qq = query.get('q');
      if (qq) { w.push("(LOWER(c.name) LIKE ? OR LOWER(COALESCE(c.phone,'')) LIKE ? OR LOWER(COALESCE(c.email,'')) LIKE ? OR LOWER(COALESCE(c.address,'')) LIKE ?)"); const t = '%' + qq.toLowerCase() + '%'; p.push(t, t, t, t); }
      const gid = parseInt(query.get('group_id'), 10); if (gid > 0) { w.push('c.group_id = ?'); p.push(gid); }
      return out(await db.all(CUST_SQL + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY c.name', p));
    }
    case 'POST customers':
    case 'PUT customers': {
      await needLogin(c);
      let fn = trim(b.first_name); const ln = trim(b.last_name);
      if (fn === '' && ln === '' && trim(b.name) !== '') fn = trim(b.name);   // older clients send one "name"
      if (fn === '') throw new ApiError('First name is required');
      const f = [`${fn} ${ln}`.trim(), fn, nul(ln), nul(b.phone), nul(b.email), nul(b.address), nul(b.group_id)];
      if (m === 'POST') await db.q('INSERT INTO customers (name, first_name, last_name, phone, email, address, group_id) VALUES (?,?,?,?,?,?,?)', f);
      else await db.q('UPDATE customers SET name=?, first_name=?, last_name=?, phone=?, email=?, address=?, group_id=? WHERE id=?', [...f, id]);
      return out({ ok: true }, m === 'POST' ? 201 : 200);
    }
    case 'DELETE customers':
      await needManager(c);
      if (num(await db.val("SELECT COALESCE(SUM(amount_due),0) FROM sales WHERE customer_id = ? AND status = 'completed'", [id])) > 0) throw new ApiError('This customer still owes money. Record their payments first.', 409);
      await db.q('DELETE FROM customers WHERE id = ?', [id]); return out({ ok: true });

    // ----- sales -----
    case 'POST sales': return createSale(c, await needLogin(c));
    case 'POST mpesa_pay': return mpesaPay(c, await needLogin(c));
    case 'GET mpesa_status': return mpesaStatus(c, await needLogin(c), id);
    case 'POST pay_cb': return mpesaCallback(c);          // called by Safaricom: no login, protected by the secret token in its URL
    case 'GET mpesa_payments':
      await needManager(c);
      return out({ enabled: mpesa.enabled(), env: mpesa.config().env, hint: mpesa.setupHint(), rows: await db.all(`SELECT p.id, p.created_at, p.phone, p.amount::float AS amount, p.status, p.result_desc, p.mpesa_receipt, u.full_name AS cashier, s.receipt_no
          FROM mpesa_payments p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN sales s ON s.id = p.sale_id ORDER BY p.id DESC LIMIT 200`) });
    case 'GET sales': {
      const u = await needLogin(c);
      if (id) {
        const s = await getSale(db, id);
        if (!isManager(u) && Number(s.user_id) !== Number(u.id)) throw new ApiError('Not allowed', 403);
        return out(s);
      }
      const receipt = query.get('receipt');
      if (receipt) {   // quick lookup by receipt number, any date (used by the top-bar search)
        let w = 'LOWER(s.receipt_no) LIKE ?'; const pp = ['%' + receipt.trim().toLowerCase() + '%'];
        if (!isManager(u)) { w += ' AND s.user_id = ?'; pp.push(u.id); }
        return out(await db.all(`SELECT s.id, s.receipt_no, s.total, s.status, s.created_at FROM sales s WHERE ${w} ORDER BY s.id DESC LIMIT 5`, pp));
      }
      return salesList(c, u);
    }
    case 'POST void': await needManager(c); return voidSale(c, id);

    // ----- reports -----
    case 'GET report': await needManager(c); return dashboardReport(c);

    // ----- users -----
    case 'GET users':
      await needAdmin(c);
      return out(await db.all('SELECT id, username, full_name, role, active, created_at FROM users ORDER BY id DESC'));
    case 'POST users': {
      await needAdmin(c);
      const un = trim(b.username), fn = trim(b.full_name), pw = str(b.password);
      if (un === '' || fn === '') throw new ApiError('Username and full name are required');
      usernameCheck(un); pwCheck(pw, un);
      const role = cleanRole(b.role);
      await dupGuard(() => db.q('INSERT INTO users (username, full_name, password_hash, role) VALUES (?,?,?,?)', [un, fn, hash(pw), role]), 'Username already taken');
      return out({ ok: true }, 201);
    }
    case 'PUT users': {
      const a = await needAdmin(c);
      const fn = trim(b.full_name); if (fn === '') throw new ApiError('Full name is required');
      const role = cleanRole(b.role), active = boolStr(b.active ?? true);
      if (id === Number(a.id) && (active === 'false' || role !== 'admin')) throw new ApiError('You cannot deactivate or demote your own account');
      await db.q('UPDATE users SET full_name=?, role=?, active=? WHERE id=?', [fn, role, active, id]);
      if (b.password) {
        pwCheck(str(b.password), str(await db.val('SELECT username FROM users WHERE id = ?', [id])));
        await db.q('UPDATE users SET password_hash=? WHERE id=?', [hash(str(b.password)), id]);
      }
      return out({ ok: true });
    }
    case 'DELETE users': {
      const a = await needAdmin(c);
      if (id === Number(a.id)) throw new ApiError('You cannot delete your own account');
      try { await db.q('DELETE FROM users WHERE id = ?', [id]); }
      catch (e) {
        if (e && e.code === '23503') throw new ApiError('This user has recorded sales, so it cannot be deleted. Untick Active to block the login instead.', 409);
        throw e;
      }
      return out({ ok: true });
    }

    case 'POST seed_shop':
      await needAdmin(c);
      await db.raw(SEED_SQL);
      return out({ ok: true, products: await db.val('SELECT COUNT(*) FROM products') });

    case 'GET search': return searchAll(c, await needLogin(c));

    // ----- suppliers (admin + manager) -----
    case 'GET suppliers': {
      await needManager(c);
      let p = [], sql = 'SELECT sp.*, (SELECT COUNT(*) FROM products WHERE supplier_id = sp.id AND active)::int AS products FROM suppliers sp';
      const qq = query.get('q');
      if (qq) { sql += " WHERE LOWER(sp.name) LIKE ? OR LOWER(COALESCE(sp.phone,'')) LIKE ? OR LOWER(COALESCE(sp.email,'')) LIKE ? OR LOWER(COALESCE(sp.address,'')) LIKE ?"; const t = '%' + qq.toLowerCase() + '%'; p = [t, t, t, t]; }
      return out(await db.all(sql + ' ORDER BY sp.name', p));
    }
    case 'POST suppliers':
    case 'PUT suppliers': {
      await needManager(c);
      const name = trim(b.name); if (name === '') throw new ApiError('Supplier name is required');
      const f = [name, nul(b.phone), nul(b.email), nul(b.address)];
      if (m === 'POST') await db.q('INSERT INTO suppliers (name, phone, email, address) VALUES (?,?,?,?)', f);
      else await db.q('UPDATE suppliers SET name=?, phone=?, email=?, address=? WHERE id=?', [...f, id]);
      return out({ ok: true }, m === 'POST' ? 201 : 200);
    }
    case 'DELETE suppliers':
      await needManager(c); await db.q('DELETE FROM suppliers WHERE id = ?', [id]); return out({ ok: true });   // products keep working, supplier becomes empty

    // ----- receive stock (admin + manager) -----
    case 'POST stock_add': return stockAdd(c, await needManager(c));
    case 'GET stock_log':
      await needManager(c);
      return out(await db.all(`SELECT r.id, r.created_at, r.product_name, p.unit, r.qty::float AS qty, r.cost::float AS cost, r.supplier_name, r.note, u.full_name AS added_by
                   FROM stock_receipts r LEFT JOIN products p ON p.id = r.product_id LEFT JOIN users u ON u.id = r.user_id ORDER BY r.id DESC LIMIT ${query.get('all') ? 500 : 15}`));

    // ----- expenses (admin + manager) -----
    case 'GET expenses': {
      await needManager(c);
      const [from, to] = dateRange(c, false);
      const w = [], p = [];
      if (from) { w.push('e.expense_date >= ?::date'); p.push(from); }
      if (to) { w.push('e.expense_date <= ?::date'); p.push(to); }
      return out(await db.all('SELECT e.id, e.expense_date::text AS expense_date, e.category, e.description, e.amount::float AS amount, e.payment_method, u.full_name AS recorded_by FROM expenses e LEFT JOIN users u ON u.id = e.user_id'
        + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY e.expense_date DESC, e.id DESC LIMIT 1000', p));
    }
    case 'POST expenses':
    case 'PUT expenses': {
      const u = await needManager(c);
      const [date, cat, desc, amt, pm] = expenseFields(b);
      if (m === 'POST') await db.q('INSERT INTO expenses (expense_date, category, description, amount, payment_method, user_id) VALUES (?,?,?,?,?,?)', [date, cat, desc, amt, pm, u.id]);
      else await db.q('UPDATE expenses SET expense_date=?, category=?, description=?, amount=?, payment_method=? WHERE id=?', [date, cat, desc, amt, pm, id]);
      return out({ ok: true }, m === 'POST' ? 201 : 200);
    }
    case 'DELETE expenses':
      await needManager(c); await db.q('DELETE FROM expenses WHERE id = ?', [id]); return out({ ok: true });

    // ----- release 8 -----
    case 'GET sales_stats': return salesStats(c, await needLogin(c));
    case 'GET sales_items': return salesItemsExport(c, await needLogin(c));
    case 'DELETE sales': await needManager(c); return saleDelete(c, id);
    case 'POST sales_clear': await needAdmin(c); return salesClear(c);
    case 'POST sales_import': return salesImport(c, await needManager(c));
    case 'POST returns': return saleReturn(c, await needManager(c));
    case 'GET returns': await needManager(c); return returnsList(c);
    case 'GET customer_overview': await needManager(c); return customerOverview(c);
    case 'GET customer_history': await needManager(c); return customerHistory(c);
    case 'GET customer_payments': await needManager(c); return customerPayments(c);
    case 'POST customer_payment': return customerPay(c, await needLogin(c));
    case 'GET debts': await needManager(c); return debtsList(c);
    case 'GET customer_groups':
      await needLogin(c);
      return out(await db.all(`SELECT g.id, g.name, g.description, COUNT(c.id)::int AS members,
          COALESCE((SELECT SUM(s.amount_due) FROM sales s JOIN customers c2 ON c2.id = s.customer_id WHERE c2.group_id = g.id AND s.status = 'completed'),0)::float AS balance,
          COALESCE((SELECT SUM(s.total) FROM sales s JOIN customers c2 ON c2.id = s.customer_id WHERE c2.group_id = g.id AND s.status = 'completed'),0)::float AS total_spent
        FROM customer_groups g LEFT JOIN customers c ON c.group_id = g.id GROUP BY g.id ORDER BY g.name`));
    case 'POST customer_groups':
    case 'PUT customer_groups': return groupSave(c, m, id);
    case 'DELETE customer_groups': await needManager(c); await db.q('DELETE FROM customer_groups WHERE id = ?', [id]); return out({ ok: true });
    case 'POST customer_group_assign': {
      await needManager(c);
      const ids = (Array.isArray(b.customer_ids) ? b.customer_ids : []).map(x => parseInt(x, 10)).filter(x => x > 0);
      if (!ids.length) throw new ApiError('Choose at least one customer');
      await db.q('UPDATE customers SET group_id = ? WHERE id = ANY(?)', [nul(b.group_id), ids]);
      return out({ ok: true, updated: ids.length });
    }
    case 'POST products_import': await needManager(c); return productsImport(c);
    case 'POST products_clear': await needAdmin(c); return productsClear(c);
    case 'POST categories_import': await needManager(c); return categoriesImport(c);
    case 'POST categories_clear': await needAdmin(c); return categoriesClear(c);
    case 'POST stock_set': return stockSet(c, await needManager(c));
    case 'DELETE stock_log': await needManager(c); return stockLogDelete(c, id);
    case 'POST stock_clear': return stockClear(c, await needAdmin(c));
    case 'POST stock_import': return stockImport(c, await needManager(c));
    case 'GET stock_adjustments':
      await needManager(c);
      return out(await db.all(`SELECT a.id, a.created_at, a.product_name, a.old_qty::float AS old_qty, a.new_qty::float AS new_qty, a.note, u.full_name AS by_user
        FROM stock_adjustments a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 500`));
    case 'GET dash_charts': await needManager(c); return dashCharts(c);

    // ----- reports hub -----
    case 'GET rpt': await needManager(c); return rpt(c);
  }
  throw new ApiError('Unknown endpoint', 404);
}

// ---------- entry point ----------
function dbProblem(e) {
  const msg = String(e && e.message || '');
  if (e && e.code === '42P01') return 'The database tables are not installed yet. Reload the page; they are created automatically on first use.';
  if (['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', '28P01', '3D000', '28000'].includes(e && e.code) || /timeout|could not connect|password authentication|SSL/i.test(msg))
    return 'Cannot reach the database. In Railway check that the Postgres service is running and that the DATABASE_URL variable is set on this service.' + (DEBUG ? ` (${msg})` : '');
  return null;
}

/** Create / upgrade the tables and the first admin. Called once at server start (and lazily on the first request as a fallback). */
export const install = () => withDb(ensureInstalled);
const CHANGING = new Set(['returns', 'customer_payment', 'customer_groups', 'customer_group_assign', 'sales_clear', 'sales_import', 'products_import', 'products_clear', 'categories_import', 'categories_clear', 'stock_set', 'stock_clear', 'stock_import', 'stock_log', 'categories', 'products', 'customers', 'sales', 'void', 'suppliers', 'stock_add', 'expenses', 'seed_shop', 'settings', 'users', 'purchases', 'purchase_receive', 'purchase_returns', 'supplies', 'supply_categories', 'supply_receive', 'supply_issue', 'supply_requests', 'expense_save', 'expense_decision', 'expense_payment', 'recurring_expenses', 'recurring_run', 'mpesa_payments', 'mpesa_refresh', 'users_status', 'users_delete', 'users_import']);

/** Who is behind this request's cookie? (used by the live-updates stream). Null if nobody. */
export async function authenticate(req) {
  try {
    const s = readSession(req);
    if (!s.uid || s.mc) return null;
    return await withDb(db => db.one('SELECT id, role FROM users WHERE id = ? AND active', [s.uid]));
  } catch { return null; }
}

export default async (req, context) => {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  const send = (data, status = 200) => new Response(JSON.stringify(data), { status, headers });
  try {
    const url = new URL(req.url), method = req.method.toUpperCase();
    const query = url.searchParams, routeName = query.get('route') || '';

    if (routeName === 'health') {
      try { await withDb(db => db.q('SELECT 1')); return send({ ok: true }); }
      catch (e) { console.error('[pos] health check failed:', e.message); return send({ ok: false }, 503); }
    }
    // Every change must come from this app's own page: browsers will not add this header to a request sent from another site.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && routeName !== 'pay_cb' && req.headers.get('x-requested-with') !== 'XMLHttpRequest')
      throw new ApiError('Invalid request', 403);   // (pay_cb is Safaricom calling us: it has its own secret token)

    let body = {};
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const raw = await req.text();
      if (raw.length > 1048576) throw new ApiError('Request is too large', 413);
      try { const j = JSON.parse(raw || '{}'); if (j && typeof j === 'object' && !Array.isArray(j)) body = j; } catch { /* empty body */ }
    }
    const sess = readSession(req);
    const ip = String((context && context.ip) || req.headers.get('x-nf-client-connection-ip') || (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || '0.0.0.0').slice(0, 45);

    const result = await withDb(async db => {
      await ensureInstalled(db);
      const c = { req, db, query, body, sess, ip, method };
      const res = await route(c);
      // Tell every open screen to refresh (live updates). Only for successful changes.
      if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && CHANGING.has(routeName) && res.status < 300) await publish(db, 'change', { r: routeName });
      if (res.status < 300 && LOGGED[`${method} ${routeName}`])
        await recordActivity(db, (c.sess && c.sess.uid) || sess.uid, method, routeName, parseInt(query.get('id'), 10) || 0, body, res.data);
      return { res, sess: c.sess };
    });
    const resp = send(result.res.data, result.res.status);
    // Re-issue the cookie on every request while signed in (sliding idle timeout); clear it after logout.
    if (result.sess && result.sess.uid) resp.headers.append('Set-Cookie', cookieFor(result.sess, req));
    else if (sess.uid || routeName === 'logout') resp.headers.append('Set-Cookie', cookieFor(null, req));
    return resp;
  } catch (e) {
    if (e instanceof ApiError) return send({ error: e.message }, e.status || 400);
    console.error('[pos] error', e && e.code, e && e.message);
    const dbMsg = dbProblem(e);
    if (dbMsg) return send({ error: dbMsg }, 503);
    return send({ error: DEBUG ? `Server error: ${e && e.message}` : 'Something went wrong on the server. Please try again or contact the administrator.' }, 500);
  }
};
