'use strict';
// Release 9 screens: Purchase, Suppliers (supplies), Expenses, M-Pesa and Users sub-pages.
// Loaded after app.js and pos-extra.js; it replaces VIEWS.* entries and relies on their helpers (api, modal, formModal, importDialog, csvDownload ...).

const mNum = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const pageTabs = v => `<div class="pg-tabs">${SUBS[v].map(([k, l]) => `<button type="button" data-pt="${k}" class="${k === S.sub ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>`;
const bindTabs = v => document.querySelectorAll('[data-pt]').forEach(b => b.onclick = () => go(v, b.dataset.pt));
const subTitle = v => (SUBS[v].find(x => x[0] === S.sub) || SUBS[v][0])[1];
const pageHead = (v, right = '') => `<div class="head"><h2>${esc(subTitle(v))}</h2><div>${right}</div></div>${pageTabs(v)}`;
const stats = cards => `<div class="grid g4" style="margin-bottom:12px">${cards.join('')}</div>`;
const optList = (rows, label = 'name', blank) => [...(blank ? [{ value: '', label: blank }] : []), ...rows.map(r => ({ value: r.id, label: typeof label === 'function' ? label(r) : r[label] }))];
const selectHtml = (id, opts, val = '') => `<select id="${id}">${opts.map(o => `<option value="${esc(o.value)}" ${String(o.value) === String(val) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
const barList = (rows, nameKey, valKey, fmt = money) => { const max = Math.max(1, ...rows.map(r => mNum(r[valKey]))); return rows.map(r => `<div class="bar-row"><span class="bn" title="${esc(r[nameKey])}">${esc(r[nameKey])}</span><span class="bt"><i style="width:${Math.max(2, mNum(r[valKey]) / max * 100)}%"></i></span><b>${fmt(r[valKey])}</b></div>`).join('') || '<div class="empty">No data yet</div>'; };
const tbl = (cols, rows, empty = 'Nothing here yet') => `<table><tr>${cols.map(c => `<th class="${c.r ? 'r' : ''} ${c.cls || ''}">${c.h}</th>`).join('')}</tr>${rows.map(r => `<tr>${cols.map(c => `<td class="${c.r ? 'r' : ''}">${c.f(r)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length}" class="empty">${esc(empty)}</td></tr>`}</table>`;
const ST_BADGE = { ordered: ['warn', 'Ordered'], partial: ['warn', 'Part received'], received: ['ok', 'Received'], cancelled: ['', 'Cancelled'], pending: ['warn', 'Pending'], approved: ['ok', 'Approved'], rejected: ['bad', 'Rejected'], fulfilled: ['ok', 'Fulfilled'] };
const stB = s => { const b = ST_BADGE[s] || ['', s]; return `<span class="badge ${b[0]}">${esc(b[1])}</span>`; };
const payState = r => r.status === 'rejected' ? '' : r.balance <= 0.004 ? '<span class="badge ok">Paid</span>' : r.paid_amount > 0 ? '<span class="badge warn">Part paid</span>' : '<span class="badge bad">Unpaid</span>';
const ask = (msg, dflt = '') => { const v = prompt(msg, dflt); return v === null ? null : v.trim(); };
const dateFilter = (first = true) => `<label>From</label><input type="date" id="from" value="${first ? today().slice(0, 8) + '01' : ''}"><label>To</label><input type="date" id="to" value="${first ? today() : ''}">`;

// ================================================================== PURCHASE
function viewPurchase() { return ({ overview: pOverview, new: pNew, orders: pOrders, returns: pReturns }[S.sub] || pOverview)(); }
async function pOverview() {
  const d = await api('purchase_overview');
  $('#main').innerHTML = pageHead('purchase', '<button class="btn" id="nw">+ New purchase</button>') + stats([
    statCard('Purchase orders', d.orders, `${d.open_orders} open · ${d.partial} part received`), statCard('Total ordered', money(d.value), 'excluding cancelled'),
    statCard('Unpaid to suppliers', money(d.unpaid)), statCard('This month', money(d.month_value)),
    statCard('Received orders', d.received), statCard('Cancelled', d.cancelled), statCard('Purchase returns', d.returns, money(d.returns_value) + ' returned'), statCard('Overdue deliveries', d.overdue.length)]) +
    `<div class="grid g2"><div class="card"><b>Top suppliers</b><div style="margin-top:8px">${barList(d.top_suppliers, 'name', 'total')}</div></div>
    <div class="card"><b>Overdue deliveries</b>${tbl([{ h: 'Order', f: r => `<a href="#" data-po="${r.id}">${esc(r.po_no)}</a>` }, { h: 'Supplier', f: r => esc(r.supplier_name || '—') }, { h: 'Expected', f: r => esc(r.expected_date) }], d.overdue, 'Nothing overdue')}</div></div>
    <div class="card" style="margin-top:12px"><b>Recent orders</b>${tbl([{ h: 'Order', f: r => `<a href="#" data-po="${r.id}">${esc(r.po_no)}</a>` }, { h: 'Date', f: r => esc(r.order_date) }, { h: 'Supplier', f: r => esc(r.supplier_name || '—') }, { h: 'Status', f: r => stB(r.status) }, { h: 'Total', r: 1, f: r => money(r.total) }], d.recent, 'No purchase orders yet')}</div>`;
  bindTabs('purchase'); $('#nw').onclick = () => go('purchase', 'new');
  document.querySelectorAll('[data-po]').forEach(a => a.onclick = e => { e.preventDefault(); showPO(+a.dataset.po, () => pOverview()); });
}

async function pNew() {
  const [prods, sups] = await Promise.all([api('products'), api('suppliers')]);
  let lines = [{ product_id: '', qty: 1, cost: '' }];
  $('#main').innerHTML = pageHead('purchase') + `<div class="card"><div class="grid g4">
    <div class="field"><label>Supplier</label>${selectHtml('p_sup', optList(sups, 'name', '— No supplier —'))}</div>
    <div class="field"><label>Order date</label><input type="date" id="p_od" value="${today()}"></div>
    <div class="field"><label>Expected delivery</label><input type="date" id="p_ed"></div>
    <div class="field"><label>Notes</label><input id="p_nt" maxlength="255" placeholder="Optional"></div></div>
    <table class="lines"><tr><th>Product</th><th style="width:110px">Qty</th><th style="width:130px">Unit cost</th><th class="r" style="width:130px">Line total</th><th style="width:44px"></th></tr><tbody id="p_lines"></tbody></table>
    <div style="margin:8px 0"><button class="btn sec sm" id="p_add">+ Add product</button></div>
    <div class="grid g4"><div class="field"><label>Paid to supplier now</label><input type="number" id="p_paid" min="0" step="0.01" value="0"></div>
    <div class="field chk" style="align-self:end"><input type="checkbox" id="p_recv"><label for="p_recv" style="margin:0">Goods already received (add to stock now)</label></div>
    <div style="align-self:end;font-size:18px"><b>Total: <span id="p_tot">${money(0)}</span></b></div>
    <div style="align-self:end;text-align:right"><button class="btn" id="p_save">Save purchase order</button></div></div></div>`;
  bindTabs('purchase');
  const prodOf = id => prods.find(p => String(p.id) === String(id));
  const total = () => lines.reduce((a, l) => a + mNum(l.qty) * mNum(l.cost), 0);
  const draw = () => {
    $('#p_lines').innerHTML = lines.map((l, i) => `<tr><td><select data-i="${i}" data-f="product_id"><option value="">Choose product…</option>${prods.map(p => `<option value="${p.id}" ${String(p.id) === String(l.product_id) ? 'selected' : ''}>${esc(p.name)} (${esc(p.unit)})</option>`).join('')}</select></td>
      <td><input type="number" min="0" step="${prodOf(l.product_id) && !isDec(prodOf(l.product_id).unit) ? 1 : 0.001}" data-i="${i}" data-f="qty" value="${esc(l.qty)}"></td>
      <td><input type="number" min="0" step="0.01" data-i="${i}" data-f="cost" value="${esc(l.cost)}"></td><td class="r" id="lt${i}">${money(mNum(l.qty) * mNum(l.cost))}</td>
      <td><button class="btn bad sm" data-rm="${i}" ${lines.length < 2 ? 'disabled' : ''}>×</button></td></tr>`).join('');
    $('#p_tot').textContent = money(total());
    document.querySelectorAll('#p_lines [data-f]').forEach(el => el.oninput = el.onchange = () => {
      const i = +el.dataset.i, f = el.dataset.f; lines[i][f] = el.value;
      if (f === 'product_id') { const p = prodOf(el.value); lines[i].cost = p ? p.cost : ''; draw(); return; }
      $('#lt' + i).textContent = money(mNum(lines[i].qty) * mNum(lines[i].cost)); $('#p_tot').textContent = money(total());
    });
    document.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { lines.splice(+b.dataset.rm, 1); draw(); });
  };
  draw();
  $('#p_add').onclick = () => { lines.push({ product_id: '', qty: 1, cost: '' }); draw(); };
  $('#p_save').onclick = guard(async () => {
    const items = lines.filter(l => l.product_id && mNum(l.qty) > 0).map(l => ({ product_id: +l.product_id, qty: mNum(l.qty), cost: mNum(l.cost) }));
    if (!items.length) return toast('Choose at least one product and quantity', true);
    const r = await api('purchases', { method: 'POST', body: { supplier_id: $('#p_sup').value, order_date: $('#p_od').value, expected_date: $('#p_ed').value, notes: $('#p_nt').value, paid_amount: $('#p_paid').value, receive_now: $('#p_recv').checked, items } });
    toast(`Purchase order ${r.po_no} saved`); go('purchase', 'orders');
  });
}

async function pOrders() {
  $('#main').innerHTML = pageHead('purchase', '<button class="btn" id="nw">+ New purchase</button>') + `<div class="tools" style="margin-bottom:12px">${dateFilter(false)}
    <input id="q" placeholder="Search order no. or supplier…" style="width:230px"><select id="st"><option value="">All statuses</option>${['ordered', 'partial', 'received', 'cancelled'].map(s => `<option value="${s}">${ST_BADGE[s][1]}</option>`).join('')}</select>
    <button class="btn" id="go">Search</button><button class="btn sec" id="ex">Export CSV</button></div><div class="card" id="tbl"></div>`;
  bindTabs('purchase'); $('#nw').onclick = () => go('purchase', 'new');
  let rows = [];
  const load = guard(async () => {
    rows = await api('purchases', { params: { q: $('#q').value, status: $('#st').value, from: $('#from').value, to: $('#to').value } });
    $('#tbl').innerHTML = tbl([{ h: 'Order', f: r => `<b>${esc(r.po_no)}</b>` }, { h: 'Date', f: r => esc(r.order_date) }, { h: 'Supplier', f: r => esc(r.supplier_name || '—') }, { h: 'Expected', f: r => esc(r.expected_date || '—') }, { h: 'Lines', r: 1, f: r => r.lines },
      { h: 'Total', r: 1, f: r => money(r.total) }, { h: 'Paid', r: 1, f: r => money(r.paid_amount) }, { h: 'Status', f: r => stB(r.status) },
      { h: 'Actions', r: 1, f: r => `<button class="btn sec sm" data-v="${r.id}">View</button> ${['ordered', 'partial'].includes(r.status) ? `<button class="btn sm" data-r="${r.id}">Receive</button>` : ''} ${['ordered', 'cancelled'].includes(r.status) ? `<button class="btn bad sm" data-d="${r.id}">Delete</button>` : ''}` }], rows, 'No purchase orders found');
    document.querySelectorAll('[data-v]').forEach(b => b.onclick = () => showPO(+b.dataset.v, load));
    document.querySelectorAll('[data-r]').forEach(b => b.onclick = guard(async () => receiveModal(await api('purchases', { params: { id: b.dataset.r } }), load)));
    document.querySelectorAll('[data-d]').forEach(b => b.onclick = guard(async () => { if (!confirm('Delete this purchase order?')) return; await api('purchases', { method: 'DELETE', params: { id: b.dataset.d } }); toast('Order deleted'); load(); }));
  });
  $('#go').onclick = load; $('#q').onkeydown = e => { if (e.key === 'Enter') load(); };
  $('#ex').onclick = () => csvDownload('purchase-orders.csv', [{ h: 'Order', k: 'po_no' }, { h: 'Date', k: 'order_date' }, { h: 'Supplier', k: 'supplier_name' }, { h: 'Expected', k: 'expected_date' }, { h: 'Total', k: 'total' }, { h: 'Paid', k: 'paid_amount' }, { h: 'Status', k: 'status' }], rows);
  load();
}

function showPO(id, done) {
  guard(async () => {
    const po = await api('purchases', { params: { id } }), bal = po.total - po.paid_amount;
    const m = modal(`<h3>${esc(po.po_no)} ${stB(po.status)}</h3><p style="color:var(--muted);margin-top:0">${esc(po.supplier_name || 'No supplier')} · ordered ${esc(po.order_date)}${po.expected_date ? ' · expected ' + esc(po.expected_date) : ''}${po.notes ? '<br>' + esc(po.notes) : ''}</p>
      ${tbl([{ h: 'Product', f: r => esc(r.name) }, { h: 'Ordered', r: 1, f: r => qfmt(r.qty) + ' ' + esc(r.unit) }, { h: 'Received', r: 1, f: r => qfmt(r.received_qty) }, { h: 'Returned', r: 1, f: r => qfmt(r.returned_qty) }, { h: 'Cost', r: 1, f: r => money(r.cost) }, { h: 'Total', r: 1, f: r => money(r.line_total) }], po.items)}
      <p style="text-align:right;margin:8px 0"><b>Total ${money(po.total)}</b> · Paid ${money(po.paid_amount)} · <b class="${bal > 0.004 ? 'bad' : ''}">Balance ${money(bal)}</b></p>
      <div class="actions"><button class="btn sec" data-x>Close</button>${po.status === 'ordered' ? '<button class="btn bad" data-c>Cancel order</button>' : ''}${bal > 0.004 && po.status !== 'cancelled' ? '<button class="btn sec" data-p>Record payment</button>' : ''}${['ordered', 'partial'].includes(po.status) ? '<button class="btn" data-r>Receive goods</button>' : ''}</div>`, true);
    const again = () => { m.close(); if (done) done(); };
    $('[data-x]', m.el).onclick = m.close;
    const c = $('[data-c]', m.el); if (c) c.onclick = guard(async () => { if (!confirm('Cancel this order?')) return; await api('purchases', { method: 'PUT', params: { id }, body: { action: 'cancel' } }); toast('Order cancelled'); again(); });
    const p = $('[data-p]', m.el); if (p) p.onclick = guard(async () => { const v = ask('Amount paid to the supplier:', bal.toFixed(2)); if (!v) return; await api('purchases', { method: 'PUT', params: { id }, body: { action: 'payment', amount: v } }); toast('Payment recorded'); again(); });
    const r = $('[data-r]', m.el); if (r) r.onclick = () => { m.close(); receiveModal(po, done); };
  })();
}
function receiveModal(po, done) {
  const open = po.items.filter(i => i.qty - i.received_qty > 1e-9);
  const m = modal(`<h3>Receive goods: ${esc(po.po_no)}</h3><p style="color:var(--muted);margin-top:0">Enter what actually arrived. Stock goes up and the cost price is updated.</p>
    ${tbl([{ h: 'Product', f: r => esc(r.name) }, { h: 'Still to receive', r: 1, f: r => qfmt(r.qty - r.received_qty) + ' ' + esc(r.unit) }, { h: 'Receiving now', r: 1, f: r => `<input type="number" min="0" step="${isDec(r.unit) ? 0.001 : 1}" max="${r.qty - r.received_qty}" data-i="${r.id}" value="${qfmt(r.qty - r.received_qty)}" style="width:100px">` }], open)}
    <div class="actions"><button class="btn sec" data-x>Cancel</button><button class="btn" data-ok>Receive</button></div>`, true);
  $('[data-x]', m.el).onclick = m.close;
  $('[data-ok]', m.el).onclick = guard(async () => {
    const items = [...m.el.querySelectorAll('[data-i]')].map(e => ({ item_id: +e.dataset.i, qty: e.value })).filter(x => mNum(x.qty) > 0);
    await api('purchase_receive', { method: 'POST', params: { id: po.id }, body: { items } }); toast('Goods received into stock'); m.close(); if (done) done();
  });
}

async function pReturns() {
  const rows = await api('purchase_returns');
  $('#main').innerHTML = pageHead('purchase', '<button class="btn" id="nr">+ New purchase return</button> <button class="btn sec" id="ex">Export CSV</button>') +
    `<div class="card">${tbl([{ h: 'Return', f: r => '#' + r.id }, { h: 'Date', f: r => esc(fdt(r.created_at)) }, { h: 'Order', f: r => esc(r.po_no) }, { h: 'Supplier', f: r => esc(r.supplier_name || '—') },
      { h: 'Items', f: r => r.items.map(i => `${esc(i.name)} × ${qfmt(i.qty)}`).join('<br>') }, { h: 'Reason', f: r => esc(r.reason || '—') }, { h: 'By', f: r => esc(r.created_by || '—') }, { h: 'Credit value', r: 1, f: r => money(r.total) }], rows, 'No purchase returns yet')}</div>`;
  bindTabs('purchase');
  $('#ex').onclick = () => csvDownload('purchase-returns.csv', [{ h: 'Return', k: 'id' }, { h: 'Date', k: 'created_at' }, { h: 'Order', k: 'po_no' }, { h: 'Supplier', k: 'supplier_name' }, { h: 'Items', csv: r => r.items.map(i => `${i.name} x ${i.qty}`).join('; ') }, { h: 'Reason', k: 'reason' }, { h: 'Credit value', k: 'total' }], rows);
  $('#nr').onclick = guard(async () => {
    const pos = (await api('purchases')).filter(p => ['received', 'partial'].includes(p.status));
    if (!pos.length) return toast('No received purchase orders to return goods from', true);
    const m = modal(`<h3>New purchase return</h3><div class="field"><label>Purchase order</label>${selectHtml('r_po', optList(pos, r => `${r.po_no} · ${r.supplier_name || 'No supplier'} · ${r.order_date}`, 'Choose an order…'))}</div><div id="r_body"></div>
      <div class="field"><label>Reason</label><input id="r_reason" maxlength="255" placeholder="e.g. Damaged, expired, wrong item"></div>
      <div class="actions"><button class="btn sec" data-x>Cancel</button><button class="btn" data-ok disabled>Save return</button></div>`, true);
    $('[data-x]', m.el).onclick = m.close;
    $('#r_po', m.el).onchange = guard(async e => {
      $('[data-ok]', m.el).disabled = true; if (!e.target.value) { $('#r_body', m.el).innerHTML = ''; return; }
      const po = await api('purchases', { params: { id: e.target.value } }), can = po.items.filter(i => i.received_qty - i.returned_qty > 1e-9);
      $('#r_body', m.el).innerHTML = tbl([{ h: 'Product', f: r => esc(r.name) }, { h: 'Can return', r: 1, f: r => qfmt(r.received_qty - r.returned_qty) + ' ' + esc(r.unit) }, { h: 'Return qty', r: 1, f: r => `<input type="number" min="0" step="${isDec(r.unit) ? 0.001 : 1}" max="${r.received_qty - r.returned_qty}" data-i="${r.id}" value="0" style="width:100px">` }], can, 'Nothing left to return on this order');
      $('[data-ok]', m.el).disabled = !can.length;
    });
    $('[data-ok]', m.el).onclick = guard(async () => {
      const items = [...m.el.querySelectorAll('[data-i]')].map(x => ({ item_id: +x.dataset.i, qty: x.value })).filter(x => mNum(x.qty) > 0);
      await api('purchase_returns', { method: 'POST', body: { purchase_id: $('#r_po', m.el).value, reason: $('#r_reason', m.el).value, items } }); toast('Purchase return saved, stock reduced'); m.close(); pReturns();
    });
  });
}

// ================================================================== SUPPLIES (Suppliers menu)
const viewSuppliersX = async () => {
  if (S.sub === 'directory') {
    const p = viewSuppliers(); $('#main').insertAdjacentHTML('afterbegin', pageTabs('suppliers')); bindTabs('suppliers'); return p;
  }
  return ({ overview: sOverview, add: sAdd, all: sAll, categories: sCats, issue: () => sMove('issued'), receive: () => sMove('received'), requests: sRequests }[S.sub] || sOverview)();
};
const supplyFormFields = (cats, sups, edit) => [{ name: 'name', label: 'Supply name', required: true, placeholder: 'e.g. Packaging bags, Detergent, Chicken feed' },
  { name: 'category_id', label: 'Category', type: 'select', options: optList(cats, 'name', '— None —') }, { name: 'supplier_id', label: 'Usual supplier', type: 'select', options: optList(sups, 'name', '— None —') },
  { name: 'unit', label: 'Unit', type: 'select', options: UNIT_OPTIONS, default: 'pc' }, { name: 'unit_cost', label: 'Unit cost', type: 'number', step: '0.01', default: 0 }, { name: 'reorder_level', label: 'Reorder level', type: 'number', step: '0.001', default: 0 },
  ...(edit ? [{ name: 'active', label: 'Active', type: 'checkbox' }] : [{ name: 'qty', label: 'Opening quantity', type: 'number', step: '0.001', default: 0 }]), { name: 'notes', label: 'Notes' }];
const supStatus = r => !r.active ? '<span class="badge">Archived</span>' : r.qty <= 0 ? '<span class="badge bad">Out</span>' : r.qty <= r.reorder_level ? '<span class="badge warn">Low</span>' : '<span class="badge ok">OK</span>';

async function sOverview() {
  const d = await api('supply_overview');
  $('#main').innerHTML = pageHead('suppliers', '<button class="btn" id="nw">+ Add new supply</button>') + stats([
    statCard('Supply items', d.items), statCard('Stock value', money(d.value)), statCard('Low / out of stock', d.low + d.out, `${d.low} low · ${d.out} out`), statCard('Pending requests', d.pending_requests),
    statCard('Received this month', money(d.month_received)), statCard('Issued this month', money(d.month_issued)), statCard('Categories', d.categories), statCard('Suppliers', d.suppliers)]) +
    `<div class="grid g2"><div class="card"><b>Needs reordering</b>${tbl([{ h: 'Supply', f: r => esc(r.name) }, { h: 'In stock', r: 1, f: r => qfmt(r.qty) + ' ' + esc(r.unit) }, { h: 'Reorder at', r: 1, f: r => qfmt(r.reorder_level) }], d.low_items, 'Everything is stocked 👍')}</div>
    <div class="card"><b>Value by category</b><div style="margin-top:8px">${barList(d.by_category, 'name', 'value')}</div></div></div>
    <div class="card" style="margin-top:12px"><b>Recent movements</b>${tbl([{ h: 'When', f: r => esc(fdt(r.created_at)) }, { h: 'Supply', f: r => esc(r.supply_name) }, { h: 'Type', f: r => r.kind === 'received' ? '<span class="badge ok">Received</span>' : '<span class="badge warn">Issued</span>' }, { h: 'Qty', r: 1, f: r => qfmt(r.qty) }, { h: 'Supplier / issued to', f: r => esc(r.party || '—') }], d.recent, 'No movements yet')}</div>`;
  bindTabs('suppliers'); $('#nw').onclick = () => go('suppliers', 'add');
}

async function sAdd() {
  const [cats, sups] = await Promise.all([api('supply_categories'), api('suppliers')]);
  const f = supplyFormFields(cats, sups, false);
  $('#main').innerHTML = pageHead('suppliers') + `<div class="card" style="max-width:760px"><p style="color:var(--muted);margin-top:0">Supplies are the things you buy to run the business (packaging, cleaning products, feed ...), tracked separately from the products you sell.</p><form id="sf"><div class="grid g2">${f.map(x => {
    const v = x.default ?? '';
    return `<div class="field"><label>${esc(x.label)}</label>${x.type === 'select' ? `<select name="${x.name}">${x.options.map(o => `<option value="${esc(o.value)}" ${String(o.value) === String(v) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>` : `<input name="${x.name}" type="${x.type || 'text'}" ${x.step ? `step="${x.step}"` : ''} value="${esc(v)}" ${x.required ? 'required' : ''} ${x.placeholder ? `placeholder="${esc(x.placeholder)}"` : ''} autocomplete="off">`}</div>`; }).join('')}</div>
    <div class="actions"><button class="btn" type="submit">Save supply</button></div></form></div>`;
  bindTabs('suppliers');
  $('#sf').onsubmit = guard(async e => {
    e.preventDefault(); const o = {}; f.forEach(x => o[x.name] = e.target.elements[x.name].value);
    await api('supplies', { method: 'POST', body: o }); toast('Supply added'); e.target.reset(); e.target.elements.name.focus();
  });
}

async function sAll() {
  const [cats, sups] = await Promise.all([api('supply_categories'), api('suppliers')]);
  $('#main').innerHTML = pageHead('suppliers', '<button class="btn" id="nw">+ Add new supply</button>') + `<div class="tools" style="margin-bottom:12px"><input id="q" placeholder="Search supply, category or supplier…" style="width:260px">${selectHtml('cat', optList(cats, 'name', 'All categories'))}
    <label class="chk" style="display:flex;gap:5px;align-items:center"><input type="checkbox" id="low"> Low / out only</label><button class="btn" id="go">Search</button><button class="btn sec" id="ex">Export CSV</button></div><div class="card" id="tbl"></div>`;
  bindTabs('suppliers'); $('#nw').onclick = () => go('suppliers', 'add');
  let rows = [];
  const load = guard(async () => {
    rows = await api('supplies', { params: { q: $('#q').value, category_id: $('#cat').value, low: $('#low').checked ? 1 : '' } });
    $('#tbl').innerHTML = tbl([{ h: 'Supply', f: r => `<b>${esc(r.name)}</b>${r.notes ? `<div style="color:var(--muted);font-size:12px">${esc(r.notes)}</div>` : ''}` }, { h: 'Category', f: r => esc(r.category || '—') }, { h: 'Supplier', f: r => esc(r.supplier || '—') },
      { h: 'In stock', r: 1, f: r => qfmt(r.qty) + ' ' + esc(r.unit) }, { h: 'Status', f: supStatus }, { h: 'Unit cost', r: 1, f: r => money(r.unit_cost) }, { h: 'Value', r: 1, f: r => money(r.value) },
      { h: 'Actions', r: 1, f: r => `<button class="btn sm" data-rc="${r.id}">Receive</button> <button class="btn sec sm" data-is="${r.id}">Issue</button> <button class="btn sec sm" data-e="${r.id}">Edit</button> <button class="btn bad sm" data-d="${r.id}">Delete</button>` }], rows, 'No supplies found. Use "Add new supply" to start.');
    const get = b => rows.find(x => x.id === +b.dataset.rc || x.id === +b.dataset.is || x.id === +b.dataset.e);
    document.querySelectorAll('[data-rc]').forEach(b => b.onclick = () => supplyMoveModal('received', get(b), load));
    document.querySelectorAll('[data-is]').forEach(b => b.onclick = () => supplyMoveModal('issued', get(b), load));
    document.querySelectorAll('[data-e]').forEach(b => b.onclick = () => { const r = get(b); formModal('Edit supply', supplyFormFields(cats, sups, true), r, async o => { await api('supplies', { method: 'PUT', params: { id: r.id }, body: o }); toast('Saved'); load(); }); });
    document.querySelectorAll('[data-d]').forEach(b => b.onclick = guard(async () => { if (!confirm('Delete this supply? If it has history it is archived instead.')) return; const r = await api('supplies', { method: 'DELETE', params: { id: b.dataset.d } }); toast(r.archived ? 'Archived (it has movement history)' : 'Deleted'); load(); }));
  });
  $('#go').onclick = load; $('#cat').onchange = load; $('#low').onchange = load; $('#q').onkeydown = e => { if (e.key === 'Enter') load(); };
  $('#ex').onclick = () => csvDownload('supplies.csv', [{ h: 'Supply', k: 'name' }, { h: 'Category', k: 'category' }, { h: 'Supplier', k: 'supplier' }, { h: 'Unit', k: 'unit' }, { h: 'In stock', k: 'qty' }, { h: 'Reorder level', k: 'reorder_level' }, { h: 'Unit cost', k: 'unit_cost' }, { h: 'Value', k: 'value' }], rows);
  load();
}

async function supplyMoveModal(kind, s, done) {
  const sups = kind === 'received' ? await api('suppliers') : [];
  const isR = kind === 'received';
  formModal(`${isR ? 'Receive' : 'Issue'}: ${s.name} (${qfmt(s.qty)} ${s.unit} in stock)`, [{ name: 'qty', label: 'Quantity (' + s.unit + ')', type: 'number', step: isDec(s.unit) ? '0.001' : '1', required: true },
    ...(isR ? [{ name: 'unit_cost', label: 'Unit cost (0 = keep current)', type: 'number', step: '0.01', default: s.unit_cost }, { name: 'supplier_id', label: 'Supplier', type: 'select', options: optList(sups, 'name', '— None —'), default: s.supplier_id || '' }] : [{ name: 'issued_to', label: 'Issued to', required: true, placeholder: 'Person or department' }]),
    { name: 'note', label: 'Note' }], {}, async o => { await api(isR ? 'supply_receive' : 'supply_issue', { method: 'POST', body: { ...o, supply_id: s.id } }); toast(isR ? 'Supplies received' : 'Supplies issued'); done(); });
}

async function sMove(kind) {
  const isR = kind === 'received';
  const [supplies, sups] = await Promise.all([api('supplies'), isR ? api('suppliers') : []]);
  const active = supplies.filter(s => s.active);
  $('#main').innerHTML = pageHead('suppliers') + `<div class="card" style="max-width:760px;margin-bottom:12px"><form id="mf"><div class="grid g2">
    <div class="field"><label>Supply item</label><select name="supply_id" required><option value="">Choose…</option>${active.map(s => `<option value="${s.id}">${esc(s.name)} — ${qfmt(s.qty)} ${esc(s.unit)} in stock</option>`).join('')}</select></div>
    <div class="field"><label>Quantity</label><input name="qty" type="number" step="0.001" min="0" required></div>
    ${isR ? `<div class="field"><label>Unit cost (blank = keep current)</label><input name="unit_cost" type="number" step="0.01" min="0"></div><div class="field"><label>Supplier</label>${selectHtml('sup_sel', optList(sups, 'name', '— None —')).replace('<select', '<select name="supplier_id"')}</div>`
      : '<div class="field"><label>Issued to</label><input name="issued_to" required placeholder="Person or department" autocomplete="off"></div>'}
    <div class="field"><label>Note</label><input name="note" maxlength="255"></div></div><div class="actions"><button class="btn">${isR ? 'Receive supplies' : 'Issue supplies'}</button></div></form></div><div class="card"><b>${isR ? 'Receiving history' : 'Issue history'}</b><div id="hist"></div></div>`;
  bindTabs('suppliers');
  const hist = guard(async () => {
    const rows = await api('supply_movements', { params: { kind } });
    $('#hist').innerHTML = tbl([{ h: 'When', f: r => esc(fdt(r.created_at)) }, { h: 'Supply', f: r => esc(r.supply_name) }, { h: 'Qty', r: 1, f: r => qfmt(r.qty) + ' ' + esc(r.unit || '') }, { h: 'Value', r: 1, f: r => money(r.value) }, { h: isR ? 'Supplier' : 'Issued to', f: r => esc(r.party || '—') }, { h: 'Note', f: r => esc(r.note || '') }, { h: 'By', f: r => esc(r.by_user || '—') }], rows, 'Nothing recorded yet');
  });
  $('#mf').onsubmit = guard(async e => {
    e.preventDefault(); const o = Object.fromEntries(new FormData(e.target).entries());
    await api(isR ? 'supply_receive' : 'supply_issue', { method: 'POST', body: o }); toast(isR ? 'Supplies received' : 'Supplies issued'); sMove(kind);
  });
  hist();
}

async function sCats() {
  const rows = await api('supply_categories');
  const f = [{ name: 'name', label: 'Category name', required: true }, { name: 'description', label: 'Description' }];
  $('#main').innerHTML = pageHead('suppliers', '<button class="btn" id="nw">+ Add category</button>') + `<div class="card">${tbl([{ h: 'Category', f: r => `<b>${esc(r.name)}</b>` }, { h: 'Description', f: r => esc(r.description || '—') }, { h: 'Supplies', r: 1, f: r => r.items }, { h: 'Actions', r: 1, f: r => `<button class="btn sec sm" data-e="${r.id}">Edit</button> <button class="btn bad sm" data-d="${r.id}">Delete</button>` }], rows, 'No categories yet')}</div>`;
  bindTabs('suppliers');
  $('#nw').onclick = () => formModal('New supply category', f, {}, async o => { await api('supply_categories', { method: 'POST', body: o }); toast('Category added'); sCats(); });
  document.querySelectorAll('[data-e]').forEach(b => b.onclick = () => { const r = rows.find(x => x.id === +b.dataset.e); formModal('Edit category', f, r, async o => { await api('supply_categories', { method: 'PUT', params: { id: r.id }, body: o }); toast('Saved'); sCats(); }); });
  document.querySelectorAll('[data-d]').forEach(b => b.onclick = guard(async () => { if (!confirm('Delete this category? Its supplies stay, with no category.')) return; await api('supply_categories', { method: 'DELETE', params: { id: b.dataset.d } }); sCats(); }));
}

async function sRequests() {
  const rows = await api('supply_requests');
  $('#main').innerHTML = pageHead('suppliers', '<button class="btn" id="nw">+ New request</button>') + `<div class="card">${tbl([{ h: 'Request', f: r => '#' + r.id }, { h: 'Date', f: r => esc(fdt(r.created_at)) }, { h: 'Supply', f: r => esc(r.supply_name) }, { h: 'Qty', r: 1, f: r => qfmt(r.qty) + ' ' + esc(r.unit || '') },
    { h: 'In stock', r: 1, f: r => r.on_hand == null ? '—' : qfmt(r.on_hand) }, { h: 'Needed by', f: r => esc(r.needed_by || '—') }, { h: 'Requested by', f: r => esc(r.requested_by || '—') }, { h: 'Reason', f: r => esc(r.reason || '—') + (r.decision_note ? `<div style="color:var(--muted);font-size:12px">${esc(r.decision_note)}</div>` : '') }, { h: 'Status', f: r => stB(r.status) },
    { h: 'Actions', r: 1, f: r => r.status === 'pending' ? `<button class="btn sm" data-a="${r.id}">Approve</button> <button class="btn bad sm" data-j="${r.id}">Reject</button> <button class="btn sec sm" data-f="${r.id}">Fulfil</button> <button class="btn sec sm" data-d="${r.id}">×</button>` : r.status === 'approved' ? `<button class="btn sm" data-f="${r.id}">Fulfil</button> <button class="btn sec sm" data-d="${r.id}">×</button>` : r.status === 'fulfilled' ? '' : `<button class="btn sec sm" data-d="${r.id}">×</button>` }], rows, 'No supply requests')}</div>`;
  bindTabs('suppliers');
  const act = (id, action, note) => api('supply_requests', { method: 'PUT', params: { id }, body: { action, note } });
  $('#nw').onclick = guard(async () => { const sp = (await api('supplies')).filter(s => s.active);
    formModal('New supply request', [{ name: 'supply_id', label: 'Supply item', type: 'select', options: optList(sp, s => `${s.name} (${qfmt(s.qty)} ${s.unit} in stock)`, 'Choose…') }, { name: 'qty', label: 'Quantity needed', type: 'number', step: '0.001', required: true }, { name: 'needed_by', label: 'Needed by', type: 'date' }, { name: 'reason', label: 'Reason' }], {},
      async o => { await api('supply_requests', { method: 'POST', body: o }); toast('Request sent'); sRequests(); }); });
  document.querySelectorAll('[data-a]').forEach(b => b.onclick = guard(async () => { await act(b.dataset.a, 'approve'); toast('Approved'); sRequests(); }));
  document.querySelectorAll('[data-j]').forEach(b => b.onclick = guard(async () => { const n = ask('Reason for rejecting (optional):'); if (n === null) return; await act(b.dataset.j, 'reject', n); toast('Rejected'); sRequests(); }));
  document.querySelectorAll('[data-f]').forEach(b => b.onclick = guard(async () => { if (!confirm('Fulfil this request? The quantity is issued from stock now.')) return; await act(b.dataset.f, 'fulfil'); toast('Issued from stock'); sRequests(); }));
  document.querySelectorAll('[data-d]').forEach(b => b.onclick = guard(async () => { if (!confirm('Delete this request?')) return; await api('supply_requests', { method: 'DELETE', params: { id: b.dataset.d } }); sRequests(); }));
}

// ================================================================== EXPENSES
const viewExpensesX = () => ({ overview: eOverview, all: eAll, approval: eApproval, payments: ePayments, outstanding: eOutstanding, analytics: eAnalytics, recurring: eRecurring }[S.sub] || eOverview)();
const expFields = (edit) => [
  { name: 'expense_date', label: 'Date', type: 'date', required: true, default: today() },
  { name: 'category', label: 'Category', type: 'select', options: EXP_CATS.map(c => ({ value: c, label: c })), default: 'Other' },
  { name: 'description', label: 'Description', placeholder: 'e.g. Monthly electricity bill' }, { name: 'payee', label: 'Paid to / supplier', placeholder: 'Optional' },
  { name: 'amount', label: 'Amount', type: 'number', step: '0.01', required: true },
  ...(edit ? [] : [{ name: 'paid_amount', label: 'Amount paid now (0 = not paid yet)', type: 'number', step: '0.01' }]),
  { name: 'payment_method', label: 'Payment method', type: 'select', options: [{ value: 'cash', label: 'Cash' }, { value: 'bank', label: 'Bank' }, { value: 'mpesa', label: 'M-Pesa' }], default: 'cash' },
  { name: 'due_date', label: 'Due date (if unpaid)', type: 'date' }];
function expenseForm(row, done) {
  const edit = !!row, fl = expFields(edit);
  if (edit && !fl[1].options.some(o => o.value === row.category)) fl[1].options.push({ value: row.category, label: row.category });
  const m = formModal(edit ? 'Edit expense' : 'New expense', fl, row || {}, async o => {
    if (!edit && o.paid_amount === '') o.paid_amount = o.amount;   // blank means paid in full, like before
    await api('expense_save', { method: edit ? 'PUT' : 'POST', params: edit ? { id: row.id } : {}, body: o });
    toast(edit ? (isAdmin() ? 'Saved' : 'Saved, sent for approval') : (isAdmin() ? 'Expense added' : 'Expense added, waiting for admin approval')); done();
  });
  if (!edit) { const a = document.querySelector('#modal-root form [name=paid_amount]'); if (a) a.placeholder = 'Blank = paid in full'; }
  return m;
}
function payExpenseModal(r, done) {
  formModal(`Record payment: ${r.description || r.category} (balance ${money(r.balance)})`, [{ name: 'amount', label: 'Amount', type: 'number', step: '0.01', required: true, default: r.balance.toFixed(2) },
    { name: 'method', label: 'Method', type: 'select', options: [{ value: 'cash', label: 'Cash' }, { value: 'bank', label: 'Bank' }, { value: 'mpesa', label: 'M-Pesa' }], default: r.payment_method }, { name: 'paid_on', label: 'Date paid', type: 'date', default: today() },
    { name: 'reference', label: 'Reference (M-Pesa code, cheque no.)' }, { name: 'note', label: 'Note' }], {}, async o => { await api('expense_payment', { method: 'POST', body: { ...o, expense_id: r.id } }); toast('Payment recorded'); done(); });
}
const expCols = (acts) => [{ h: 'ID', f: r => '#' + r.id }, { h: 'Date', f: r => esc(r.expense_date) }, { h: 'Category', f: r => `<span class="badge">${esc(r.category)}</span>` }, { h: 'Description', f: r => esc(r.description || '—') + (r.payee ? `<div style="color:var(--muted);font-size:12px">${esc(r.payee)}</div>` : '') },
  { h: 'Amount', r: 1, f: r => money(r.amount) }, { h: 'Paid', r: 1, f: r => money(r.paid_amount) }, { h: 'Balance', r: 1, f: r => money(r.balance) }, { h: 'Payment', f: r => payState(r) }, { h: 'Approval', f: r => stB(r.status) + (r.decision_note ? `<div style="color:var(--muted);font-size:12px">${esc(r.decision_note)}</div>` : '') }, ...(acts ? [{ h: 'Actions', r: 1, f: acts }] : [])];
const expCsv = [{ h: 'ID', k: 'id' }, { h: 'Date', k: 'expense_date' }, { h: 'Category', k: 'category' }, { h: 'Description', k: 'description' }, { h: 'Paid to', k: 'payee' }, { h: 'Amount', k: 'amount' }, { h: 'Paid', k: 'paid_amount' }, { h: 'Balance', k: 'balance' }, { h: 'Due date', k: 'due_date' }, { h: 'Payment method', k: 'payment_method' }, { h: 'Approval', k: 'status' }, { h: 'Recorded by', k: 'recorded_by' }];

async function eOverview() {
  const d = await api('expense_overview');
  $('#main').innerHTML = pageHead('expenses', '<button class="btn" id="nw">+ Add expense</button>') + stats([
    statCard('This month (approved)', money(d.month_total)), statCard('All approved', money(d.approved_total), d.count + ' record(s)'), statCard('Awaiting approval', d.pending_count, money(d.pending_total)),
    statCard('Outstanding', money(d.outstanding), `${d.unpaid_count} unpaid · ${d.overdue_count} overdue`), statCard('Recurring set up', d.recurring_active, d.recurring_due + ' due to generate')]) +
    `<div class="grid g2"><div class="card"><b>This month by category</b><div style="margin-top:8px">${barList(d.by_category, 'category', 'total')}</div></div>
    <div class="card"><b>Latest expenses</b>${tbl([{ h: 'Date', f: r => esc(r.expense_date) }, { h: 'Description', f: r => esc(r.description || r.category) }, { h: 'Amount', r: 1, f: r => money(r.amount) }, { h: 'Status', f: r => stB(r.status) }], d.recent, 'No expenses yet')}</div></div>`;
  bindTabs('expenses'); $('#nw').onclick = () => expenseForm(null, () => eOverview());
}

async function eAll() {
  $('#main').innerHTML = pageHead('expenses', '<button class="btn" id="nw">+ Add expense</button>') + `<div class="tools" style="margin-bottom:12px">${dateFilter()}<input id="q" placeholder="Search description, category, payee…" style="width:230px">
    <select id="st"><option value="">All approval states</option><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select><button class="btn" id="go">Search</button><button class="btn sec" id="ex">Export CSV</button></div><div class="grid g2" id="stats"></div><div class="card" style="margin-top:12px" id="tbl"></div>`;
  bindTabs('expenses');
  let rows = [];
  const load = guard(async () => {
    rows = await api('expense_list', { params: { from: $('#from').value, to: $('#to').value, q: $('#q').value, status: $('#st').value } });
    const ok = rows.filter(r => r.status === 'approved');
    $('#stats').innerHTML = statCard('Expenses shown', rows.length) + statCard('Approved total', money(ok.reduce((a, r) => a + r.amount, 0)), 'pending and rejected are not counted in profit');
    $('#tbl').innerHTML = tbl(expCols(r => `${r.status !== 'rejected' && r.balance > 0.004 ? `<button class="btn sm" data-p="${r.id}">Pay</button> ` : ''}<button class="btn sec sm" data-e="${r.id}">Edit</button> <button class="btn bad sm" data-d="${r.id}">Delete</button>`), rows, 'No expenses in this period');
    document.querySelectorAll('[data-p]').forEach(b => b.onclick = () => payExpenseModal(rows.find(x => x.id === +b.dataset.p), load));
    document.querySelectorAll('[data-e]').forEach(b => b.onclick = () => expenseForm(rows.find(x => x.id === +b.dataset.e), load));
    document.querySelectorAll('[data-d]').forEach(b => b.onclick = guard(async () => { if (!confirm('Delete this expense and its payments?')) return; await api('expenses', { method: 'DELETE', params: { id: b.dataset.d } }); toast('Deleted'); load(); }));
  });
  $('#go').onclick = load; $('#st').onchange = load; $('#q').onkeydown = e => { if (e.key === 'Enter') load(); };
  $('#nw').onclick = () => expenseForm(null, load); $('#ex').onclick = () => csvDownload('expenses.csv', expCsv, rows);
  load();
}

async function eApproval() {
  $('#main').innerHTML = pageHead('expenses') + `<p style="color:var(--muted);margin:-6px 0 12px">${isAdmin() ? 'Expenses recorded by managers wait here. Only approved expenses count in profit and loss.' : 'Only an admin can approve or reject expenses. You can see where yours stand.'}</p>
    <div class="tools" style="margin-bottom:12px"><select id="st"><option value="pending">Waiting for approval</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select>
    ${isAdmin() ? '<button class="btn" id="ap">Approve selected</button><button class="btn bad" id="rj">Reject selected</button>' : ''}</div><div class="card" id="tbl"></div>`;
  bindTabs('expenses');
  let rows = [];
  const decide = guard(async (ids, status, note) => { if (!ids.length) return toast('Select at least one expense', true); await api('expense_decision', { method: 'PUT', body: { ids, status, note } }); toast(status === 'approved' ? 'Approved' : 'Rejected'); load(); });
  const load = guard(async () => {
    rows = await api('expense_list', { params: { status: $('#st').value } });
    $('#tbl').innerHTML = tbl([...(isAdmin() ? [{ h: '<input type="checkbox" id="all">', cls: 'chkcol', f: r => `<input type="checkbox" data-k="${r.id}">` }] : []), { h: 'ID', f: r => '#' + r.id }, { h: 'Date', f: r => esc(r.expense_date) }, { h: 'Category', f: r => `<span class="badge">${esc(r.category)}</span>` }, { h: 'Description', f: r => esc(r.description || '—') + (r.payee ? ` · ${esc(r.payee)}` : '') },
      { h: 'Recorded by', f: r => esc(r.recorded_by || '—') }, { h: 'Amount', r: 1, f: r => money(r.amount) }, { h: 'Status', f: r => stB(r.status) + (r.decided_by ? `<div style="color:var(--muted);font-size:12px">by ${esc(r.decided_by)}${r.decision_note ? ': ' + esc(r.decision_note) : ''}</div>` : '') },
      ...(isAdmin() ? [{ h: 'Actions', r: 1, f: r => (r.status !== 'approved' ? `<button class="btn sm" data-a="${r.id}">Approve</button> ` : '') + (r.status !== 'rejected' ? `<button class="btn bad sm" data-j="${r.id}">Reject</button>` : '') }] : [])], rows, 'Nothing here');
    const all = $('#all'); if (all) all.onchange = () => document.querySelectorAll('[data-k]').forEach(c => c.checked = all.checked);
    document.querySelectorAll('[data-a]').forEach(b => b.onclick = () => decide([+b.dataset.a], 'approved'));
    document.querySelectorAll('[data-j]').forEach(b => b.onclick = () => { const n = ask('Reason for rejecting:'); if (n) decide([+b.dataset.j], 'rejected', n); else if (n === '') toast('A reason is required', true); });
  });
  const picked = () => [...document.querySelectorAll('[data-k]:checked')].map(c => +c.dataset.k);
  $('#st').onchange = load;
  if (isAdmin()) { $('#ap').onclick = () => decide(picked(), 'approved'); $('#rj').onclick = () => { const ids = picked(); if (!ids.length) return toast('Select at least one expense', true); const n = ask('Reason for rejecting:'); if (n) decide(ids, 'rejected', n); else if (n === '') toast('A reason is required', true); }; }
  load();
}

async function ePayments() {
  $('#main').innerHTML = pageHead('expenses', '<button class="btn" id="np">+ Record payment</button>') + `<div class="tools" style="margin-bottom:12px">${dateFilter()}<button class="btn" id="go">Search</button><button class="btn sec" id="ex">Export CSV</button></div><div class="grid g2" id="stats"></div><div class="card" style="margin-top:12px" id="tbl"></div>`;
  bindTabs('expenses');
  let rows = [];
  const load = guard(async () => {
    rows = await api('expense_payments', { params: { from: $('#from').value, to: $('#to').value } });
    $('#stats').innerHTML = statCard('Payments made', rows.length) + statCard('Total paid', money(rows.reduce((a, r) => a + r.amount, 0)));
    $('#tbl').innerHTML = tbl([{ h: 'Date', f: r => esc(r.paid_on) }, { h: 'Expense', f: r => `#${r.expense_id} · ${esc(r.description || r.category)}` }, { h: 'Paid to', f: r => esc(r.payee || '—') }, { h: 'Method', f: r => `<span class="badge">${esc(PAY_LABEL[r.method] || r.method)}</span>` },
      { h: 'Reference', f: r => esc(r.reference || '—') }, { h: 'Recorded by', f: r => esc(r.by_user || '—') }, { h: 'Amount', r: 1, f: r => money(r.amount) }, { h: '', r: 1, f: r => `<button class="btn bad sm" data-d="${r.id}">Delete</button>` }], rows, 'No payments in this period');
    document.querySelectorAll('[data-d]').forEach(b => b.onclick = guard(async () => { if (!confirm('Delete this payment? The expense balance goes back up.')) return; await api('expense_payment', { method: 'DELETE', params: { id: b.dataset.d } }); load(); }));
  });
  $('#go').onclick = load;
  $('#ex').onclick = () => csvDownload('expense-payments.csv', [{ h: 'Date', k: 'paid_on' }, { h: 'Expense', k: 'expense_id' }, { h: 'Description', k: 'description' }, { h: 'Paid to', k: 'payee' }, { h: 'Method', k: 'method' }, { h: 'Reference', k: 'reference' }, { h: 'Amount', k: 'amount' }], rows);
  $('#np').onclick = guard(async () => { const list = (await api('expense_list', { params: { outstanding: 1 } })); if (!list.length) return toast('No unpaid expenses to pay', true);
    formModal('Choose an expense to pay', [{ name: 'id', label: 'Expense', type: 'select', options: list.map(r => ({ value: r.id, label: `#${r.id} ${r.description || r.category} — balance ${money(r.balance)}` })) }], {}, async o => { payExpenseModal(list.find(x => x.id === +o.id), load); }); });
  load();
}

async function eOutstanding() {
  const rows = await api('expense_list', { params: { outstanding: 1 } });
  const sum = f => rows.filter(f).reduce((a, r) => a + r.balance, 0);
  $('#main').innerHTML = pageHead('expenses', '<button class="btn sec" id="ex">Export CSV</button>') + stats([statCard('Total outstanding', money(sum(() => true)), rows.length + ' unpaid expense(s)'), statCard('Overdue', money(sum(r => r.overdue)), rows.filter(r => r.overdue).length + ' past due date'),
    statCard('Due in next 7 days', money(sum(r => !r.overdue && r.due_date && r.due_date <= new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10)))), statCard('No due date', money(sum(r => !r.due_date)))]) +
    `<div class="card">${tbl([{ h: 'ID', f: r => '#' + r.id }, { h: 'Date', f: r => esc(r.expense_date) }, { h: 'Description', f: r => esc(r.description || r.category) + (r.payee ? `<div style="color:var(--muted);font-size:12px">${esc(r.payee)}</div>` : '') }, { h: 'Due', f: r => r.due_date ? esc(r.due_date) + (r.overdue ? ' <span class="badge bad">Overdue</span>' : '') : '—' },
      { h: 'Amount', r: 1, f: r => money(r.amount) }, { h: 'Paid', r: 1, f: r => money(r.paid_amount) }, { h: 'Balance', r: 1, f: r => `<b>${money(r.balance)}</b>` }, { h: '', r: 1, f: r => `<button class="btn sm" data-p="${r.id}">Pay</button>` }], rows, 'Nothing outstanding 👍')}</div>`;
  bindTabs('expenses');
  $('#ex').onclick = () => csvDownload('outstanding-expenses.csv', expCsv, rows);
  document.querySelectorAll('[data-p]').forEach(b => b.onclick = () => payExpenseModal(rows.find(x => x.id === +b.dataset.p), () => eOutstanding()));
}

async function eAnalytics() {
  const d = await api('expense_analytics');
  const ratio = d.sales_90 > 0 ? (d.spent_90 / d.sales_90 * 100).toFixed(1) + '%' : '—';
  const months = d.monthly, last = months[months.length - 1]?.total || 0, prev = months[months.length - 2]?.total || 0;
  const chg = prev > 0 ? ((last - prev) / prev * 100).toFixed(0) + '% vs last month' : 'no earlier month to compare';
  $('#main').innerHTML = pageHead('expenses') + stats([statCard('Spent, last 90 days', money(d.spent_90)), statCard('Sales, last 90 days', money(d.sales_90)), statCard('Expenses as % of sales', ratio), statCard('This month', money(last), chg)]) +
    `<div class="grid g2"><div class="card"><b>Monthly spending (approved)</b><div style="margin-top:8px">${barList(months, 'label', 'total')}</div></div><div class="card"><b>By payment method (90 days)</b><div style="margin-top:8px">${barList(d.by_payment.map(r => ({ ...r, name: PAY_LABEL[r.payment_method] || r.payment_method })), 'name', 'total')}</div></div></div>
    <div class="grid g2" style="margin-top:12px"><div class="card"><b>By category (90 days)</b>${tbl([{ h: 'Category', f: r => esc(r.category) }, { h: 'Count', r: 1, f: r => r.count }, { h: 'Average', r: 1, f: r => money(r.average) }, { h: 'Total', r: 1, f: r => money(r.total) }], d.by_category, 'No data')}</div>
    <div class="card"><b>Biggest expenses (90 days)</b>${tbl([{ h: 'Date', f: r => esc(r.expense_date) }, { h: 'Description', f: r => esc(r.description || r.category) }, { h: 'Amount', r: 1, f: r => money(r.amount) }], d.top, 'No data')}
    <div style="margin-top:12px"><b>Approval status</b>${tbl([{ h: 'Status', f: r => stB(r.status) }, { h: 'Count', r: 1, f: r => r.count }, { h: 'Total', r: 1, f: r => money(r.total) }], d.status, 'No data')}</div></div></div>`;
  bindTabs('expenses');
}

async function eRecurring() {
  const rows = await api('recurring_expenses');
  const f = () => [{ name: 'category', label: 'Category', type: 'select', options: EXP_CATS.map(c => ({ value: c, label: c })), default: 'Rent' }, { name: 'description', label: 'Description' }, { name: 'payee', label: 'Paid to' }, { name: 'amount', label: 'Amount', type: 'number', step: '0.01', required: true },
    { name: 'payment_method', label: 'Payment method', type: 'select', options: [{ value: 'cash', label: 'Cash' }, { value: 'bank', label: 'Bank' }, { value: 'mpesa', label: 'M-Pesa' }] },
    { name: 'frequency', label: 'Repeats', type: 'select', options: ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'].map(x => ({ value: x, label: cap(x) })), default: 'monthly' }, { name: 'next_date', label: 'Next due date', type: 'date', default: today() }, { name: 'end_date', label: 'Stop after (optional)', type: 'date' }, { name: 'active', label: 'Active', type: 'checkbox', default: true }];
  const dueN = rows.filter(r => r.due).length;
  $('#main').innerHTML = pageHead('expenses', `<button class="btn" id="nw">+ Add recurring expense</button> ${dueN ? `<button class="btn sec" id="run">Generate ${dueN} due now</button>` : ''}`) +
    `<p style="color:var(--muted);margin:-6px 0 12px">Rent, salaries, internet and other regular bills. Press <b>Generate</b> to create the expenses that have come due (they start unpaid${isAdmin() ? '' : ' and wait for admin approval'}).</p><div class="card">${tbl([{ h: 'Category', f: r => `<span class="badge">${esc(r.category)}</span>` }, { h: 'Description', f: r => esc(r.description || '—') + (r.payee ? `<div style="color:var(--muted);font-size:12px">${esc(r.payee)}</div>` : '') },
      { h: 'Amount', r: 1, f: r => money(r.amount) }, { h: 'Repeats', f: r => esc(cap(r.frequency)) }, { h: 'Next due', f: r => esc(r.next_date) + (r.due ? ' <span class="badge warn">Due</span>' : '') }, { h: 'Last run', f: r => esc(r.last_run || '—') }, { h: 'Status', f: r => r.active ? '<span class="badge ok">Active</span>' : '<span class="badge">Stopped</span>' },
      { h: 'Actions', r: 1, f: r => `${r.due ? `<button class="btn sm" data-r="${r.id}">Generate</button> ` : ''}<button class="btn sec sm" data-e="${r.id}">Edit</button> <button class="btn bad sm" data-d="${r.id}">Delete</button>` }], rows, 'No recurring expenses yet')}</div>`;
  bindTabs('expenses');
  const gen = guard(async id => { const r = await api('recurring_run', { method: 'POST', params: id ? { id } : {} }); toast(`${r.created} expense(s) created`); eRecurring(); });
  $('#nw').onclick = () => formModal('New recurring expense', f(), {}, async o => { await api('recurring_expenses', { method: 'POST', body: o }); toast('Saved'); eRecurring(); });
  const run = $('#run'); if (run) run.onclick = () => gen();
  document.querySelectorAll('[data-r]').forEach(b => b.onclick = () => gen(b.dataset.r));
  document.querySelectorAll('[data-e]').forEach(b => b.onclick = () => { const r = rows.find(x => x.id === +b.dataset.e); formModal('Edit recurring expense', f(), r, async o => { await api('recurring_expenses', { method: 'PUT', params: { id: r.id }, body: o }); toast('Saved'); eRecurring(); }); });
  document.querySelectorAll('[data-d]').forEach(b => b.onclick = guard(async () => { if (!confirm('Delete this recurring expense? Expenses already generated stay.')) return; await api('recurring_expenses', { method: 'DELETE', params: { id: b.dataset.d } }); eRecurring(); }));
}

// ================================================================== M-PESA
const viewMpesaX = () => (S.sub === 'overview' || !S.sub ? mpOverview() : mpList(S.sub));
async function mpOverview() {
  const [d, p] = await Promise.all([api('mpesa_overview'), api('mpesa_payments')]);
  const rate = d.paid + d.failed > 0 ? Math.round(d.paid / (d.paid + d.failed) * 100) + '%' : '—';
  $('#main').innerHTML = pageHead('mpesa', `<span class="badge ${d.enabled ? (d.env === 'sandbox' ? 'warn' : 'ok') : 'bad'}">${d.enabled ? (d.env === 'sandbox' ? 'Sandbox (test)' : 'Live') : 'Not connected'}</span>`) +
    (d.enabled ? '' : `<div class="card" style="margin-bottom:12px">${esc(p.hint || 'M-Pesa is not set up.')} See the README, section "M-Pesa".</div>`) +
    stats([statCard('Received today', money(d.today)), statCard('Received this month', money(d.month)), statCard('Received in total', money(d.received), d.paid + ' payment(s)'), statCard('Success rate', rate, `${d.failed} failed or cancelled`), statCard('Waiting', d.pending), statCard('Need checking', d.review), statCard('All requests', d.total)]) +
    `<div class="grid g2"><div class="card"><b>Received, last 14 days</b><div style="margin-top:8px">${barList(d.daily, 'label', 'total')}</div></div><div class="card"><b>Top cashiers</b>${tbl([{ h: 'Cashier', f: r => esc(r.name) }, { h: 'Payments', r: 1, f: r => r.count }, { h: 'Total', r: 1, f: r => money(r.total) }], d.top_cashiers, 'No payments yet')}</div></div>`;
  bindTabs('mpesa');
}

const MP_INTRO = { export: 'Choose what to include, then download it as a CSV file you can open in Excel.', update: 'Payments that are still waiting or marked "Check". Update asks Safaricom for the latest result.', delete: 'Remove records you no longer need. Waiting payments cannot be deleted. Deleting a payment never deletes the sale.', edit: 'Correct the phone number, M-Pesa code or note on a record. The amount and the linked sale cannot be changed.' };
async function mpList(mode) {
  const d = await api('mpesa_payments');
  $('#main').innerHTML = pageHead('mpesa', mode === 'export' ? '<button class="btn" id="dl">Download CSV</button>' : mode === 'update' ? '<button class="btn" id="upall">Update all waiting</button>' : '') +
    `<p style="color:var(--muted);margin:-6px 0 12px">${MP_INTRO[mode]}</p>${mode === 'update' && !d.enabled ? '<div class="card" style="margin-bottom:12px">M-Pesa is not connected, so Safaricom cannot be asked. Use the Edit page to correct records by hand.</div>' : ''}
    <div class="tools" style="margin-bottom:12px">${dateFilter(false)}<input id="q" placeholder="Search phone, code, receipt, cashier…" style="width:240px"><select id="st"><option value="">All statuses</option>${Object.entries(MP_BADGE).map(([k, v]) => `<option value="${k}">${v[1]}</option>`).join('')}</select>
    ${mode === 'delete' ? '<button class="btn bad" id="bulk">Delete selected</button>' : ''}</div><div class="card"><p id="cnt" style="color:var(--muted);margin:0 0 8px"></p><div id="tbl"></div></div>`;
  bindTabs('mpesa');
  let list = [];
  const draw = () => {
    const t = $('#q').value.trim().toLowerCase(), st = $('#st').value, f = $('#from').value, to = $('#to').value;
    list = d.rows.filter(r => (!st || r.status === st) && (!f || String(r.created_at).slice(0, 10) >= f) && (!to || String(r.created_at).slice(0, 10) <= to)
      && (!t || [r.phone, r.mpesa_receipt, r.receipt_no, r.cashier, r.result_desc].some(x => String(x || '').toLowerCase().includes(t))) && (mode !== 'update' || ['pending', 'review'].includes(r.status)));
    $('#cnt').textContent = `${list.length} record(s) · ${money(list.filter(r => r.status === 'paid').reduce((a, r) => a + r.amount, 0))} received`;
    $('#tbl').innerHTML = tbl([...(mode === 'delete' ? [{ h: '<input type="checkbox" id="all">', cls: 'chkcol', f: r => r.status === 'pending' ? '' : `<input type="checkbox" data-k="${r.id}">` }] : []), { h: 'Time', f: r => esc(fdt(r.created_at)) }, { h: 'Cashier', f: r => esc(r.cashier || '—') }, { h: 'Phone', f: r => esc(r.phone) }, { h: 'Amount', r: 1, f: r => money(r.amount) },
      { h: 'Status', f: r => { const b = MP_BADGE[r.status] || ['', r.status]; return `<span class="badge ${b[0]}">${b[1]}</span>`; } }, { h: 'M-Pesa code', f: r => esc(r.mpesa_receipt || '—') }, { h: 'Sale', f: r => esc(r.receipt_no || '—') }, { h: 'Note', f: r => `<span style="color:var(--muted)">${esc(r.result_desc || '')}</span>` },
      ...(mode === 'update' ? [{ h: '', r: 1, f: r => `<button class="btn sm" data-u="${r.id}">Update</button>` }] : mode === 'edit' ? [{ h: '', r: 1, f: r => `<button class="btn sec sm" data-e="${r.id}">Edit</button>` }] : mode === 'delete' ? [{ h: '', r: 1, f: r => r.status === 'pending' ? '' : `<button class="btn bad sm" data-d="${r.id}">Delete</button>` }] : [])], list, mode === 'update' ? 'Nothing is waiting 👍' : 'No M-Pesa records match');
    const all = $('#all'); if (all) all.onchange = () => document.querySelectorAll('[data-k]').forEach(c => c.checked = all.checked);
    document.querySelectorAll('[data-u]').forEach(b => b.onclick = guard(async () => { const r = await api('mpesa_refresh', { method: 'POST', params: { id: b.dataset.u } }); toast(r.changed ? 'Updated from Safaricom' : 'Safaricom has no newer result yet'); mpList(mode); }));
    document.querySelectorAll('[data-e]').forEach(b => b.onclick = () => { const r = d.rows.find(x => x.id === +b.dataset.e);
      formModal(`Edit M-Pesa record #${r.id}`, [{ name: 'phone', label: 'Phone (2547XXXXXXXX)' }, { name: 'mpesa_receipt', label: 'M-Pesa code' }, { name: 'result_desc', label: 'Note' }], r, async o => { await api('mpesa_payments', { method: 'PUT', params: { id: r.id }, body: o }); toast('Saved'); mpList(mode); }); });
    document.querySelectorAll('[data-d]').forEach(b => b.onclick = guard(async () => { if (!confirm('Delete this M-Pesa record? The sale it paid for is not deleted.')) return; await api('mpesa_payments', { method: 'DELETE', params: { id: b.dataset.d } }); toast('Deleted'); mpList(mode); }));
  };
  ['q'].forEach(i => $('#' + i).oninput = draw); ['st', 'from', 'to'].forEach(i => $('#' + i).onchange = draw);
  const dl = $('#dl'); if (dl) dl.onclick = () => { if (!list.length) return toast('Nothing to export', true); csvDownload('mpesa-payments.csv', [{ h: 'Time', k: 'created_at' }, { h: 'Cashier', k: 'cashier' }, { h: 'Phone', k: 'phone' }, { h: 'Amount', k: 'amount' }, { h: 'Status', k: 'status' }, { h: 'M-Pesa code', k: 'mpesa_receipt' }, { h: 'Sale receipt', k: 'receipt_no' }, { h: 'Note', k: 'result_desc' }], list); };
  const up = $('#upall'); if (up) up.onclick = guard(async () => { const r = await api('mpesa_refresh', { method: 'POST' }); toast(r.asked ? `Asked Safaricom about ${r.asked} payment(s), ${r.changed} updated` : 'Nothing was waiting'); mpList(mode); });
  const bulk = $('#bulk'); if (bulk) bulk.onclick = guard(async () => {
    const ids = [...document.querySelectorAll('[data-k]:checked')].map(c => c.dataset.k); if (!ids.length) return toast('Select at least one record', true);
    if (!confirm(`Delete ${ids.length} M-Pesa record(s)? Sales are not deleted.`)) return;
    let ok = 0, bad = 0; for (const id of ids) { try { await api('mpesa_payments', { method: 'DELETE', params: { id } }); ok++; } catch { bad++; } }
    toast(`${ok} deleted${bad ? `, ${bad} could not be deleted (admin only for received payments)` : ''}`, !!bad); mpList(mode);
  });
  draw();
}

// ================================================================== USERS
async function viewUsersX() {
  const roles = [{ value: 'cashier', label: 'Cashier' }, { value: 'manager', label: 'Manager' }, { value: 'admin', label: 'Admin' }];
  $('#main').innerHTML = `<div class="head"><h2>System Users</h2><div><button class="btn sec" id="imp">Import</button> <button class="btn sec" id="exp">Export</button> <button class="btn" id="add">+ Add user</button></div></div>
    <p style="color:var(--muted);margin:-6px 0 12px">Only an admin can create accounts. <b>Cashier</b>: sells and views own sales. <b>Manager</b>: also products, expenses, reports and voids. <b>Admin</b>: everything, including users and settings.</p>
    <div class="tools" style="margin-bottom:12px"><input id="q" placeholder="Search name or username…" style="width:240px"><select id="rf"><option value="">All roles</option>${roles.map(r => `<option value="${r.value}">${r.label}</option>`).join('')}</select>
      <select id="sf"><option value="">Active and inactive</option><option value="1">Active only</option><option value="0">Inactive only</option></select>
      <span style="flex:1"></span><button class="btn sec" id="bAct">Activate selected</button><button class="btn sec" id="bDeact">Deactivate selected</button><button class="btn bad" id="bDel">Delete selected</button></div><div id="tbl"></div>`;
  let all = [], rows = [];
  const draw = () => {
    const t = $('#q').value.trim().toLowerCase(), rf = $('#rf').value, sf = $('#sf').value;
    rows = all.filter(u => (!rf || u.role === rf) && (sf === '' || String(u.active ? 1 : 0) === sf) && (!t || (u.full_name + ' ' + u.username).toLowerCase().includes(t)));
    $('#tbl').innerHTML = `<table><tr><th class="chkcol"><input type="checkbox" id="all"></th><th>ID</th><th>Full name</th><th>Username</th><th>Role</th><th>Status</th><th>Created at</th><th class="r">Actions</th></tr>${rows.map(u => `<tr><td>${u.id === S.user.id ? '' : `<input type="checkbox" data-k="${u.id}">`}</td><td>#${u.id}</td><td>${esc(u.full_name)}</td><td>${esc(u.username)}</td>
      <td><span class="badge role-${esc(u.role)}">${esc(cap(u.role))}</span></td><td><span class="badge ${u.active ? 'ok' : 'bad'}">${u.active ? 'Active' : 'Inactive'}</span></td><td>${esc(String(u.created_at).slice(0, 19))}</td>
      <td class="r"><button class="btn sec sm" data-e="${u.id}">Update</button> ${u.id === S.user.id ? '<span class="badge">Current User</span>' : `<button class="btn sec sm" data-t="${u.id}">${u.active ? 'Deactivate' : 'Activate'}</button> <button class="btn bad sm" data-x="${u.id}">Delete</button>`}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">No users match</td></tr>'}</table>`;
    const a = $('#all'); a.onchange = () => document.querySelectorAll('[data-k]').forEach(c => c.checked = a.checked);
    document.querySelectorAll('[data-e]').forEach(b => b.onclick = () => { const u = all.find(x => x.id === +b.dataset.e);
      formModal('Update user: ' + u.username, [{ name: 'full_name', label: 'Full name', required: true }, { name: 'role', label: 'Role', type: 'select', options: roles }, { name: 'password', label: 'New password (leave blank to keep)', type: 'password' }, { name: 'active', label: 'Active', type: 'checkbox' }], u,
        async o => { await api('users', { method: 'PUT', params: { id: u.id }, body: o }); toast('Saved'); load(); }); });
    document.querySelectorAll('[data-t]').forEach(b => b.onclick = guard(async () => { await setStatus([+b.dataset.t], !all.find(x => x.id === +b.dataset.t).active); }));
    document.querySelectorAll('[data-x]').forEach(b => b.onclick = guard(async () => { const u = all.find(x => x.id === +b.dataset.x); if (!confirm(`Delete user "${u.username}"? This cannot be undone.`)) return; await api('users', { method: 'DELETE', params: { id: u.id } }); toast('User deleted'); load(); }));
  };
  const load = guard(async () => { all = await api('users'); draw(); });
  const picked = () => [...document.querySelectorAll('[data-k]:checked')].map(c => +c.dataset.k);
  const setStatus = guard(async (ids, active) => { if (!ids.length) return toast('Select at least one user', true); const r = await api('users_status', { method: 'POST', body: { ids, active } }); toast(`${r.count} user(s) ${active ? 'activated' : 'deactivated'}`); load(); });
  $('#bAct').onclick = () => setStatus(picked(), true); $('#bDeact').onclick = () => setStatus(picked(), false);
  $('#bDel').onclick = guard(async () => {
    const ids = picked(); if (!ids.length) return toast('Select at least one user', true);
    if (!confirm(`Delete ${ids.length} user(s)? This cannot be undone. Users who have recorded sales cannot be deleted (deactivate them instead).`)) return;
    const r = await api('users_delete', { method: 'POST', body: { ids } });
    toast(`${r.deleted} deleted${r.blocked.length ? `. Kept because they have sales: ${r.blocked.join(', ')}` : ''}`, !!r.blocked.length); load();
  });
  ['q'].forEach(i => $('#' + i).oninput = draw); ['rf', 'sf'].forEach(i => $('#' + i).onchange = draw);
  $('#add').onclick = () => formModal('New user', [{ name: 'username', label: 'Username', required: true }, { name: 'full_name', label: 'Full name', required: true }, { name: 'password', label: 'Password (min 8 chars)', type: 'password', required: true }, { name: 'role', label: 'Role', type: 'select', options: roles }], {},
    async o => { await api('users', { method: 'POST', body: o }); toast('User created'); load(); });
  $('#exp').onclick = () => csvDownload('users.csv', [{ h: 'username', k: 'username' }, { h: 'full_name', k: 'full_name' }, { h: 'role', k: 'role' }, { h: 'status', csv: u => u.active ? 'active' : 'inactive' }, { h: 'created_at', csv: u => String(u.created_at).slice(0, 19) }], rows.length ? rows : all);
  $('#imp').onclick = () => importDialog({
    title: 'Import users', spec: { username: ['username', 'user', 'login'], full_name: ['full_name', 'name', 'fullname'], role: ['role'], password: ['password', 'pass'], active: ['active', 'status'] },
    help: 'CSV with the columns <b>username, full_name, role, password, active</b>. New users need a password (8+ characters). If the username already exists the record is updated, and a blank password keeps the old one. Roles: cashier, manager or admin. The file from <b>Export</b> can be imported back (its status column is understood).',
    template: { name: 'users-template.csv', text: 'username,full_name,role,password,active\njane,Jane Wanjiru,cashier,ChangeMe123!,yes\npeter,Peter Otieno,manager,ChangeMe456!,yes\n' },
    send: rows => api('users_import', { method: 'POST', body: { rows } }), done: load,
  });
  load();
}

// ================================================================== hook everything in
VIEWS.purchase = viewPurchase; VIEWS.suppliers = viewSuppliersX; VIEWS.expenses = viewExpensesX; VIEWS.mpesa = viewMpesaX; VIEWS.users = viewUsersX;
