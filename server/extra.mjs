// Release 9 routes: purchases, supplies, expense workflow, M-Pesa maintenance, user bulk actions.
// Called from api.mjs route() before the main switch. Returns a response, or null when the route is not one of these.
import { ApiError } from './lib/db.mjs';

export function makeExtra(h) {
  const { out, num, num3, round, str, trim, nul, boolStr, isDate, ymd, isDecimalUnit, needManager, needAdmin, hash, pwCheck, usernameCheck, cleanRole, mpesa, settlePayment, lastAsk, publish } = h;
  const pid = v => parseInt(v, 10) || 0;
  const like = q => '%' + trim(q).toLowerCase() + '%';
  const okDate = (v, dflt = null) => isDate(str(v)) ? str(v) : dflt;
  const checkQty = (unit, qty, name) => {
    if (qty <= 0) throw new ApiError('Enter a quantity greater than zero');
    if (!isDecimalUnit(unit) && Math.abs(qty - Math.round(qty)) > 1e-9) throw new ApiError(`${name} is counted in whole ${unit} only`);
  };

  // ============================================================ PURCHASES
  async function purchaseDetail(db, id) {
    const p = await db.one(`SELECT p.*, p.total::float AS total_f, p.paid_amount::float AS paid_f, p.order_date::text AS od, p.expected_date::text AS ed, u.full_name AS created_by
        FROM purchases p LEFT JOIN users u ON u.id = p.user_id WHERE p.id = ?`, [id]);
    if (!p) throw new ApiError('Purchase order not found', 404);
    const items = await db.all(`SELECT id, product_id, name, unit, qty::float AS qty, received_qty::float AS received_qty, returned_qty::float AS returned_qty, cost::float AS cost, line_total::float AS line_total FROM purchase_items WHERE purchase_id = ? ORDER BY id`, [id]);
    return { id: p.id, po_no: p.po_no, supplier_id: p.supplier_id, supplier_name: p.supplier_name, order_date: p.od, expected_date: p.ed, status: p.status, total: p.total_f, paid_amount: p.paid_f, notes: p.notes, created_by: p.created_by, created_at: p.created_at, items };
  }

  async function receiveInto(t, u, po, lines) {   // lines: [{item_id, qty}]; raises stock and records stock_receipts
    for (const ln of lines) {
      const it = await t.one('SELECT * FROM purchase_items WHERE id = ? AND purchase_id = ? FOR UPDATE', [ln.item_id, po.id]);
      if (!it) throw new ApiError('Line not found on this order', 404);
      const qty = num3(ln.qty); if (qty <= 0) continue;
      const left = num3(num(it.qty) - num(it.received_qty));
      if (qty > left + 1e-9) throw new ApiError(`${it.name}: only ${left} left to receive`);
      checkQty(it.unit, qty, it.name);
      await t.q('UPDATE purchase_items SET received_qty = received_qty + ? WHERE id = ?', [qty, it.id]);
      if (it.product_id) {
        const cost = num(it.cost);
        if (cost > 0) await t.q('UPDATE products SET stock = stock + ?, cost = ? WHERE id = ?', [qty, cost, it.product_id]);
        else await t.q('UPDATE products SET stock = stock + ? WHERE id = ?', [qty, it.product_id]);
        await t.q('INSERT INTO stock_receipts (product_id, product_name, qty, cost, supplier_id, supplier_name, note, user_id) VALUES (?,?,?,?,?,?,?,?)',
          [it.product_id, it.name, qty, cost, po.supplier_id, po.supplier_name, ('Purchase ' + po.po_no).slice(0, 255), u.id]);
      }
    }
    const s = await t.one('SELECT SUM(qty) AS q, SUM(received_qty) AS r FROM purchase_items WHERE purchase_id = ?', [po.id]);
    const status = num(s.r) <= 0 ? 'ordered' : num(s.r) + 1e-9 >= num(s.q) ? 'received' : 'partial';
    await t.q('UPDATE purchases SET status = ? WHERE id = ?', [status, po.id]);
  }

  async function purchaseCreate(c, u) {
    const b = c.body, items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) throw new ApiError('Add at least one product to the order');
    const sid = pid(b.supplier_id);
    const id = await c.db.tx(async t => {
      let sname = null;
      if (sid) { sname = await t.val('SELECT name FROM suppliers WHERE id = ?', [sid]); if (!sname) throw new ApiError('Supplier not found', 404); }
      const lines = []; let total = 0;
      for (const it of items) {
        const p = await t.one('SELECT id, name, unit, cost FROM products WHERE id = ?', [pid(it.product_id)]);
        if (!p) throw new ApiError('A product on the order no longer exists', 404);
        const qty = num3(it.qty); checkQty(p.unit, qty, p.name);
        const cost = round(num(it.cost ?? p.cost), 2); if (cost < 0) throw new ApiError('Cost cannot be negative');
        const lt = round(qty * cost, 2); total += lt; lines.push({ p, qty, cost, lt });
      }
      const no = 'PO-' + String(await t.val("SELECT nextval('purchase_seq')")).padStart(6, '0');
      const paid = Math.min(round(Math.max(num(b.paid_amount), 0), 2), round(total, 2));
      const pidNew = await t.val('INSERT INTO purchases (po_no, supplier_id, supplier_name, order_date, expected_date, total, paid_amount, notes, user_id) VALUES (?,?,?,?,?,?,?,?,?) RETURNING id',
        [no, sid || null, sname, okDate(b.order_date, ymd()), okDate(b.expected_date), round(total, 2), paid, trim(b.notes).slice(0, 255) || null, u.id]);
      const made = [];
      for (const l of lines) {
        const itId = await t.val('INSERT INTO purchase_items (purchase_id, product_id, name, unit, qty, cost, line_total) VALUES (?,?,?,?,?,?,?) RETURNING id', [pidNew, l.p.id, l.p.name, l.p.unit, l.qty, l.cost, l.lt]);
        made.push({ item_id: itId, qty: l.qty });
      }
      if (b.receive_now === true || b.receive_now === 'true') await receiveInto(t, u, { id: pidNew, po_no: no, supplier_id: sid || null, supplier_name: sname }, made);
      return pidNew;
    });
    return out(await purchaseDetail(c.db, id), 201);
  }

  async function purchaseList(c) {
    const id = pid(c.query.get('id'));
    if (id) return out(await purchaseDetail(c.db, id));
    const w = [], p = [], q = c.query;
    if (trim(q.get('q'))) { w.push("(LOWER(po.po_no) LIKE ? OR LOWER(COALESCE(po.supplier_name,'')) LIKE ?)"); p.push(like(q.get('q')), like(q.get('q'))); }
    if (trim(q.get('status'))) { w.push('po.status = ?'); p.push(trim(q.get('status'))); }
    if (isDate(q.get('from') || '')) { w.push('po.order_date >= ?::date'); p.push(q.get('from')); }
    if (isDate(q.get('to') || '')) { w.push('po.order_date <= ?::date'); p.push(q.get('to')); }
    return out(await c.db.all(`SELECT po.id, po.po_no, po.supplier_name, po.order_date::text AS order_date, po.expected_date::text AS expected_date, po.status, po.total::float AS total, po.paid_amount::float AS paid_amount,
        (SELECT COUNT(*) FROM purchase_items WHERE purchase_id = po.id)::int AS lines, u.full_name AS created_by
        FROM purchases po LEFT JOIN users u ON u.id = po.user_id${w.length ? ' WHERE ' + w.join(' AND ') : ''} ORDER BY po.id DESC LIMIT 500`, p));
  }

  async function purchaseOverview(c) {
    const db = c.db;
    const s = await db.one(`SELECT COUNT(*)::int AS orders,
        COUNT(*) FILTER (WHERE status = 'ordered')::int AS open_orders, COUNT(*) FILTER (WHERE status = 'partial')::int AS partial, COUNT(*) FILTER (WHERE status = 'received')::int AS received, COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
        COALESCE(SUM(total) FILTER (WHERE status <> 'cancelled'),0)::float AS value,
        COALESCE(SUM(total - paid_amount) FILTER (WHERE status <> 'cancelled'),0)::float AS unpaid,
        COALESCE(SUM(total) FILTER (WHERE status <> 'cancelled' AND order_date >= date_trunc('month', CURRENT_DATE)),0)::float AS month_value
        FROM purchases`);
    const ret = await db.one('SELECT COUNT(*)::int AS n, COALESCE(SUM(total),0)::float AS value FROM purchase_returns');
    return out({
      ...s, returns: ret.n, returns_value: ret.value,
      top_suppliers: await db.all("SELECT COALESCE(supplier_name,'No supplier') AS name, COUNT(*)::int AS orders, SUM(total)::float AS total FROM purchases WHERE status <> 'cancelled' GROUP BY 1 ORDER BY total DESC LIMIT 5"),
      overdue: await db.all("SELECT id, po_no, supplier_name, expected_date::text AS expected_date, total::float AS total FROM purchases WHERE status IN ('ordered','partial') AND expected_date < CURRENT_DATE ORDER BY expected_date LIMIT 10"),
      recent: await db.all("SELECT id, po_no, supplier_name, order_date::text AS order_date, status, total::float AS total FROM purchases ORDER BY id DESC LIMIT 8"),
    });
  }

  async function purchaseReturn(c, u) {
    const b = c.body, lines = (Array.isArray(b.items) ? b.items : []).filter(l => num3(l.qty) > 0);
    if (!lines.length) throw new ApiError('Choose at least one item and quantity to return');
    const po = await c.db.one('SELECT * FROM purchases WHERE id = ?', [pid(b.purchase_id)]);
    if (!po) throw new ApiError('Purchase order not found', 404);
    const rid = await c.db.tx(async t => {
      let total = 0; const done = [];
      for (const l of lines) {
        const it = await t.one('SELECT * FROM purchase_items WHERE id = ? AND purchase_id = ? FOR UPDATE', [pid(l.item_id), po.id]);
        if (!it) throw new ApiError('Line not found on this order', 404);
        const qty = num3(l.qty), can = num3(num(it.received_qty) - num(it.returned_qty));
        checkQty(it.unit, qty, it.name);
        if (qty > can + 1e-9) throw new ApiError(`${it.name}: only ${can} can be returned (received minus already returned)`);
        if (it.product_id) {
          const r = await t.q('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?', [qty, it.product_id, qty]);
          if (!r.rowCount) throw new ApiError(`${it.name}: not enough stock on hand to send ${qty} back`);
        }
        await t.q('UPDATE purchase_items SET returned_qty = returned_qty + ? WHERE id = ?', [qty, it.id]);
        const lt = round(qty * num(it.cost), 2); total += lt; done.push({ it, qty, lt });
      }
      const rid = await t.val('INSERT INTO purchase_returns (purchase_id, total, reason, user_id) VALUES (?,?,?,?) RETURNING id', [po.id, round(total, 2), trim(b.reason).slice(0, 255) || null, u.id]);
      for (const d of done) await t.q('INSERT INTO purchase_return_items (return_id, purchase_item_id, product_id, name, unit, qty, cost, line_total) VALUES (?,?,?,?,?,?,?,?)', [rid, d.it.id, d.it.product_id, d.it.name, d.it.unit, d.qty, d.it.cost, d.lt]);
      return rid;
    });
    return out({ ok: true, id: rid }, 201);
  }

  // ============================================================ SUPPLIES
  const supplySelect = `SELECT s.id, s.name, s.unit, s.qty::float AS qty, s.unit_cost::float AS unit_cost, s.reorder_level::float AS reorder_level, s.notes, s.active, s.category_id, s.supplier_id,
      sc.name AS category, sp.name AS supplier, (s.qty * s.unit_cost)::float AS value FROM supplies s LEFT JOIN supply_categories sc ON sc.id = s.category_id LEFT JOIN suppliers sp ON sp.id = s.supplier_id`;
  function supplyFields(b) {
    const name = trim(b.name); if (!name) throw new ApiError('Supply name is required');
    const unit = trim(b.unit).slice(0, 20) || 'pc';
    const cost = round(num(b.unit_cost), 2), re = num3(b.reorder_level);
    if (cost < 0 || re < 0) throw new ApiError('Cost and reorder level cannot be negative');
    return [name.slice(0, 150), pid(b.category_id) || null, pid(b.supplier_id) || null, unit, cost, re, trim(b.notes).slice(0, 255) || null];
  }
  async function supplyMove(t, u, supplyId, kind, qty, extra) {
    const s = await t.one('SELECT * FROM supplies WHERE id = ? FOR UPDATE', [supplyId]);
    if (!s) throw new ApiError('Supply item not found', 404);
    qty = num3(qty); checkQty(s.unit, qty, s.name);
    if (kind === 'issued') {
      if (qty > num(s.qty) + 1e-9) throw new ApiError(`Only ${num(s.qty)} ${s.unit} of ${s.name} in stock`);
      await t.q('UPDATE supplies SET qty = qty - ? WHERE id = ?', [qty, s.id]);
    } else {
      const cost = round(num(extra.cost), 2);
      await t.q(cost > 0 ? 'UPDATE supplies SET qty = qty + ?, unit_cost = ? WHERE id = ?' : 'UPDATE supplies SET qty = qty + ? WHERE id = ?', cost > 0 ? [qty, cost, s.id] : [qty, s.id]);
    }
    await t.q('INSERT INTO supply_movements (supply_id, supply_name, kind, qty, unit_cost, party, note, user_id) VALUES (?,?,?,?,?,?,?,?)',
      [s.id, s.name, kind, qty, kind === 'received' && round(num(extra.cost), 2) > 0 ? round(num(extra.cost), 2) : num(s.unit_cost), nul(extra.party), nul(trim(extra.note).slice(0, 255)), u.id]);
    return s;
  }

  async function supplyOverview(c) {
    const db = c.db;
    const s = await db.one(`SELECT COUNT(*) FILTER (WHERE active)::int AS items, COALESCE(SUM(qty * unit_cost) FILTER (WHERE active),0)::float AS value,
        COUNT(*) FILTER (WHERE active AND qty <= 0)::int AS out, COUNT(*) FILTER (WHERE active AND qty > 0 AND qty <= reorder_level)::int AS low FROM supplies`);
    return out({
      ...s, categories: await db.val('SELECT COUNT(*) FROM supply_categories'), suppliers: await db.val('SELECT COUNT(*) FROM suppliers'),
      pending_requests: await db.val("SELECT COUNT(*) FROM supply_requests WHERE status = 'pending'"),
      month_received: await db.val("SELECT COALESCE(SUM(qty * unit_cost),0)::float FROM supply_movements WHERE kind = 'received' AND created_at >= date_trunc('month', NOW())"),
      month_issued: await db.val("SELECT COALESCE(SUM(qty * unit_cost),0)::float FROM supply_movements WHERE kind = 'issued' AND created_at >= date_trunc('month', NOW())"),
      low_items: await db.all(`${supplySelect} WHERE s.active AND s.qty <= s.reorder_level ORDER BY s.qty LIMIT 10`),
      by_category: await db.all("SELECT COALESCE(sc.name,'Uncategorised') AS name, COUNT(*)::int AS items, COALESCE(SUM(s.qty * s.unit_cost),0)::float AS value FROM supplies s LEFT JOIN supply_categories sc ON sc.id = s.category_id WHERE s.active GROUP BY 1 ORDER BY value DESC"),
      recent: await db.all('SELECT id, created_at, supply_name, kind, qty::float AS qty, party FROM supply_movements ORDER BY id DESC LIMIT 8'),
    });
  }

  // ============================================================ EXPENSES
  const expSelect = `SELECT e.id, e.expense_date::text AS expense_date, e.category, e.description, e.payee, e.amount::float AS amount, e.paid_amount::float AS paid_amount, (e.amount - e.paid_amount)::float AS balance,
      e.payment_method, e.status, e.due_date::text AS due_date, e.decision_note, e.decided_at, u.full_name AS recorded_by, d.full_name AS decided_by, e.recurring_id,
      (e.due_date IS NOT NULL AND e.due_date < CURRENT_DATE AND e.amount > e.paid_amount AND e.status <> 'rejected') AS overdue
      FROM expenses e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN users d ON d.id = e.decided_by`;
  const addMonths = (d, n) => { const x = new Date(d + 'T00:00:00Z'); const day = x.getUTCDate(); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() + n); const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate(); x.setUTCDate(Math.min(day, last)); return x.toISOString().slice(0, 10); };
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const nextDue = (d, f) => f === 'daily' ? addDays(d, 1) : f === 'weekly' ? addDays(d, 7) : f === 'quarterly' ? addMonths(d, 3) : f === 'yearly' ? addMonths(d, 12) : addMonths(d, 1);
  const PAY_METHODS = ['cash', 'bank', 'mpesa'];

  async function expenseSave(c, u, m, id) {
    const b = c.body, cat = trim(b.category); if (!cat) throw new ApiError('Category is required');
    const amt = round(num(b.amount), 2); if (amt <= 0) throw new ApiError('Amount must be greater than zero');
    const pm = b.payment_method ?? 'cash'; if (!PAY_METHODS.includes(pm)) throw new ApiError('Invalid payment method');
    const date = okDate(b.expense_date, ymd()), due = okDate(b.due_date), desc = trim(b.description).slice(0, 255), payee = nul(trim(b.payee).slice(0, 120));
    if (m === 'POST') {
      const paid = Math.min(Math.max(round(num(b.paid_amount ?? amt), 2), 0), amt);
      const status = u.role === 'admin' ? 'approved' : 'pending';
      const eid = await c.db.tx(async t => {
        const eid = await t.val(`INSERT INTO expenses (expense_date, category, description, payee, amount, paid_amount, payment_method, due_date, status, user_id, decided_by, decided_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,CASE WHEN ?::text = 'approved' THEN NOW() END) RETURNING id`,
          [date, cat.slice(0, 60), desc, payee, amt, paid, pm, due, status, u.id, status === 'approved' ? u.id : null, status]);
        if (paid > 0) await t.q('INSERT INTO expense_payments (expense_id, amount, method, note, paid_on, user_id) VALUES (?,?,?,?,?,?)', [eid, paid, pm, 'Paid when recorded', date, u.id]);
        return eid;
      });
      return out({ ok: true, id: eid }, 201);
    }
    const cur = await c.db.one('SELECT paid_amount, status FROM expenses WHERE id = ?', [id]);
    if (!cur) throw new ApiError('Expense not found', 404);
    if (amt < num(cur.paid_amount)) throw new ApiError(`Amount cannot be less than what is already paid (${num(cur.paid_amount)})`);
    // An edit by a manager sends an approved expense back for approval; an admin's edit stays approved.
    const status = u.role === 'admin' ? cur.status : 'pending';
    await c.db.q('UPDATE expenses SET expense_date=?, category=?, description=?, payee=?, amount=?, payment_method=?, due_date=?, status=? WHERE id=?', [date, cat.slice(0, 60), desc, payee, amt, pm, due, status, id]);
    return out({ ok: true });
  }

  async function expenseOverview(c) {
    const db = c.db;
    const s = await db.one(`SELECT COUNT(*)::int AS count,
        COALESCE(SUM(amount) FILTER (WHERE status = 'approved'),0)::float AS approved_total,
        COALESCE(SUM(amount) FILTER (WHERE status = 'approved' AND expense_date >= date_trunc('month', CURRENT_DATE)),0)::float AS month_total,
        COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_count, COALESCE(SUM(amount) FILTER (WHERE status = 'pending'),0)::float AS pending_total,
        COUNT(*) FILTER (WHERE status = 'approved' AND amount > paid_amount)::int AS unpaid_count, COALESCE(SUM(amount - paid_amount) FILTER (WHERE status = 'approved'),0)::float AS outstanding,
        COUNT(*) FILTER (WHERE status = 'approved' AND amount > paid_amount AND due_date < CURRENT_DATE)::int AS overdue_count
        FROM expenses`);
    return out({
      ...s, recurring_active: await db.val('SELECT COUNT(*) FROM recurring_expenses WHERE active'),
      recurring_due: await db.val('SELECT COUNT(*) FROM recurring_expenses WHERE active AND next_date <= CURRENT_DATE'),
      by_category: await db.all("SELECT category, COUNT(*)::int AS count, SUM(amount)::float AS total FROM expenses WHERE status = 'approved' AND expense_date >= date_trunc('month', CURRENT_DATE) GROUP BY category ORDER BY total DESC LIMIT 6"),
      recent: await db.all(`${expSelect} ORDER BY e.id DESC LIMIT 6`),
    });
  }

  async function expenseAnalytics(c) {
    const db = c.db, ok = "status = 'approved'";
    return out({
      monthly: await db.all(`SELECT to_char(d, 'Mon YY') AS label, COALESCE(SUM(e.amount),0)::float AS total, COUNT(e.id)::int AS count
        FROM generate_series(date_trunc('month', CURRENT_DATE) - INTERVAL '5 months', date_trunc('month', CURRENT_DATE), '1 month') d
        LEFT JOIN expenses e ON date_trunc('month', e.expense_date) = d AND e.status = 'approved' GROUP BY d ORDER BY d`),
      by_category: await db.all(`SELECT category, COUNT(*)::int AS count, SUM(amount)::float AS total, AVG(amount)::float AS average FROM expenses WHERE ${ok} AND expense_date >= CURRENT_DATE - 90 GROUP BY category ORDER BY total DESC`),
      by_payment: await db.all(`SELECT payment_method, COUNT(*)::int AS count, SUM(amount)::float AS total FROM expenses WHERE ${ok} AND expense_date >= CURRENT_DATE - 90 GROUP BY payment_method ORDER BY total DESC`),
      top: await db.all(`${expSelect} WHERE e.status = 'approved' AND e.expense_date >= CURRENT_DATE - 90 ORDER BY e.amount DESC LIMIT 5`),
      sales_90: num(await db.val("SELECT COALESCE(SUM(total),0) FROM sales WHERE status = 'completed' AND created_at >= NOW() - INTERVAL '90 days'")),
      spent_90: num(await db.val(`SELECT COALESCE(SUM(amount),0) FROM expenses WHERE ${ok} AND expense_date >= CURRENT_DATE - 90`)),
      status: await db.all('SELECT status, COUNT(*)::int AS count, SUM(amount)::float AS total FROM expenses GROUP BY status'),
    });
  }

  async function recurringRun(c, u, onlyId) {
    let made = 0;
    await c.db.tx(async t => {
      const due = await t.all(`SELECT * FROM recurring_expenses WHERE active AND next_date <= CURRENT_DATE ${onlyId ? 'AND id = ?' : ''} ORDER BY id FOR UPDATE`, onlyId ? [onlyId] : []);
      for (const r of due) {
        let d = String(r.next_date).slice(0, 10), guard = 0;
        const end = r.end_date ? String(r.end_date).slice(0, 10) : null, today = ymd();
        while (d <= today && (!end || d <= end) && guard++ < 36) {   // catches up missed periods, capped at 36 at a time
          const st = u.role === 'admin' ? 'approved' : 'pending';
          await t.q(`INSERT INTO expenses (expense_date, category, description, payee, amount, paid_amount, payment_method, status, user_id, decided_by, decided_at, recurring_id) VALUES (?,?,?,?,?,0,?,?,?,?,CASE WHEN ?::text = 'approved' THEN NOW() END,?)`,
            [d, r.category, r.description, r.payee, r.amount, r.payment_method, st, u.id, st === 'approved' ? u.id : null, st, r.id]);
          made++; d = nextDue(d, r.frequency);
        }
        await t.q('UPDATE recurring_expenses SET next_date = ?, last_run = CURRENT_DATE, active = ? WHERE id = ?', [d, !(end && d > end), r.id]);
      }
    });
    return made;
  }

  // ============================================================ M-PESA / USERS
  async function mpesaRefresh(c, ids) {
    const db = c.db; let changed = 0, asked = 0;
    for (const id of ids) {
      let p = await db.one("SELECT *, EXTRACT(EPOCH FROM (NOW() - created_at))::int AS age FROM mpesa_payments WHERE id = ? AND status IN ('pending','review')", [id]);
      if (!p) continue;
      if (!mpesa.enabled()) throw new ApiError('M-Pesa is not connected, so Safaricom cannot be asked. Use Edit to correct the record by hand.');
      asked++;
      try {
        const q = await mpesa.stkQuery(p.checkout_request_id);
        if (q.done) { const r = await settlePayment(db, { checkoutRequestId: p.checkout_request_id, ok: q.ok, code: q.code, desc: q.desc, amount: null, receipt: null }); if (r && r.changed) changed++; }
        else if (p.status === 'pending' && p.age > 600) { const r = await settlePayment(db, { checkoutRequestId: p.checkout_request_id, ok: false, code: 1037, desc: 'No response from M-Pesa', amount: null, receipt: null }); if (r && r.changed) changed++; }
      } catch (e) { console.error('[pos] mpesa refresh failed:', e && e.message); }
    }
    return { asked, changed };
  }

  async function usersImport(c) {
    const rows = Array.isArray(c.body.rows) ? c.body.rows.slice(0, 500) : [], db = c.db;
    let created = 0, updated = 0; const errors = [];
    for (const [i, r] of rows.entries()) {
      const at = `Row ${i + 2}`, un = trim(r.username), fn = trim(r.full_name);
      try {
        if (!un) throw new ApiError('username is missing');
        usernameCheck(un);
        const role = cleanRole(trim(r.role).toLowerCase()), act = trim(r.active) === '' ? null : !/^(0|false|no|inactive)$/i.test(trim(r.active));
        const ex = await db.one('SELECT id, role FROM users WHERE LOWER(username) = LOWER(?)', [un]);
        if (ex) {
          if (trim(r.role) === '' ? false : ex.role === 'admin' && role !== 'admin' && (await db.val("SELECT COUNT(*) FROM users WHERE role = 'admin' AND active")) <= 1) throw new ApiError('cannot demote the last admin');
          await db.q('UPDATE users SET full_name = COALESCE(?, full_name), role = ?, active = COALESCE(?, active) WHERE id = ?', [fn || null, trim(r.role) ? role : ex.role, act === null ? null : act, ex.id]);
          if (trim(r.password)) { pwCheck(str(r.password), un); await db.q('UPDATE users SET password_hash = ? WHERE id = ?', [hash(str(r.password)), ex.id]); }
          updated++;
        } else {
          if (!fn) throw new ApiError('full_name is missing');
          if (!trim(r.password)) throw new ApiError('password is required for a new user');
          pwCheck(str(r.password), un);
          await db.q('INSERT INTO users (username, full_name, password_hash, role, active) VALUES (?,?,?,?,?)', [un, fn, hash(str(r.password)), role, act === null ? true : act]);
          created++;
        }
      } catch (e) { if (e instanceof ApiError) errors.push(`${at} (${un || 'no username'}): ${e.message}`); else throw e; }
    }
    return out({ created, updated, error_count: errors.length, errors });
  }

  // ============================================================ router
  return async function extra(c) {
    const { db, query: q, body: b, method: m } = c, r = q.get('route') || '', id = pid(q.get('id'));
    switch (`${m} ${r}`) {
      // ----- purchases -----
      case 'GET purchase_overview': await needManager(c); return purchaseOverview(c);
      case 'GET purchases': await needManager(c); return purchaseList(c);
      case 'POST purchases': return purchaseCreate(c, await needManager(c));
      case 'PUT purchases': {
        await needManager(c);
        const po = await db.one('SELECT status FROM purchases WHERE id = ?', [id]); if (!po) throw new ApiError('Purchase order not found', 404);
        if (b.action === 'cancel') {
          if (po.status !== 'ordered') throw new ApiError('Only an order with nothing received can be cancelled');
          await db.q("UPDATE purchases SET status = 'cancelled' WHERE id = ?", [id]);
        } else if (b.action === 'payment') {
          const add = round(num(b.amount), 2);
          if (add <= 0) throw new ApiError('Enter an amount greater than zero');
          await db.q('UPDATE purchases SET paid_amount = LEAST(total, paid_amount + ?) WHERE id = ?', [add, id]);
        } else await db.q('UPDATE purchases SET expected_date = ?, notes = ? WHERE id = ?', [okDate(b.expected_date), trim(b.notes).slice(0, 255) || null, id]);
        return out({ ok: true });
      }
      case 'POST purchase_receive': {
        const u = await needManager(c);
        const po = await db.one('SELECT * FROM purchases WHERE id = ?', [id]); if (!po) throw new ApiError('Purchase order not found', 404);
        if (po.status === 'cancelled') throw new ApiError('This order was cancelled');
        const lines = (Array.isArray(b.items) ? b.items : []).map(l => ({ item_id: pid(l.item_id), qty: l.qty })).filter(l => num3(l.qty) > 0);
        if (!lines.length) throw new ApiError('Enter the quantity received for at least one line');
        await db.tx(t => receiveInto(t, u, po, lines));
        return out(await purchaseDetail(db, id));
      }
      case 'DELETE purchases': {
        await needManager(c);
        const po = await db.one('SELECT status FROM purchases WHERE id = ?', [id]); if (!po) throw new ApiError('Purchase order not found', 404);
        if (!['ordered', 'cancelled'].includes(po.status)) throw new ApiError('Goods were already received on this order, so it cannot be deleted. Use a purchase return instead.', 409);
        await db.q('DELETE FROM purchases WHERE id = ?', [id]); return out({ ok: true });
      }
      case 'GET purchase_returns': {
        await needManager(c);
        const rows = await db.all(`SELECT r.id, r.created_at, r.total::float AS total, r.reason, po.po_no, po.supplier_name, u.full_name AS created_by FROM purchase_returns r JOIN purchases po ON po.id = r.purchase_id LEFT JOIN users u ON u.id = r.user_id ORDER BY r.id DESC LIMIT 300`);
        const items = rows.length ? await db.all('SELECT return_id, name, unit, qty::float AS qty, cost::float AS cost, line_total::float AS line_total FROM purchase_return_items WHERE return_id = ANY(?::int[])', [rows.map(x => x.id)]) : [];
        return out(rows.map(x => ({ ...x, items: items.filter(i => i.return_id === x.id) })));
      }
      case 'POST purchase_returns': return purchaseReturn(c, await needManager(c));

      // ----- supplies -----
      case 'GET supply_overview': await needManager(c); return supplyOverview(c);
      case 'GET supplies': {
        await needManager(c);
        const w = [], p = [];
        if (trim(q.get('q'))) { w.push("(LOWER(s.name) LIKE ? OR LOWER(COALESCE(sc.name,'')) LIKE ? OR LOWER(COALESCE(sp.name,'')) LIKE ?)"); p.push(like(q.get('q')), like(q.get('q')), like(q.get('q'))); }
        if (pid(q.get('category_id'))) { w.push('s.category_id = ?'); p.push(pid(q.get('category_id'))); }
        if (q.get('low')) w.push('s.active AND s.qty <= s.reorder_level');
        return out(await db.all(`${supplySelect}${w.length ? ' WHERE ' + w.join(' AND ') : ''} ORDER BY s.name`, p));
      }
      case 'POST supplies': {
        const u = await needManager(c); const f = supplyFields(b), qty = num3(b.qty);
        if (qty < 0) throw new ApiError('Opening quantity cannot be negative');
        await db.tx(async t => {
          const sid = await t.val('INSERT INTO supplies (name, category_id, supplier_id, unit, unit_cost, reorder_level, notes) VALUES (?,?,?,?,?,?,?) RETURNING id', f);
          if (qty > 0) await supplyMove(t, u, sid, 'received', qty, { cost: f[4], party: nul(await t.val('SELECT name FROM suppliers WHERE id = ?', [f[2]])), note: 'Opening stock' });
        });
        return out({ ok: true }, 201);
      }
      case 'PUT supplies': {
        await needManager(c); const f = supplyFields(b);
        await db.q('UPDATE supplies SET name=?, category_id=?, supplier_id=?, unit=?, unit_cost=?, reorder_level=?, notes=?, active=? WHERE id=?', [...f, boolStr(b.active ?? true) === 'true', id]);
        return out({ ok: true });
      }
      case 'DELETE supplies': {
        await needManager(c);
        if (await db.val('SELECT COUNT(*) FROM supply_movements WHERE supply_id = ?', [id])) { await db.q('UPDATE supplies SET active = FALSE WHERE id = ?', [id]); return out({ ok: true, archived: true }); }
        await db.q('DELETE FROM supplies WHERE id = ?', [id]); return out({ ok: true });
      }
      case 'GET supply_categories':
        await needManager(c);
        return out(await db.all('SELECT c.id, c.name, c.description, (SELECT COUNT(*) FROM supplies WHERE category_id = c.id)::int AS items FROM supply_categories c ORDER BY c.name'));
      case 'POST supply_categories':
      case 'PUT supply_categories': {
        await needManager(c); const name = trim(b.name); if (!name) throw new ApiError('Category name is required');
        try {
          if (m === 'POST') await db.q('INSERT INTO supply_categories (name, description) VALUES (?,?)', [name.slice(0, 80), nul(trim(b.description).slice(0, 255))]);
          else await db.q('UPDATE supply_categories SET name = ?, description = ? WHERE id = ?', [name.slice(0, 80), nul(trim(b.description).slice(0, 255)), id]);
        } catch (e) { if (e && e.code === '23505') throw new ApiError('That category already exists', 409); throw e; }
        return out({ ok: true }, m === 'POST' ? 201 : 200);
      }
      case 'DELETE supply_categories': await needManager(c); await db.q('DELETE FROM supply_categories WHERE id = ?', [id]); return out({ ok: true });
      case 'POST supply_receive': {
        const u = await needManager(c);
        await db.tx(async t => {
          const sp = pid(b.supplier_id); const name = sp ? await t.val('SELECT name FROM suppliers WHERE id = ?', [sp]) : null;
          await supplyMove(t, u, pid(b.supply_id), 'received', b.qty, { cost: b.unit_cost, party: name || nul(trim(b.party)), note: b.note });
        });
        return out({ ok: true }, 201);
      }
      case 'POST supply_issue': {
        const u = await needManager(c); if (!trim(b.issued_to)) throw new ApiError('Say who the supplies are issued to');
        await db.tx(t => supplyMove(t, u, pid(b.supply_id), 'issued', b.qty, { party: trim(b.issued_to).slice(0, 120), note: b.note }));
        return out({ ok: true }, 201);
      }
      case 'GET supply_movements': {
        await needManager(c);
        const w = [], p = [];
        if (['received', 'issued'].includes(q.get('kind'))) { w.push('m.kind = ?'); p.push(q.get('kind')); }
        if (trim(q.get('q'))) { w.push("(LOWER(m.supply_name) LIKE ? OR LOWER(COALESCE(m.party,'')) LIKE ?)"); p.push(like(q.get('q')), like(q.get('q'))); }
        return out(await db.all(`SELECT m.id, m.created_at, m.supply_name, m.kind, m.qty::float AS qty, s.unit, m.unit_cost::float AS unit_cost, (m.qty * m.unit_cost)::float AS value, m.party, m.note, u.full_name AS by_user
          FROM supply_movements m LEFT JOIN supplies s ON s.id = m.supply_id LEFT JOIN users u ON u.id = m.user_id${w.length ? ' WHERE ' + w.join(' AND ') : ''} ORDER BY m.id DESC LIMIT 500`, p));
      }
      case 'GET supply_requests': {
        await needManager(c);
        return out(await db.all(`SELECT r.id, r.supply_id, r.supply_name, r.qty::float AS qty, s.unit, s.qty::float AS on_hand, r.needed_by::text AS needed_by, r.reason, r.status, r.decision_note, r.created_at, rq.full_name AS requested_by, dc.full_name AS decided_by
          FROM supply_requests r LEFT JOIN supplies s ON s.id = r.supply_id LEFT JOIN users rq ON rq.id = r.requested_by LEFT JOIN users dc ON dc.id = r.decided_by ORDER BY (r.status = 'pending') DESC, r.id DESC LIMIT 300`));
      }
      case 'POST supply_requests': {
        const u = await needManager(c);
        const s = await db.one('SELECT id, name, unit FROM supplies WHERE id = ?', [pid(b.supply_id)]); if (!s) throw new ApiError('Choose a supply item', 404);
        const qty = num3(b.qty); checkQty(s.unit, qty, s.name);
        await db.q('INSERT INTO supply_requests (supply_id, supply_name, qty, needed_by, reason, requested_by) VALUES (?,?,?,?,?,?)', [s.id, s.name, qty, okDate(b.needed_by), nul(trim(b.reason).slice(0, 255)), u.id]);
        return out({ ok: true }, 201);
      }
      case 'PUT supply_requests': {
        const u = await needManager(c);
        const rq = await db.one('SELECT * FROM supply_requests WHERE id = ?', [id]); if (!rq) throw new ApiError('Request not found', 404);
        const act = b.action, note = nul(trim(b.note).slice(0, 255));
        if (act === 'approve' || act === 'reject') {
          if (rq.status !== 'pending') throw new ApiError('This request was already decided');
          await db.q('UPDATE supply_requests SET status = ?, decided_by = ?, decision_note = ?, updated_at = NOW() WHERE id = ?', [act === 'approve' ? 'approved' : 'rejected', u.id, note, id]);
        } else if (act === 'fulfil') {
          if (!['approved', 'pending'].includes(rq.status)) throw new ApiError('Only an open request can be fulfilled');
          if (!rq.supply_id) throw new ApiError('The supply item no longer exists');
          const to = trim(b.issued_to) || str(await db.val('SELECT full_name FROM users WHERE id = ?', [rq.requested_by])) || 'Requester';
          await db.tx(async t => {
            await supplyMove(t, u, rq.supply_id, 'issued', rq.qty, { party: to, note: 'Request #' + id });
            await t.q("UPDATE supply_requests SET status = 'fulfilled', decided_by = ?, decision_note = COALESCE(?, decision_note), updated_at = NOW() WHERE id = ?", [u.id, note, id]);
          });
        } else throw new ApiError('Unknown action');
        return out({ ok: true });
      }
      case 'DELETE supply_requests': {
        const u = await needManager(c);
        const rq = await db.one('SELECT requested_by, status FROM supply_requests WHERE id = ?', [id]); if (!rq) return out({ ok: true });
        if (rq.status === 'fulfilled') throw new ApiError('A fulfilled request is kept for the record', 409);
        if (rq.requested_by !== u.id && u.role !== 'admin') throw new ApiError('Only the person who made the request (or an admin) can delete it', 403);
        await db.q('DELETE FROM supply_requests WHERE id = ?', [id]); return out({ ok: true });
      }

      // ----- expenses -----
      case 'GET expense_overview': await needManager(c); return expenseOverview(c);
      case 'GET expense_analytics': await needManager(c); return expenseAnalytics(c);
      case 'GET expense_list': {   // richer list used by All / Approval / Outstanding
        await needManager(c);
        const w = [], p = [];
        if (isDate(q.get('from') || '')) { w.push('e.expense_date >= ?::date'); p.push(q.get('from')); }
        if (isDate(q.get('to') || '')) { w.push('e.expense_date <= ?::date'); p.push(q.get('to')); }
        if (['pending', 'approved', 'rejected'].includes(q.get('status'))) { w.push('e.status = ?'); p.push(q.get('status')); }
        if (q.get('outstanding')) w.push("e.amount > e.paid_amount AND e.status = 'approved'");
        if (trim(q.get('q'))) { w.push("(LOWER(e.description) LIKE ? OR LOWER(e.category) LIKE ? OR LOWER(COALESCE(e.payee,'')) LIKE ?)"); p.push(like(q.get('q')), like(q.get('q')), like(q.get('q'))); }
        return out(await db.all(`${expSelect}${w.length ? ' WHERE ' + w.join(' AND ') : ''} ORDER BY ${q.get('outstanding') ? 'e.due_date NULLS LAST, e.id' : 'e.expense_date DESC, e.id DESC'} LIMIT 1000`, p));
      }
      case 'POST expense_save': return expenseSave(c, await needManager(c), 'POST', 0);
      case 'PUT expense_save': return expenseSave(c, await needManager(c), 'PUT', id);
      case 'PUT expense_decision': {
        const u = await needAdmin(c);
        const ids = (Array.isArray(b.ids) ? b.ids : [id]).map(pid).filter(Boolean), st = b.status;
        if (!['approved', 'rejected', 'pending'].includes(st)) throw new ApiError('Invalid decision');
        if (st === 'rejected' && !trim(b.note)) throw new ApiError('Please give a reason for rejecting');
        if (!ids.length) throw new ApiError('Nothing selected');
        await db.q('UPDATE expenses SET status = ?, decided_by = ?, decided_at = NOW(), decision_note = ? WHERE id = ANY(?::int[])', [st, u.id, nul(trim(b.note).slice(0, 255)), ids]);
        return out({ ok: true, count: ids.length });
      }
      case 'GET expense_payments': {
        await needManager(c);
        const w = [], p = [];
        if (pid(q.get('expense_id'))) { w.push('p.expense_id = ?'); p.push(pid(q.get('expense_id'))); }
        if (isDate(q.get('from') || '')) { w.push('p.paid_on >= ?::date'); p.push(q.get('from')); }
        if (isDate(q.get('to') || '')) { w.push('p.paid_on <= ?::date'); p.push(q.get('to')); }
        return out(await db.all(`SELECT p.id, p.expense_id, p.amount::float AS amount, p.method, p.reference, p.note, p.paid_on::text AS paid_on, p.created_at, e.category, e.description, e.payee, u.full_name AS by_user
          FROM expense_payments p JOIN expenses e ON e.id = p.expense_id LEFT JOIN users u ON u.id = p.user_id${w.length ? ' WHERE ' + w.join(' AND ') : ''} ORDER BY p.paid_on DESC, p.id DESC LIMIT 500`, p));
      }
      case 'POST expense_payment': {
        const u = await needManager(c);
        const amt = round(num(b.amount), 2); if (amt <= 0) throw new ApiError('Enter an amount greater than zero');
        const method = PAY_METHODS.includes(b.method) ? b.method : 'cash';
        await db.tx(async t => {
          const e = await t.one('SELECT amount, paid_amount, status FROM expenses WHERE id = ? FOR UPDATE', [pid(b.expense_id)]);
          if (!e) throw new ApiError('Expense not found', 404);
          if (e.status === 'rejected') throw new ApiError('A rejected expense cannot be paid');
          if (amt > round(num(e.amount) - num(e.paid_amount), 2) + 1e-9) throw new ApiError(`That is more than the balance (${round(num(e.amount) - num(e.paid_amount), 2)})`);
          await t.q('INSERT INTO expense_payments (expense_id, amount, method, reference, note, paid_on, user_id) VALUES (?,?,?,?,?,?,?)', [pid(b.expense_id), amt, method, nul(trim(b.reference).slice(0, 60)), nul(trim(b.note).slice(0, 255)), okDate(b.paid_on, ymd()), u.id]);
          await t.q('UPDATE expenses SET paid_amount = paid_amount + ? WHERE id = ?', [amt, pid(b.expense_id)]);
        });
        return out({ ok: true }, 201);
      }
      case 'DELETE expense_payment': {
        await needManager(c);
        await db.tx(async t => {
          const p = await t.one('SELECT expense_id, amount FROM expense_payments WHERE id = ?', [id]); if (!p) return;
          await t.q('DELETE FROM expense_payments WHERE id = ?', [id]);
          await t.q('UPDATE expenses SET paid_amount = GREATEST(0, paid_amount - ?) WHERE id = ?', [p.amount, p.expense_id]);
        });
        return out({ ok: true });
      }
      case 'GET recurring_expenses': await needManager(c); return out(await db.all("SELECT id, category, description, payee, amount::float AS amount, payment_method, frequency, next_date::text AS next_date, end_date::text AS end_date, active, last_run::text AS last_run, (active AND next_date <= CURRENT_DATE) AS due FROM recurring_expenses ORDER BY active DESC, next_date"));
      case 'POST recurring_expenses':
      case 'PUT recurring_expenses': {
        const u = await needManager(c);
        const cat = trim(b.category); if (!cat) throw new ApiError('Category is required');
        const amt = round(num(b.amount), 2); if (amt <= 0) throw new ApiError('Amount must be greater than zero');
        const fr = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'].includes(b.frequency) ? b.frequency : 'monthly';
        const pm = PAY_METHODS.includes(b.payment_method) ? b.payment_method : 'cash';
        const f = [cat.slice(0, 60), trim(b.description).slice(0, 255), nul(trim(b.payee).slice(0, 120)), amt, pm, fr, okDate(b.next_date, ymd()), okDate(b.end_date)];
        if (m === 'POST') await db.q('INSERT INTO recurring_expenses (category, description, payee, amount, payment_method, frequency, next_date, end_date, user_id) VALUES (?,?,?,?,?,?,?,?,?)', [...f, u.id]);
        else await db.q('UPDATE recurring_expenses SET category=?, description=?, payee=?, amount=?, payment_method=?, frequency=?, next_date=?, end_date=?, active=? WHERE id=?', [...f, boolStr(b.active ?? true) === 'true', id]);
        return out({ ok: true }, m === 'POST' ? 201 : 200);
      }
      case 'DELETE recurring_expenses': await needManager(c); await db.q('DELETE FROM recurring_expenses WHERE id = ?', [id]); return out({ ok: true });
      case 'POST recurring_run': { const u = await needManager(c); return out({ ok: true, created: await recurringRun(c, u, id) }); }

      // ----- M-Pesa maintenance -----
      case 'GET mpesa_overview': {
        await needManager(c);
        const s = await db.one(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'paid')::int AS paid, COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
          COUNT(*) FILTER (WHERE status IN ('failed','cancelled'))::int AS failed, COUNT(*) FILTER (WHERE status = 'review')::int AS review,
          COALESCE(SUM(amount) FILTER (WHERE status = 'paid'),0)::float AS received,
          COALESCE(SUM(amount) FILTER (WHERE status = 'paid' AND created_at::date = CURRENT_DATE),0)::float AS today,
          COALESCE(SUM(amount) FILTER (WHERE status = 'paid' AND created_at >= date_trunc('month', NOW())),0)::float AS month FROM mpesa_payments`);
        return out({ ...s, enabled: mpesa.enabled(), env: mpesa.config().env,
          daily: await db.all(`SELECT to_char(d, 'DD Mon') AS label, COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'paid'),0)::float AS total FROM generate_series(CURRENT_DATE - 13, CURRENT_DATE, '1 day') d LEFT JOIN mpesa_payments p ON p.created_at::date = d::date GROUP BY d ORDER BY d`),
          top_cashiers: await db.all("SELECT COALESCE(u.full_name,'—') AS name, COUNT(*)::int AS count, SUM(p.amount)::float AS total FROM mpesa_payments p LEFT JOIN users u ON u.id = p.user_id WHERE p.status = 'paid' GROUP BY 1 ORDER BY total DESC LIMIT 5") });
      }
      case 'PUT mpesa_payments': {   // edit: phone, M-Pesa code, note. The amount and the sale link are never changed here.
        await needManager(c);
        const p = await db.one('SELECT id FROM mpesa_payments WHERE id = ?', [id]); if (!p) throw new ApiError('Payment not found', 404);
        const phone = trim(b.phone).replace(/[^0-9]/g, ''); if (phone && !/^2547\d{8}$|^2541\d{8}$/.test(phone)) throw new ApiError('Phone must look like 2547XXXXXXXX');
        const code = trim(b.mpesa_receipt).toUpperCase(); if (code && !/^[A-Z0-9]{8,12}$/.test(code)) throw new ApiError('M-Pesa code must be 8 to 12 letters and numbers');
        await db.q('UPDATE mpesa_payments SET phone = COALESCE(?, phone), mpesa_receipt = ?, result_desc = ?, updated_at = NOW() WHERE id = ?', [phone || null, code || null, nul(trim(b.result_desc).slice(0, 255)), id]);
        return out({ ok: true });
      }
      case 'POST mpesa_refresh': {   // update: ask Safaricom again about one payment, or every waiting one
        await needManager(c);
        const ids = id ? [id] : (await db.all("SELECT id FROM mpesa_payments WHERE status IN ('pending','review') ORDER BY id DESC LIMIT 30")).map(x => x.id);
        return out({ ok: true, ...(await mpesaRefresh(c, ids)) });
      }
      case 'DELETE mpesa_payments': {
        const u = await needManager(c);
        const p = await db.one('SELECT status, sale_id FROM mpesa_payments WHERE id = ?', [id]); if (!p) return out({ ok: true });
        if (p.status === 'pending') throw new ApiError('This payment is still waiting for the customer. Update it first, or wait for it to expire.', 409);
        if ((p.status === 'paid' || p.sale_id) && u.role !== 'admin') throw new ApiError('Only an admin can delete a payment that was received. The sale is not deleted.', 403);
        await db.q('DELETE FROM mpesa_payments WHERE id = ?', [id]); return out({ ok: true });
      }

      // ----- users: bulk activate / deactivate / delete, import -----
      case 'POST users_status': {
        const a = await needAdmin(c);
        const ids = (Array.isArray(b.ids) ? b.ids : []).map(pid).filter(x => x && x !== Number(a.id));
        if (!ids.length) throw new ApiError('Select at least one other user (you cannot change your own status)');
        const active = b.active === true || b.active === 'true';
        if (!active && !(await db.val("SELECT COUNT(*) FROM users WHERE role = 'admin' AND active AND id <> ALL(?::int[])", [ids]))) throw new ApiError('At least one active admin must remain');
        const r = await db.q('UPDATE users SET active = ? WHERE id = ANY(?::int[])', [active, ids]);
        return out({ ok: true, count: r.rowCount });
      }
      case 'POST users_delete': {
        const a = await needAdmin(c);
        const ids = (Array.isArray(b.ids) ? b.ids : []).map(pid).filter(x => x && x !== Number(a.id));
        let deleted = 0; const blocked = [];
        for (const uid of ids) {
          const un = await db.val('SELECT username FROM users WHERE id = ?', [uid]); if (!un) continue;
          try { await db.q('DELETE FROM users WHERE id = ?', [uid]); deleted++; }
          catch (e) { if (e && e.code === '23503') blocked.push(un); else throw e; }
        }
        return out({ ok: true, deleted, blocked });
      }
      case 'POST users_import': await needAdmin(c); return usersImport(c);
    }
    return null;
  };
}
