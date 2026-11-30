'use strict';
/* RoseFarm POS, release 8 add-ons. Loaded after app.js and replaces/extends these pages:
   Dashboard (5 charts), Sales, Customers, Products, Categories, Stock. No libraries: charts are plain SVG. */
(() => {
const PAYL = { cash: 'Cash', card: 'Card', mpesa: 'M-Pesa', credit: 'Credit' };
const COLORS = ['#2e6b3d', '#c9a24b', '#2c5a7a', '#a8324a', '#6b4e9a', '#d9822b', '#3a9d9d', '#8a8a2e'];
const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const dstr = s => String(s || '').slice(0, 19);
const q$ = (s, r = document) => r.querySelector(s);

// ---------------------------------------------------------------- charts (SVG)
const niceMax = v => { if (!(v > 0)) return 1; const p = 10 ** Math.floor(Math.log10(v)), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
const kfmt = n => { const a = Math.abs(n); return a >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : a >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k' : String(Math.round(n * 10) / 10); };
const svg = (w, h, body) => `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img" style="color:var(--muted);display:block;max-height:${h}px">${body}</svg>`;
const tx = (x, y, t, a = 'middle', extra = '') => `<text x="${x}" y="${y}" text-anchor="${a}" font-size="11" fill="currentColor" ${extra}>${esc(t)}</text>`;
const emptyChart = () => '<div class="empty" style="padding:50px 0">Not enough data yet</div>';
function yAxis(max, W, H, PL, PR, PT, PB) {
  let s = '';
  for (let i = 0; i <= 4; i++) { const y = PT + (H - PT - PB) * (1 - i / 4); s += `<line x1="${PL}" x2="${W - PR}" y1="${y}" y2="${y}" style="stroke:var(--line)" stroke-width="1"/>` + tx(PL - 6, y + 4, kfmt(max * i / 4), 'end'); }
  return s;
}
function barChart(data, o = {}) {
  const W = 640, H = 260, PL = 48, PR = 12, PT = 12, PB = 46;
  if (!data.length || data.every(d => !d.value)) return emptyChart();
  const max = niceMax(Math.max(...data.map(d => d.value))), bw = (W - PL - PR) / data.length;
  let s = yAxis(max, W, H, PL, PR, PT, PB);
  data.forEach((d, i) => {
    const h = (H - PT - PB) * d.value / max, x = PL + i * bw + bw * 0.18, lx = PL + i * bw + bw / 2, ly = H - PB + 14, t = d.label.length > 11 ? d.label.slice(0, 10) + '…' : d.label;
    s += `<rect x="${x}" y="${H - PB - h}" width="${bw * 0.64}" height="${Math.max(h, 0)}" rx="2" fill="${o.color || COLORS[0]}"><title>${esc(d.label)}: ${esc(money(d.value))}</title></rect>`;
    s += data.length > 6 ? `<text x="${lx}" y="${ly}" text-anchor="end" font-size="10" fill="currentColor" transform="rotate(-35 ${lx} ${ly})">${esc(t)}</text>` : tx(lx, ly, t);
  });
  return svg(W, H, s);
}
function lineChart(labels, series, o = {}) {
  const W = 640, H = 260, PL = 48, PR = 14, PT = 12, PB = 36, n = labels.length, all = series.flatMap(s => s.values);
  if (!n || !all.some(v => v > 0)) return emptyChart();
  const max = niceMax(Math.max(...all)), X = i => PL + (n === 1 ? (W - PL - PR) / 2 : (W - PL - PR) * i / (n - 1)), Y = v => PT + (H - PT - PB) * (1 - v / max);
  let s = yAxis(max, W, H, PL, PR, PT, PB);
  series.forEach((se, k) => {
    const col = se.color || COLORS[k % 8], pts = se.values.map((v, i) => `${X(i)},${Y(v)}`).join(' ');
    if (o.area) s += `<polygon points="${X(0)},${Y(0)} ${pts} ${X(n - 1)},${Y(0)}" fill="${col}" opacity="0.22"/>`;
    s += `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linejoin="round"/>`;
    if (n <= 45) se.values.forEach((v, i) => { s += `<circle cx="${X(i)}" cy="${Y(v)}" r="3" fill="${col}"><title>${esc(labels[i])} · ${esc(se.name)}: ${esc(money(v))}</title></circle>`; });
  });
  const step = Math.ceil(n / 8); labels.forEach((l, i) => { if (i % step === 0) s += tx(X(i), H - PB + 16, l); });
  const legend = series.length > 1 ? `<div class="xlegend">${series.map((se, k) => `<span><i style="background:${se.color || COLORS[k % 8]}"></i>${esc(se.name)}</span>`).join('')}</div>` : '';
  return svg(W, H, s) + legend;
}
function pieChart(data) {
  data = data.filter(d => d.value > 0); const tot = data.reduce((a, d) => a + d.value, 0);
  if (!tot) return emptyChart();
  const cx = 110, cy = 110, r = 100; let ang = -Math.PI / 2, s = '';
  data.forEach((d, i) => {
    const a = d.value / tot * 2 * Math.PI, col = COLORS[i % 8], tip = `<title>${esc(d.label)}: ${esc(money(d.value))} (${(d.value / tot * 100).toFixed(1)}%)</title>`;
    if (data.length === 1) s += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${col}">${tip}</circle>`;
    else {
      const x1 = cx + r * Math.cos(ang), y1 = cy + r * Math.sin(ang), x2 = cx + r * Math.cos(ang + a), y2 = cy + r * Math.sin(ang + a);
      s += `<path d="M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${a > Math.PI ? 1 : 0} 1 ${x2},${y2} Z" fill="${col}" style="stroke:var(--paper)" stroke-width="2">${tip}</path>`;
    }
    ang += a;
  });
  const legend = data.map((d, i) => `<div><i style="background:${COLORS[i % 8]}"></i><span>${esc(d.label)}</span><b>${(d.value / tot * 100).toFixed(1)}%</b></div>`).join('');
  return `<div class="xpie"><svg viewBox="0 0 220 220" width="210" height="210" role="img">${s}</svg><div class="xlegend col">${legend}</div></div>`;
}
function scatterChart(pts, o = {}) {
  const W = 640, H = 270, PL = 52, PR = 14, PT = 12, PB = 46;
  if (!pts.length) return emptyChart();
  const ymax = niceMax(Math.max(...pts.map(p => p.y))), xmax = 24;
  let s = yAxis(ymax, W, H, PL, PR, PT, PB);
  for (let h = 0; h <= 24; h += 4) { const x = PL + (W - PL - PR) * h / xmax; s += tx(x, H - PB + 16, h + ':00'); }
  pts.forEach(p => { s += `<circle cx="${PL + (W - PL - PR) * p.x / xmax}" cy="${PT + (H - PT - PB) * (1 - p.y / ymax)}" r="4" fill="${COLORS[2]}" opacity="0.65"><title>${esc(Math.floor(p.x) + ':' + String(Math.round((p.x % 1) * 60)).padStart(2, '0'))} · ${esc(money(p.y))}</title></circle>`; });
  s += tx((PL + W - PR) / 2, H - 6, o.xl || 'Time of day') + `<text x="12" y="${H / 2}" font-size="11" fill="currentColor" text-anchor="middle" transform="rotate(-90 12 ${H / 2})">${esc(o.yl || 'Sale total')}</text>`;
  return svg(W, H, s);
}
const chartCard = (title, sub, body) => `<div class="card xchart"><b>${esc(title)}</b><div class="xsub">${esc(sub)}</div>${body}</div>`;

// ---------------------------------------------------------------- CSV helpers
function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0], sep = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = [], cur = '', inq = false;
  const endRow = () => { row.push(cur); cur = ''; if (row.some(c => c.trim() !== '')) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inq) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inq = false; } else cur += ch; }
    else if (ch === '"') inq = true;
    else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; endRow(); }
    else cur += ch;
  }
  endRow();
  return rows;
}
function mapRows(text, spec) {
  const rows = parseCsv(text); if (rows.length < 2) return { rows: [], cols: [] };
  const norm = h => String(h).toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const head = rows[0].map(norm), idx = {};
  for (const [key, names] of Object.entries(spec)) { const i = head.findIndex(h => names.includes(h)); if (i >= 0) idx[key] = i; }
  return { cols: Object.keys(idx), rows: rows.slice(1).map(r => { const o = {}; for (const k in idx) o[k] = (r[idx[k]] ?? '').trim(); return o; }) };
}
const chunk = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
function chunkByReceipt(rows, max = 500) {
  const out = []; let cur = [], i = 0;
  while (i < rows.length) {
    const k = rows[i].receipt_no; let j = i + 1;
    if (k) while (j < rows.length && rows[j].receipt_no === k) j++;
    const g = rows.slice(i, j); if (cur.length && cur.length + g.length > max) { out.push(cur); cur = []; } cur.push(...g); i = j;
  }
  if (cur.length) out.push(cur);
  return out;
}
function downloadText(name, text) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const typeClear = msg => { const v = prompt(msg + '\n\nThis cannot be undone. Type CLEAR to confirm:'); return v !== null && v.trim() === 'CLEAR'; };

/** Import wizard: pick a CSV, preview, send in batches, show a summary. o = { title, help, spec, template, send(rows, el), chunks?(rows), extra?, done?() } */
function importDialog(o) {
  const m = modal(`<h3>${esc(o.title)}</h3><p style="color:var(--muted);margin-top:0">${o.help}</p>${o.extra || ''}
    <div class="field"><label>CSV file</label><input type="file" id="xf" accept=".csv,text/csv,text/plain"></div>
    <div id="xinfo" style="margin:6px 0;color:var(--muted)"></div><div id="xres"></div>
    <div class="actions"><button type="button" class="btn sec" data-t>Download template</button><button type="button" class="btn sec" data-x>Close</button><button type="button" class="btn" id="xgo" disabled>Import</button></div>`, true, true);
  let rows = [];
  $('[data-x]', m.el).onclick = m.close;
  $('[data-t]', m.el).onclick = () => downloadText(o.template.name, o.template.text);
  $('#xf', m.el).onchange = e => {
    const f = e.target.files[0]; if (!f) return;
    const rd = new FileReader();
    rd.onload = () => {
      const r = mapRows(String(rd.result), o.spec); rows = r.rows;
      $('#xinfo', m.el).innerHTML = rows.length ? `<b>${rows.length}</b> row(s) found. Columns used: ${esc(r.cols.join(', '))}.` : '<span style="color:var(--bad)">No data rows found. Check that the first line holds the column names.</span>';
      $('#xgo', m.el).disabled = !rows.length;
    };
    rd.readAsText(f);
  };
  $('#xgo', m.el).onclick = guard(async () => {
    const btn = $('#xgo', m.el); btn.disabled = true;
    const parts = o.chunks ? o.chunks(rows) : chunk(rows, 300), tot = {}, errs = [];
    try {
      for (let i = 0; i < parts.length; i++) {
        $('#xinfo', m.el).textContent = `Importing… batch ${i + 1} of ${parts.length}`;
        const r = await o.send(parts[i], m.el);
        for (const [k, v] of Object.entries(r)) { if (typeof v === 'number' && k !== 'error_count') tot[k] = (tot[k] || 0) + v; }
        (r.errors || []).forEach(e => errs.push(e));
      }
    } finally { btn.disabled = false; }
    $('#xinfo', m.el).textContent = '';
    $('#xres', m.el).innerHTML = `<div class="card" style="margin:8px 0"><b>Done.</b> ${Object.entries(tot).map(([k, v]) => `${esc(k.replace(/_/g, ' '))}: <b>${v}</b>`).join(' · ') || 'Nothing changed.'}
      ${errs.length ? `<div style="margin-top:8px;color:var(--bad);max-height:150px;overflow:auto">${errs.length} problem(s):<br>${errs.slice(0, 40).map(esc).join('<br>')}</div>` : ''}</div>`;
    toast('Import finished'); if (o.done) o.done();
  });
}
const tabsBar = (items, active) => `<div class="xtabs">${items.map(([k, l]) => `<button type="button" class="xtab ${k === active ? 'on' : ''}" data-t="${k}">${l}</button>`).join('')}</div>`;
const dl = (name, cols, rows) => csvDownload(name, cols, rows);
const badge = (t, c = '') => `<span class="badge ${c}">${esc(t)}</span>`;

// ---------------------------------------------------------------- receipt (adds credit balance and returns) + sale detail
const _receipt = receiptHtml;
receiptHtml = s => {
  let h = _receipt(s), x = '';
  if (s.returned_total > 0) x += `<div class="ri"><span>Returned</span><span>-${Number(s.returned_total).toFixed(2)}</span></div>`;
  if (num(s.amount_due) > 0) x += `<div class="ri"><b>BALANCE DUE (credit)</b><b>${Number(s.amount_due).toFixed(2)}</b></div>`;
  const i = h.lastIndexOf('<hr>');
  return x && i > 0 ? h.slice(0, i) + x + h.slice(i) : h;
};
const printSale = s => { $('#receipt-print').innerHTML = receiptHtml(s); window.print(); };
function trackOf(r) {
  const tot = num(r.total), ret = num(r.returned ?? r.returned_total);
  if (r.status === 'voided') return ['Voided', 'bad'];
  if (ret > 0 && ret >= tot - 0.005) return ['Fully returned', 'warn'];
  if (num(r.amount_due) > 0) return ['Owing ' + money(r.amount_due), 'warn'];
  if (ret > 0) return ['Partly returned', 'warn'];
  return ['Paid', 'ok'];
}
function openReturn(s, done) {
  const rows = s.items.filter(i => num(i.qty) - num(i.returned_qty) > 1e-9);
  if (!rows.length) return toast('Everything on this sale has already been returned', true);
  const m = modal(`<h3>Return items: ${esc(s.receipt_no)}</h3><p style="color:var(--muted);margin-top:0">Enter how many of each item the customer is bringing back.${num(s.amount_due) > 0 ? ' This is a credit sale, so the value reduces what the customer still owes.' : ''}</p>
    <table style="box-shadow:none"><tr><th>Item</th><th class="r">Price</th><th class="r">Can return</th><th class="r">Return qty</th></tr>
    ${rows.map(i => { const av = +(num(i.qty) - num(i.returned_qty)).toFixed(3); return `<tr><td>${esc(i.name)}</td><td class="r">${money(i.price)}</td><td class="r">${qfmt(av)} ${esc(i.unit)}</td><td class="r"><input type="number" min="0" max="${av}" step="${isDec(i.unit) ? 'any' : '1'}" data-i="${i.id}" style="width:90px" placeholder="0"></td></tr>`; }).join('')}</table>
    <div class="field" style="margin-top:10px"><label>Reason</label><input id="rr" placeholder="e.g. damaged, wrong item, expired"></div>
    <div class="field"><label>Refund paid as</label><select id="rm"><option value="cash">Cash</option><option value="mpesa">M-Pesa</option><option value="card">Card</option></select></div>
    <div class="field chk"><input type="checkbox" id="rs" checked><label for="rs" style="margin:0">Put the items back into stock</label></div>
    <div class="actions"><button type="button" class="btn sec" data-x>Cancel</button><button type="button" class="btn" id="rgo">Process return</button></div>`, true, true);
  $('[data-x]', m.el).onclick = m.close;
  $('#rgo', m.el).onclick = guard(async () => {
    const items = [...m.el.querySelectorAll('input[data-i]')].map(e => ({ sale_item_id: +e.dataset.i, qty: num(e.value) })).filter(x => x.qty > 0);
    if (!items.length) return toast('Enter a quantity to return', true);
    const r = await api('returns', { method: 'POST', body: { sale_id: s.id, items, reason: $('#rr', m.el).value, refund_method: $('#rm', m.el).value, restock: $('#rs', m.el).checked } });
    m.close(); toast('Return processed'); if (done) done(r);
  });
}
showReceipt = s => {
  const [tl, tc] = trackOf(s), canRet = isManager() && s.status === 'completed';
  const steps = [[s.created_at, 'Sale recorded', `${s.receipt_no} · ${PAYL[s.payment_method] || s.payment_method} · by ${s.cashier}`]];
  if (s.payment_method === 'credit') steps.push([s.created_at, 'Sold on credit', `Paid now ${money(s.amount_paid)} · balance ${money(num(s.total) - num(s.amount_paid))}`]);
  (s.returns || []).forEach(r => steps.push([r.created_at, 'Return ' + r.return_no, `${money(r.total)} (${r.refund_method})${r.reason ? ' · ' + r.reason : ''}`]));
  if (s.status === 'voided') steps.push([null, 'Voided', 'Items were put back in stock']);
  const m = modal(`<div class="xdetail"><div>${receiptHtml(s)}</div><div><h4 style="margin:0 0 8px">Tracking ${badge(tl, tc)}</h4>
    <ul class="xtl">${steps.map(t => `<li><b>${esc(t[1])}</b><small>${t[0] ? esc(fdt(t[0])) + ' · ' : ''}${esc(t[2])}</small></li>`).join('')}</ul>
    <table style="box-shadow:none;margin-top:8px"><tr><th>Item</th><th class="r">Sold</th><th class="r">Returned</th></tr>${s.items.map(i => `<tr><td>${esc(i.name)}</td><td class="r">${qfmt(i.qty)}</td><td class="r">${qfmt(i.returned_qty || 0)}</td></tr>`).join('')}</table></div></div>
    <div class="actions"><button type="button" class="btn sec" data-x>Close</button>
    ${s.customer_id && num(s.amount_due) > 0 ? '<button type="button" class="btn sec" data-pay>Record payment</button>' : ''}
    ${canRet ? '<button type="button" class="btn sec" data-ret>Return items</button><button type="button" class="btn bad" data-void>Void sale</button>' : ''}
    ${isManager() ? '<button type="button" class="btn bad" data-del>Delete</button>' : ''}<button type="button" class="btn" data-p>Print receipt</button></div>`, true);
  const after = () => { m.close(); if (S.view === 'sales' && S.sxReload) S.sxReload(); if (S.view === 'customers' && S.cxReload) S.cxReload(); };
  $('[data-x]', m.el).onclick = m.close;
  $('[data-p]', m.el).onclick = () => printSale(s);
  const on = (sel, fn) => { const b = $(sel, m.el); if (b) b.onclick = guard(fn); };
  on('[data-ret]', async () => { m.close(); openReturn(s, async () => { if (S.sxReload) S.sxReload(); if (S.cxReload) S.cxReload(); showReceipt(await api('sales', { params: { id: s.id } })); }); });
  on('[data-void]', async () => { if (!confirm('Void this sale and return the items to stock?')) return; await api('void', { method: 'POST', params: { id: s.id } }); toast('Sale voided'); after(); });
  on('[data-del]', async () => { if (!confirm(`Delete sale ${s.receipt_no} permanently? Its items go back into stock.`)) return; await api('sales', { method: 'DELETE', params: { id: s.id } }); toast('Sale deleted'); after(); });
  on('[data-pay]', async () => { m.close(); payDebt({ id: s.customer_id, name: s.customer_name, balance: null }, () => { if (S.sxReload) S.sxReload(); }); });
};

// ---------------------------------------------------------------- Sales page
async function viewSalesX() {
  const mgr = isManager(), st = S.sx || (S.sx = { tab: 'list', f: { from: today(), to: today(), all: false, q: '', payment: '', status: '', extra: '', min: '', max: '' } }), f = st.f;
  if (!mgr && st.tab === 'returns') st.tab = 'list';
  const params = () => {
    const p = f.all ? { range: 'all' } : { from: f.from, to: f.to };
    if (f.q) p.q = f.q; if (f.payment) p.payment = f.payment; if (f.status) p.status = f.status;
    if (f.extra === 'owing') p.owing = 1; if (f.extra === 'returned') p.returned = 1;
    if (f.min !== '') p.min = f.min; if (f.max !== '') p.max = f.max;
    return p;
  };
  const opt = (v, cur, l) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${l}</option>`;
  $('#main').innerHTML = `<div class="head"><h2>Sales</h2><div class="tools">
      <button class="btn sec" id="xexp">Export sales</button><button class="btn sec" id="xexpi">Export items</button>
      ${mgr ? '<button class="btn sec" id="ximp">Import</button>' : ''}${isAdmin() ? '<button class="btn bad" id="xclr">Clear all sales</button>' : ''}</div></div>
    <div class="card xfilters"><div class="tools">
      <label>From</label><input type="date" id="sf_from" value="${esc(f.from)}"><label>To</label><input type="date" id="sf_to" value="${esc(f.to)}">
      <label class="chkl"><input type="checkbox" id="sf_all" ${f.all ? 'checked' : ''}> All dates</label>
      <input id="sf_q" placeholder="Search receipt, customer, cashier, product…" value="${esc(f.q)}" style="min-width:260px"></div>
      <div class="tools" style="margin-top:8px"><select id="sf_pay">${opt('', f.payment, 'Any payment')}${Object.entries(PAYL).map(([k, v]) => opt(k, f.payment, v)).join('')}</select>
      <select id="sf_st">${opt('', f.status, 'Any status')}${opt('completed', f.status, 'Completed')}${opt('voided', f.status, 'Voided')}</select>
      <select id="sf_ex">${opt('', f.extra, 'All sales')}${opt('owing', f.extra, 'Owing (credit)')}${opt('returned', f.extra, 'Has returns')}</select>
      <input type="number" id="sf_min" placeholder="Min total" value="${esc(f.min)}" style="width:110px"><input type="number" id="sf_max" placeholder="Max total" value="${esc(f.max)}" style="width:110px">
      <button class="btn" id="sf_go">Apply filters</button><button class="btn sec" id="sf_rs">Reset</button></div></div>
    <div id="xkpi" class="grid g4 dtiles" style="margin:12px 0"></div>
    ${tabsBar([['list', 'Sales list'], ['analysis', 'Analysis'], ...(mgr ? [['returns', 'Returns']] : [])], st.tab)}<div id="xbody"></div>`;
  const readF = () => { f.from = $('#sf_from').value || today(); f.to = $('#sf_to').value || today(); f.all = $('#sf_all').checked; f.q = $('#sf_q').value.trim(); f.payment = $('#sf_pay').value; f.status = $('#sf_st').value; f.extra = $('#sf_ex').value; f.min = $('#sf_min').value; f.max = $('#sf_max').value; };
  const drawKpi = () => {
    const k = st.stats; if (!k) return;
    $('#xkpi').innerHTML = [statCard('Total sales', money(k.total), `${k.completed} completed sale(s)`), statCard('Net after returns', money(k.net), `returns ${money(k.returns)}`), statCard('Average sale', money(k.avg), `${qfmt(k.units)} items sold`),
      statCard('Voided', money(k.voided_total), `${k.voided} sale(s)`), statCard('Credit owed', money(k.outstanding), 'unpaid on credit sales'), ...(k.profit != null ? [statCard('Gross profit', money(k.profit), 'before discounts')] : [])].join('');
  };
  const drawBody = async () => {
    const k = st.stats, rows = st.rows || [];
    if (!k) return;
    if (st.tab === 'list') {
      $('#xbody').innerHTML = `<p style="color:var(--muted)">${rows.length} sale(s) shown · completed total <b>${money(k.total)}</b></p><div style="overflow:auto"><table><tr><th>Receipt</th><th>Date</th><th>Cashier</th><th>Customer</th><th class="r">Items</th><th>Payment</th><th class="r">Total</th><th class="r">Returned</th><th>Tracking</th><th class="r">Actions</th></tr>
      ${rows.map(r => { const [tl, tc] = trackOf(r); return `<tr class="click" data-id="${r.id}"><td>${esc(r.receipt_no)}</td><td>${esc(fdt(r.created_at))}</td><td>${esc(r.cashier)}</td><td>${esc(r.customer_name || '—')}</td><td class="r">${r.items}</td><td>${esc(PAYL[r.payment_method] || r.payment_method)}</td><td class="r">${money(r.total)}</td><td class="r">${num(r.returned) ? money(r.returned) : '—'}</td><td>${badge(tl, tc)}</td>
        <td class="r" style="white-space:nowrap"><button class="btn sec sm" data-act="view" data-id="${r.id}">View</button> <button class="btn sec sm" data-act="print" data-id="${r.id}">Print</button>${mgr && r.status === 'completed' ? ` <button class="btn sec sm" data-act="ret" data-id="${r.id}">Return</button>` : ''}${mgr ? ` <button class="btn bad sm" data-act="del" data-id="${r.id}">Delete</button>` : ''}</td></tr>`; }).join('') || '<tr><td colspan="10" class="empty">No sales match these filters</td></tr>'}</table></div>`;
    } else if (st.tab === 'analysis') {
      const top = k.top.map(t => `<tr><td>${esc(t.name)}</td><td class="r">${qfmt(t.qty)} ${esc(t.unit)}</td><td class="r">${money(t.revenue)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No data</td></tr>';
      const cash = k.by_cashier.map(t => `<tr><td>${esc(t.label)}</td><td class="r">${t.count}</td><td class="r">${money(t.total)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No data</td></tr>';
      $('#xbody').innerHTML = `<div class="grid g2">${chartCard('Sales per day', 'Completed sales in the selected period', barChart(k.by_day.map(d => ({ label: d.label.slice(5), value: d.total }))))}
        ${chartCard('Payment methods', 'Share of sales value', pieChart(k.by_payment.map(d => ({ label: PAYL[d.label] || d.label, value: d.total }))))}
        ${chartCard('Busiest hours', 'Sales value by hour of day', barChart(k.by_hour.map(h => ({ label: h.hour + ':00', value: h.total })), { color: COLORS[2] }))}
        <div class="card xchart"><b>Top products</b><table style="box-shadow:none;margin-top:8px"><tr><th>Product</th><th class="r">Qty</th><th class="r">Revenue</th></tr>${top}</table></div>
        <div class="card xchart"><b>By cashier</b><table style="box-shadow:none;margin-top:8px"><tr><th>Cashier</th><th class="r">Sales</th><th class="r">Total</th></tr>${cash}</table></div>
        <div class="card xchart"><b>Summary</b><table style="box-shadow:none;margin-top:8px">${[['Sales value (subtotal)', k.subtotal], ['Discounts given', k.discount], ['Tax collected', k.tax], ['Total sales', k.total], ['Returns refunded', k.returns], ['Net sales', k.net]].map(([a, v]) => `<tr><td>${a}</td><td class="r">${money(v)}</td></tr>`).join('')}</table></div></div>`;
    } else {
      const rr = await api('returns');
      $('#xbody').innerHTML = `<div class="tools" style="margin:6px 0"><button class="btn sec sm" id="xrexp">Export returns</button></div><div style="overflow:auto"><table><tr><th>Return</th><th>Date</th><th>Receipt</th><th>Items</th><th class="r">Refund</th><th>Method</th><th>Reason</th><th>By</th></tr>
        ${rr.map(r => `<tr class="click" data-sale="${r.sale_id}"><td>${esc(r.return_no)}</td><td>${esc(fdt(r.created_at))}</td><td>${esc(r.receipt_no)}</td><td>${esc(r.items || '')}</td><td class="r">${money(r.total)}</td><td>${esc(r.refund_method === 'account' ? 'Off customer debt' : r.refund_method)}</td><td>${esc(r.reason || '')}</td><td>${esc(r.processed_by || '')}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">No returns yet</td></tr>'}</table></div>`;
      $('#xrexp').onclick = () => dl(`returns-${today()}.csv`, [{ h: 'Return', k: 'return_no' }, { h: 'Date', csv: r => dstr(r.created_at) }, { h: 'Receipt', k: 'receipt_no' }, { h: 'Items', k: 'items' }, { h: 'Refund', k: 'total' }, { h: 'Method', k: 'refund_method' }, { h: 'Reason', k: 'reason' }, { h: 'By', k: 'processed_by' }], rr);
    }
  };
  const reload = guard(async () => {
    const [rows, stats] = await Promise.all([api('sales', { params: params() }), api('sales_stats', { params: params() })]);
    st.rows = rows; st.stats = stats; drawKpi(); await drawBody();
  });
  S.sxReload = reload;
  q$('.xtabs').onclick = e => { const b = e.target.closest('[data-t]'); if (!b) return; st.tab = b.dataset.t; document.querySelectorAll('.xtab').forEach(x => x.classList.toggle('on', x === b)); guard(drawBody)(); };
  $('#xbody').onclick = guard(async e => {
    const b = e.target.closest('[data-act]'), tr = e.target.closest('tr[data-id],tr[data-sale]');
    if (b) {
      const id = b.dataset.id, a = b.dataset.act;
      if (a === 'print') return printSale(await api('sales', { params: { id } }));
      if (a === 'ret') return openReturn(await api('sales', { params: { id } }), () => reload());
      if (a === 'del') { if (!confirm('Delete this sale permanently? Its items go back into stock.')) return; await api('sales', { method: 'DELETE', params: { id } }); toast('Sale deleted'); return reload(); }
      return showReceipt(await api('sales', { params: { id } }));
    }
    if (tr) showReceipt(await api('sales', { params: { id: tr.dataset.id || tr.dataset.sale } }));
  });
  $('#sf_go').onclick = () => { readF(); reload(); };
  $('#sf_q').onkeydown = e => { if (e.key === 'Enter') { readF(); reload(); } };
  $('#sf_rs').onclick = () => { Object.assign(f, { from: today(), to: today(), all: false, q: '', payment: '', status: '', extra: '', min: '', max: '' }); viewSalesX(); };
  $('#xexp').onclick = guard(async () => { readF(); const rows = st.rows || await api('sales', { params: params() });
    dl(`sales-${today()}.csv`, [{ h: 'Receipt', k: 'receipt_no' }, { h: 'Date', csv: r => dstr(r.created_at) }, { h: 'Cashier', k: 'cashier' }, { h: 'Customer', csv: r => r.customer_name || '' }, { h: 'Items', k: 'items' }, { h: 'Payment', k: 'payment_method' }, { h: 'Total', k: 'total' }, { h: 'Paid', k: 'amount_paid' }, { h: 'Balance due', k: 'amount_due' }, { h: 'Returned', k: 'returned' }, { h: 'Status', k: 'status' }], rows); });
  $('#xexpi').onclick = guard(async () => { readF(); const rows = await api('sales_items', { params: params() });
    dl(`sales-items-${today()}.csv`, ['receipt_no', 'date', 'customer', 'cashier', 'payment_method', 'status', 'sku', 'product', 'qty', 'unit', 'price', 'line_total', 'discount', 'tax'].map(k => ({ h: k, csv: r => k === 'date' ? dstr(r.date) : r[k] })), rows); });
  if (mgr) $('#ximp').onclick = () => importDialog({
    title: 'Import sales from CSV', help: 'One row per item sold. Rows with the same <b>receipt_no</b> become one sale. Needed columns: <b>date</b>, <b>product</b> (or sku), <b>qty</b>, <b>price</b>. Optional: customer, payment_method, status, discount, tax, unit, line_total. Imported sales are history only: <b>stock is not changed</b>. Receipts already in the system are skipped. The "Export items" file can be imported as is.',
    spec: { receipt_no: ['receipt_no', 'receipt', 'receipt_number'], date: ['date', 'created_at', 'datetime'], customer: ['customer', 'customer_name'], payment_method: ['payment_method', 'payment', 'method'], status: ['status'], sku: ['sku'], product: ['product', 'name', 'item', 'product_name'], qty: ['qty', 'quantity'], unit: ['unit'], price: ['price', 'unit_price'], line_total: ['line_total', 'amount'], discount: ['discount'], tax: ['tax'] },
    template: { name: 'sales-import-template.csv', text: 'receipt_no,date,customer,payment_method,sku,product,qty,price\r\nR-1001,2026-11-01 10:30,Jane Wanjiru,cash,MLK001,Fresh Milk 500ml,2,65\r\nR-1001,2026-11-01 10:30,Jane Wanjiru,cash,EGG001,Eggs tray,1,450\r\n' },
    chunks: rows => chunkByReceipt(rows), send: rows => api('sales_import', { method: 'POST', body: { rows } }), done: () => reload(),
  });
  if (isAdmin()) $('#xclr').onclick = guard(async () => {
    if (!typeClear('Clear ALL sales, returns and customer payments? Receipt numbers restart at RC000001.')) return;
    await api('sales_clear', { method: 'POST', body: { confirm: 'CLEAR', restock: confirm('Also put the sold items back into stock?\n\nOK = yes, restock   Cancel = leave stock as it is') } });
    toast('All sales cleared'); reload();
  });
  reload();
}

// ---------------------------------------------------------------- Customers page
function payDebt(c, done) {
  const go = bal => formModal(`Record payment: ${c.name}`, [{ name: 'amount', label: `Amount received (owes ${money(bal)})`, type: 'number', step: '0.01', required: true, default: bal }, { name: 'method', label: 'Paid by', type: 'select', options: [{ value: 'cash', label: 'Cash' }, { value: 'mpesa', label: 'M-Pesa' }, { value: 'card', label: 'Card' }, { value: 'bank', label: 'Bank' }], default: 'cash' }, { name: 'note', label: 'Note (optional)' }], {},
    async o => { const r = await api('customer_payment', { method: 'POST', body: { customer_id: c.id, ...o } }); toast(`Payment saved. Balance now ${money(r.balance)}`); if (done) done(r); });
  if (c.balance != null) return go(c.balance);
  guard(async () => { const r = await api('customers'); const x = r.find(z => z.id === c.id); if (!x || x.balance <= 0) return toast('This customer owes nothing'); go(x.balance); })();
}
async function viewCustomersX() {
  const mgr = isManager(), st = S.cx || (S.cx = { tab: 'all', sel: 0, q: '', group: '' });
  if (!mgr) st.tab = 'all';
  const custFields = groups => [{ name: 'first_name', label: 'First name', required: true }, { name: 'last_name', label: 'Last name' }, { name: 'phone', label: 'Phone' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'address', label: 'Address' },
    { name: 'group_id', label: 'Customer group', type: 'select', options: [{ value: '', label: '— no group —' }, ...groups.map(g => ({ value: g.id, label: g.name }))] }];
  $('#main').innerHTML = `<div class="head"><h2>Customers</h2><button class="btn" id="xadd">+ Add customer</button></div>
    ${mgr ? tabsBar([['overview', 'Overview'], ['all', 'All customers'], ['groups', 'Customer groups'], ['history', 'Purchase history'], ['payments', 'Payment history'], ['debts', 'Credit &amp; debts']], st.tab) : ''}<div id="xbody"></div>`;
  const body = $('#xbody'), reload = guard(async () => { await draw(); }); S.cxReload = reload;
  const custSelect = (all, sel) => `<select id="xsel" style="min-width:240px"><option value="0">All customers</option>${all.map(c => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}${c.phone ? ' · ' + esc(c.phone) : ''}</option>`).join('')}</select>`;
  const salesTable = rows => `<div style="overflow:auto"><table><tr><th>Receipt</th><th>Date</th><th>Customer</th><th class="r">Items</th><th>Payment</th><th class="r">Total</th><th class="r">Paid</th><th class="r">Due</th><th>Tracking</th></tr>${rows.map(r => { const [tl, tc] = trackOf(r); return `<tr class="click" data-sale="${r.id}"><td>${esc(r.receipt_no)}</td><td>${esc(fdt(r.created_at))}</td><td>${esc(r.customer_name || '')}</td><td class="r">${r.items}</td><td>${esc(PAYL[r.payment_method] || r.payment_method)}</td><td class="r">${money(r.total)}</td><td class="r">${money(r.amount_paid)}</td><td class="r">${num(r.amount_due) ? money(r.amount_due) : '—'}</td><td>${badge(tl, tc)}</td></tr>`; }).join('') || '<tr><td colspan="9" class="empty">No purchases</td></tr>'}</table></div>`;
  async function draw() {
    const all = await api('customers'), groups = await api('customer_groups');
    if (st.tab === 'overview') {
      const o = await api('customer_overview');
      body.innerHTML = `<div class="grid g4 dtiles">${statCard('Customers', o.customers, `${o.new_month} new this month`)}${statCard('Groups', o.groups, `${o.ungrouped} customer(s) with no group`)}${statCard('Owed by customers', money(o.debt), `${o.debtors} customer(s) owe money`)}${statCard('Debt collected (month)', money(o.collected_month), `customer purchases ${money(o.spend_month)}`)}</div>
        <div class="grid g2" style="margin-top:12px">${chartCard('Customers by group', 'How your customers are split', pieChart(o.by_group.map(g => ({ label: g.label, value: g.value }))))}
        ${chartCard('Top customers', 'By total spent', barChart(o.top.map(t => ({ label: t.name, value: t.total })), { color: COLORS[1] }))}</div>`;
    } else if (st.tab === 'groups') {
      body.innerHTML = `<div class="tools" style="margin-bottom:10px"><button class="btn" id="gadd">+ New group</button><button class="btn sec" id="gasg">Assign customers to a group</button></div>
        <div style="overflow:auto"><table><tr><th>Group</th><th>Description</th><th class="r">Customers</th><th class="r">Total spent</th><th class="r">Owing</th><th class="r">Actions</th></tr>${groups.map(g => `<tr><td><b>${esc(g.name)}</b></td><td>${esc(g.description || '')}</td><td class="r">${g.members}</td><td class="r">${money(g.total_spent)}</td><td class="r">${g.balance > 0 ? money(g.balance) : '—'}</td><td class="r"><button class="btn sec sm" data-ge="${g.id}">Edit</button> <button class="btn bad sm" data-gd="${g.id}">Delete</button></td></tr>`).join('') || '<tr><td colspan="6" class="empty">No groups yet. Create one, e.g. Wholesale, Retail, Staff.</td></tr>'}</table></div>`;
      const gf = [{ name: 'name', label: 'Group name', required: true }, { name: 'description', label: 'Description (optional)' }];
      $('#gadd').onclick = () => formModal('New group', gf, {}, async o => { await api('customer_groups', { method: 'POST', body: o }); toast('Group created'); reload(); });
      body.querySelectorAll('[data-ge]').forEach(b => b.onclick = () => { const g = groups.find(x => x.id === +b.dataset.ge); formModal('Edit group', gf, g, async o => { await api('customer_groups', { method: 'PUT', params: { id: g.id }, body: o }); reload(); }); });
      body.querySelectorAll('[data-gd]').forEach(b => b.onclick = guard(async () => { if (confirm('Delete this group? Its customers stay, they just have no group.')) { await api('customer_groups', { method: 'DELETE', params: { id: b.dataset.gd } }); reload(); } }));
      $('#gasg').onclick = () => {
        if (!groups.length) return toast('Create a group first', true);
        const m = modal(`<h3>Assign customers to a group</h3><div class="field"><label>Group</label><select id="ag">${groups.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}<option value="">— remove from any group —</option></select></div>
          <div class="field"><input id="aq" placeholder="Filter customers…"></div><div style="max-height:260px;overflow:auto;border:1px solid var(--line);padding:6px" id="al">${all.map(c => `<label class="chkl" style="display:block" data-n="${esc((c.name + ' ' + (c.phone || '')).toLowerCase())}"><input type="checkbox" value="${c.id}"> ${esc(c.name)} <small style="color:var(--muted)">${esc(c.group_name || 'no group')}</small></label>`).join('')}</div>
          <div class="actions"><button type="button" class="btn sec" data-x>Cancel</button><button type="button" class="btn" id="ago">Assign</button></div>`, true, true);
        $('[data-x]', m.el).onclick = m.close;
        $('#aq', m.el).oninput = e => { const t = e.target.value.toLowerCase(); m.el.querySelectorAll('#al label').forEach(l => l.style.display = l.dataset.n.includes(t) ? 'block' : 'none'); };
        $('#ago', m.el).onclick = guard(async () => { const ids = [...m.el.querySelectorAll('#al input:checked')].map(i => +i.value); if (!ids.length) return toast('Tick at least one customer', true); await api('customer_group_assign', { method: 'POST', body: { group_id: $('#ag', m.el).value, customer_ids: ids } }); m.close(); toast('Updated'); reload(); });
      };
    } else if (st.tab === 'history') {
      const h = await api('customer_history', { params: { id: st.sel } }), c = h.customer;
      body.innerHTML = `<div class="tools" style="margin-bottom:10px"><label>Customer</label>${custSelect(all, st.sel)}</div>
        ${c ? `<div class="grid g4 dtiles">${statCard('Orders', c.orders)}${statCard('Total spent', money(c.total_spent))}${statCard('Owes', money(c.balance))}${statCard('Last purchase', c.last_purchase ? esc(fdt(c.last_purchase)) : '—')}</div>` : ''}
        <div class="grid g2" style="margin-top:12px"><div class="card"><b>Most bought products</b><table style="box-shadow:none;margin-top:8px"><tr><th>Product</th><th class="r">Qty</th><th class="r">Orders</th><th class="r">Spent</th></tr>${h.products.map(p => `<tr><td>${esc(p.name)}</td><td class="r">${qfmt(p.qty)} ${esc(p.unit)}</td><td class="r">${p.orders}</td><td class="r">${money(p.spent)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No purchases</td></tr>'}</table></div></div>
        <h3 style="margin:14px 0 6px">${c ? esc(c.name) + ': purchases' : 'All customer purchases'}</h3>${salesTable(h.sales)}`;
      $('#xsel').onchange = e => { st.sel = +e.target.value; reload(); };
    } else if (st.tab === 'payments') {
      const rows = await api('customer_payments', { params: { id: st.sel } }), cur = all.find(c => c.id === st.sel), debtPaid = rows.filter(r => r.kind === 'Debt payment').reduce((a, r) => a + r.amount, 0);
      body.innerHTML = `<div class="tools" style="margin-bottom:10px"><label>Customer</label>${custSelect(all, st.sel)}${cur && cur.balance > 0 ? '<button class="btn" id="xpay">Record payment</button>' : ''}<button class="btn sec" id="xpexp">Export</button></div>
        <div class="grid g4 dtiles">${statCard('Payments listed', rows.length)}${statCard('Total received', money(rows.reduce((a, r) => a + r.amount, 0)))}${statCard('Of which debt payments', money(debtPaid))}${cur ? statCard('Still owes', money(cur.balance)) : ''}</div>
        <div style="overflow:auto;margin-top:12px"><table><tr><th>Date</th><th>Customer</th><th>Type</th><th>Method</th><th>Reference</th><th class="r">Amount</th></tr>${rows.map(r => `<tr><td>${esc(fdt(r.created_at))}</td><td>${esc(r.customer)}</td><td>${badge(r.kind, r.kind === 'Debt payment' ? 'ok' : '')}</td><td>${esc(PAYL[r.method] || r.method)}</td><td>${esc(r.ref)}</td><td class="r">${money(r.amount)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No payments yet</td></tr>'}</table></div>`;
      $('#xsel').onchange = e => { st.sel = +e.target.value; reload(); };
      if ($('#xpay')) $('#xpay').onclick = () => payDebt(cur, reload);
      $('#xpexp').onclick = () => dl(`customer-payments-${today()}.csv`, [{ h: 'Date', csv: r => dstr(r.created_at) }, { h: 'Customer', k: 'customer' }, { h: 'Type', k: 'kind' }, { h: 'Method', k: 'method' }, { h: 'Reference', k: 'ref' }, { h: 'Amount', k: 'amount' }], rows);
    } else if (st.tab === 'debts') {
      const rows = await api('debts'), tot = rows.reduce((a, r) => a + r.balance, 0);
      body.innerHTML = `<div class="grid g4 dtiles">${statCard('Total owed to you', money(tot), `${rows.length} customer(s)`)}${statCard('Largest debt', rows[0] ? money(rows[0].balance) : '—', rows[0] ? esc(rows[0].name) : '')}</div>
        <p style="color:var(--muted);margin:10px 0">Credit sales are made at the Point of Sale by choosing <b>Credit</b> and a customer. Payments clear the oldest credit sale first.</p>
        <div class="tools" style="margin-bottom:8px"><button class="btn sec" id="xdexp">Export debts</button></div>
        <div style="overflow:auto"><table><tr><th>Customer</th><th>Phone</th><th>Group</th><th class="r">Credit sales</th><th>Oldest unpaid</th><th>Last payment</th><th class="r">Balance</th><th class="r">Action</th></tr>${rows.map(r => `<tr><td><b>${esc(r.name)}</b></td><td>${esc(r.phone || '')}</td><td>${esc(r.group_name || '—')}</td><td class="r">${r.credit_sales}</td><td>${esc(fdt(r.oldest))}</td><td>${r.last_payment ? esc(fdt(r.last_payment)) : '—'}</td><td class="r"><span class="badge bad">${money(r.balance)}</span></td><td class="r"><button class="btn sm" data-p="${r.id}">Record payment</button> <button class="btn sec sm" data-h="${r.id}">History</button></td></tr>`).join('') || '<tr><td colspan="8" class="empty">Nobody owes you anything</td></tr>'}</table></div>`;
      body.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { const r = rows.find(x => x.id === +b.dataset.p); payDebt({ id: r.id, name: r.name, balance: r.balance }, reload); });
      body.querySelectorAll('[data-h]').forEach(b => b.onclick = () => { st.sel = +b.dataset.h; st.tab = 'history'; viewCustomersX(); });
      $('#xdexp').onclick = () => dl(`debts-${today()}.csv`, [{ h: 'Customer', k: 'name' }, { h: 'Phone', k: 'phone' }, { h: 'Group', k: 'group_name' }, { h: 'Credit sales', k: 'credit_sales' }, { h: 'Oldest unpaid', csv: r => dstr(r.oldest) }, { h: 'Balance', k: 'balance' }], rows);
    } else {
      let list = all; const t = (st.q || '').toLowerCase();
      if (t) list = list.filter(c => [c.name, c.phone, c.email, c.address].some(x => String(x || '').toLowerCase().includes(t)));
      if (st.group) list = list.filter(c => String(c.group_id || '') === st.group);
      body.innerHTML = `<div class="tools" style="margin-bottom:12px"><input id="xq" placeholder="Search name, phone, email, address…" value="${esc(st.q || '')}" style="width:300px"><select id="xg"><option value="">All groups</option>${groups.map(g => `<option value="${g.id}" ${String(g.id) === st.group ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select><button class="btn sec" id="xcexp">Export</button></div>
        <p style="color:var(--muted);margin:0 0 8px">${list.length} customer(s)</p><div style="overflow:auto"><table><tr><th>ID</th><th>Name</th><th>Phone</th><th>Email</th><th>Group</th><th class="r">Orders</th><th class="r">Spent</th><th class="r">Owes</th><th class="r">Actions</th></tr>
        ${list.map(c => `<tr><td>#${c.id}</td><td>${esc(c.name)}</td><td>${esc(c.phone || '')}</td><td>${esc(c.email || '')}</td><td>${esc(c.group_name || '—')}</td><td class="r">${c.orders}</td><td class="r">${money(c.total_spent)}</td><td class="r">${c.balance > 0 ? `<span class="badge bad">${money(c.balance)}</span>` : '—'}</td>
        <td class="r" style="white-space:nowrap"><button class="btn sec sm" data-e="${c.id}">Edit</button>${mgr ? ` <button class="btn sec sm" data-h="${c.id}">History</button>` : ''}${c.balance > 0 ? ` <button class="btn sm" data-p="${c.id}">Pay</button>` : ''}${mgr ? ` <button class="btn bad sm" data-d="${c.id}">Delete</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="9" class="empty">No customers found</td></tr>'}</table></div>`;
      $('#xq').oninput = e => { st.q = e.target.value; clearTimeout(S.cxT); S.cxT = setTimeout(() => { const p = e.target.selectionStart; draw().then(() => { const i = $('#xq'); if (i) { i.focus(); i.setSelectionRange(p, p); } }); }, 250); };
      $('#xg').onchange = e => { st.group = e.target.value; reload(); };
      $('#xcexp').onclick = () => dl(`customers-${today()}.csv`, [{ h: 'Name', k: 'name' }, { h: 'Phone', k: 'phone' }, { h: 'Email', k: 'email' }, { h: 'Address', k: 'address' }, { h: 'Group', k: 'group_name' }, { h: 'Orders', k: 'orders' }, { h: 'Total spent', k: 'total_spent' }, { h: 'Balance owed', k: 'balance' }], list);
      body.querySelectorAll('[data-e]').forEach(b => b.onclick = () => { const c = all.find(x => x.id === +b.dataset.e); formModal('Edit customer', custFields(groups), c, async o => { await api('customers', { method: 'PUT', params: { id: c.id }, body: o }); toast('Saved'); reload(); }); });
      body.querySelectorAll('[data-h]').forEach(b => b.onclick = () => { st.sel = +b.dataset.h; st.tab = 'history'; viewCustomersX(); });
      body.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { const c = all.find(x => x.id === +b.dataset.p); payDebt(c, reload); });
      body.querySelectorAll('[data-d]').forEach(b => b.onclick = guard(async () => { if (confirm('Delete this customer? Their past sales are kept.')) { await api('customers', { method: 'DELETE', params: { id: b.dataset.d } }); toast('Deleted'); reload(); } }));
    }
    body.querySelectorAll('tr[data-sale]').forEach(tr => tr.onclick = guard(async () => showReceipt(await api('sales', { params: { id: tr.dataset.sale } }))));
  }
  q$('.xtabs') && (q$('.xtabs').onclick = e => { const b = e.target.closest('[data-t]'); if (!b) return; st.tab = b.dataset.t; document.querySelectorAll('.xtab').forEach(x => x.classList.toggle('on', x === b)); reload(); });
  $('#xadd').onclick = guard(async () => { const groups = await api('customer_groups'); formModal('New customer', custFields(groups), {}, async o => { await api('customers', { method: 'POST', body: o }); toast('Customer added'); reload(); }); });
  reload();
}

// ---------------------------------------------------------------- Dashboard: five charts under the original dashboard
const _dash = VIEWS.dashboard;
VIEWS.dashboard = async () => {
  await _dash();
  const d = await api('dash_charts'); if (S.view !== 'dashboard') return;
  let cum = 0, cumE = 0;
  const cs = d.sales.map(v => (cum += v)), ce = d.expenses.map(v => (cumE += v));
  const wrap = document.createElement('div');
  wrap.innerHTML = `<h3 style="margin:18px 0 8px">Charts <small style="color:var(--muted);font-weight:400">last 30 days</small></h3><div class="grid g2">
    ${chartCard('Daily sales', 'Line chart: sales value per day', lineChart(d.labels, [{ name: 'Sales', values: d.sales, color: COLORS[0] }]))}
    ${chartCard('Sales vs expenses, running total', 'Area chart: cumulative', lineChart(d.labels, [{ name: 'Sales', values: cs, color: COLORS[0] }, { name: 'Expenses', values: ce, color: COLORS[3] }], { area: true }))}
    ${chartCard('Revenue by category', 'Pie chart', pieChart(d.by_category))}
    ${chartCard('Top products', 'Bar chart: revenue', barChart(d.top_rev, { color: COLORS[1] }))}
    ${chartCard('When do sales happen?', 'Scatter plot: every sale by time of day and size', scatterChart(d.scatter))}</div>`;
  $('#main').appendChild(wrap);
};

// ---------------------------------------------------------------- Products: overview, export, import, clear all
const _products = VIEWS.products;
VIEWS.products = async () => {
  await _products();
  const head = q$('#main .head'); if (!head) return;
  const bar = document.createElement('div'); bar.className = 'tools';
  bar.innerHTML = `<button class="btn sec" id="pexp">Export CSV</button><button class="btn sec" id="pimp">Import CSV</button>${isAdmin() ? '<button class="btn bad" id="pclr">Clear all products</button>' : ''}`;
  head.appendChild(bar);
  const ov = document.createElement('div'); ov.id = 'pov'; $('#main').insertBefore(ov, $('#seed'));
  const rowsP = guard(async () => api('products', { params: { all: 1 } }));
  const drawOv = async () => {
    const r = await rowsP(); if (!r || !$('#pov')) return;
    const act = r.filter(p => p.active), val = act.reduce((a, p) => a + p.stock * num(p.cost), 0), ret = act.reduce((a, p) => a + p.stock * num(p.price), 0);
    const marg = act.filter(p => num(p.price) > 0).map(p => (p.price - p.cost) / p.price * 100), avg = marg.length ? marg.reduce((a, b) => a + b, 0) / marg.length : 0;
    const byCat = {}; act.forEach(p => { const k = p.category || 'Uncategorised'; byCat[k] = (byCat[k] || 0) + 1; });
    $('#pov').innerHTML = `<div class="card" style="margin-bottom:12px"><b>Product overview</b><div class="grid g4 dtiles" style="margin-top:10px">${statCard('Products', r.length, `${act.length} active · ${r.length - act.length} inactive`)}${statCard('In stock', act.filter(p => p.stock > p.reorder_level).length, `${act.filter(p => p.stock > 0 && p.stock <= p.reorder_level).length} low · ${act.filter(p => p.stock <= 0).length} out`)}${statCard('Stock value (cost)', money(val), `retail ${money(ret)}`)}${statCard('Average margin', avg.toFixed(1) + '%', `potential profit ${money(ret - val)}`)}</div>
      <div class="grid g2" style="margin-top:10px">${chartCard('Products per category', 'Active products', pieChart(Object.entries(byCat).map(([label, value]) => ({ label, value }))))}${chartCard('Most valuable stock', 'Stock value at cost price', barChart(act.map(p => ({ label: p.name, value: p.stock * num(p.cost) })).sort((a, b) => b.value - a.value).slice(0, 8), { color: COLORS[2] }))}</div></div>`;
  };
  drawOv();
  $('#pexp').onclick = guard(async () => { const r = await api('products', { params: { all: 1 } });
    dl(`products-${today()}.csv`, [{ h: 'sku', k: 'sku' }, { h: 'barcode', k: 'barcode' }, { h: 'name', k: 'name' }, { h: 'category', k: 'category' }, { h: 'supplier', k: 'supplier' }, { h: 'unit', k: 'unit' }, { h: 'price', k: 'price' }, { h: 'cost', k: 'cost' }, { h: 'stock', k: 'stock' }, { h: 'reorder_level', k: 'reorder_level' }, { h: 'active', csv: p => p.active ? 'yes' : 'no' }], r); });
  $('#pimp').onclick = () => importDialog({
    title: 'Import products from CSV', help: 'Products are matched by <b>sku</b>: a new SKU is added, an existing SKU is <b>updated</b> (only the columns present in your file change). Needed: <b>sku</b>, <b>name</b>. Optional: category, supplier, unit, price, cost, stock, reorder_level, barcode, active. Missing categories and suppliers are created. The "Export CSV" file can be edited and imported back.',
    spec: { sku: ['sku', 'code', 'item_code', 'product_code'], name: ['name', 'product', 'product_name', 'item', 'item_name'], barcode: ['barcode'], category: ['category'], supplier: ['supplier'], unit: ['unit', 'uom'], price: ['price', 'selling_price', 'sell_price'], cost: ['cost', 'cost_price', 'buying_price'], stock: ['stock', 'quantity', 'qty', 'current_stock'], reorder_level: ['reorder_level', 'reorder', 'min_stock'], active: ['active'] },
    template: { name: 'products-import-template.csv', text: 'sku,name,category,supplier,unit,price,cost,stock,reorder_level,barcode,active\r\nMLK001,Fresh Milk 500ml,Milk & Mala,,pc,65,48,40,10,,yes\r\n' },
    send: rows => api('products_import', { method: 'POST', body: { rows } }), done: () => go('products'),
  });
  if (isAdmin()) $('#pclr').onclick = guard(async () => {
    if (!typeClear('Delete ALL products? Past sales keep their lines, but the products and their stock levels are removed.')) return;
    const r = await api('products_clear', { method: 'POST', body: { confirm: 'CLEAR' } }); toast(`${r.removed} product(s) removed`); go('products');
  });
};

// ---------------------------------------------------------------- Categories: export, import, clear all
const _cats = VIEWS.categories;
VIEWS.categories = async () => {
  await _cats();
  const head = q$('#main .head'); if (!head) return;
  const bar = document.createElement('div'); bar.className = 'tools';
  bar.innerHTML = `<button class="btn sec" id="cexp">Export CSV</button><button class="btn sec" id="cimp">Import CSV</button>${isAdmin() ? '<button class="btn bad" id="cclr">Clear all</button>' : ''}`;
  head.appendChild(bar);
  $('#cexp').onclick = guard(async () => { const r = await api('categories'); dl(`categories-${today()}.csv`, [{ h: 'name', k: 'name' }, { h: 'products', k: 'products' }], r); });
  $('#cimp').onclick = () => importDialog({
    title: 'Import categories from CSV', help: 'One category per row in a column called <b>name</b>. Names that already exist are skipped.',
    spec: { name: ['name', 'category', 'category_name'] }, template: { name: 'categories-import-template.csv', text: 'name\r\nMilk & Mala\r\nEggs\r\nChicken\r\n' },
    send: rows => api('categories_import', { method: 'POST', body: { rows } }), done: () => go('categories'),
  });
  if (isAdmin()) $('#cclr').onclick = guard(async () => {
    if (!typeClear('Delete ALL categories? Products stay but become uncategorised.')) return;
    const r = await api('categories_clear', { method: 'POST', body: { confirm: 'CLEAR' } }); toast(`${r.removed} categor(ies) removed`); go('categories');
  });
};

// ---------------------------------------------------------------- Stock page
async function viewStockX() {
  const st = S.stx || (S.stx = { tab: 'current', q: '', f: '' });
  $('#main').innerHTML = `<div class="head"><h2>Stock</h2><div class="tools"><button class="btn sec" id="sexp">Export CSV</button><button class="btn sec" id="simp">Import CSV</button>${isAdmin() ? '<button class="btn bad" id="sclr">Clear all stock</button>' : ''}</div></div>
    ${tabsBar([['overview', 'Overview'], ['current', 'Current stock'], ['log', 'Received log'], ['adj', 'Adjustments']], st.tab)}<div id="xbody"></div>`;
  const stOf = p => p.stock <= 0 ? 'Out of stock' : p.stock <= p.reorder_level ? 'Low stock' : 'In stock';
  let prods = [];
  const stockBadge = p => badge(stOf(p), stOf(p) === 'In stock' ? 'ok' : stOf(p) === 'Low stock' ? 'warn' : 'bad');
  const reload = guard(async () => { prods = await api('products'); await draw(); });
  async function draw() {
    const body = $('#xbody');
    if (st.tab === 'overview') {
      const units = prods.reduce((a, p) => a + p.stock, 0), val = prods.reduce((a, p) => a + p.stock * num(p.cost), 0), ret = prods.reduce((a, p) => a + p.stock * num(p.price), 0);
      const lvl = [['In stock', prods.filter(p => stOf(p) === 'In stock').length], ['Low stock', prods.filter(p => stOf(p) === 'Low stock').length], ['Out of stock', prods.filter(p => stOf(p) === 'Out of stock').length]];
      const byCat = {}; prods.forEach(p => { const k = p.category || 'Uncategorised'; byCat[k] = (byCat[k] || 0) + p.stock * num(p.cost); });
      const low = prods.filter(p => stOf(p) !== 'In stock').sort((a, b) => a.stock - b.stock).slice(0, 12);
      body.innerHTML = `<div class="grid g4 dtiles">${statCard('Products', prods.length, `${qfmt(units)} units on hand`)}${statCard('Stock value (cost)', money(val), `retail ${money(ret)}`)}${statCard('Low stock', lvl[1][1], 'at or below reorder level')}${statCard('Out of stock', lvl[2][1], 'need restocking')}</div>
        <div class="grid g2" style="margin-top:12px">${chartCard('Stock levels', 'Number of products', pieChart(lvl.map(([label, value]) => ({ label, value }))))}${chartCard('Stock value by category', 'At cost price', barChart(Object.entries(byCat).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 8), { color: COLORS[2] }))}
        <div class="card"><b>Needs attention</b><table style="box-shadow:none;margin-top:8px"><tr><th>Product</th><th class="r">Stock</th><th class="r">Reorder at</th></tr>${low.map(p => `<tr><td>${esc(p.name)}</td><td class="r">${qfmt(p.stock)} ${esc(p.unit)}</td><td class="r">${qfmt(p.reorder_level)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">Everything is well stocked</td></tr>'}</table></div></div>`;
    } else if (st.tab === 'current') {
      const t = st.q.toLowerCase(), list = prods.filter(p => (!t || [p.name, p.category, p.supplier, p.sku].some(x => String(x || '').toLowerCase().includes(t))) && (!st.f || stOf(p) === st.f));
      body.innerHTML = `<div class="tools" style="margin-bottom:10px"><input id="xq" placeholder="Search product, SKU, category or supplier…" value="${esc(st.q)}" style="width:300px"><select id="xf"><option value="">All stock levels</option>${['In stock', 'Low stock', 'Out of stock'].map(x => `<option ${x === st.f ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
        <div style="overflow:auto"><table><tr><th>SKU</th><th>Product</th><th>Category</th><th>Supplier</th><th class="r">Stock</th><th class="r">Reorder</th><th class="r">Value (cost)</th><th>Status</th><th class="r">Actions</th></tr>
        ${list.map(p => `<tr><td>${esc(p.sku)}</td><td>${esc(p.name)}</td><td>${esc(p.category || '—')}</td><td>${esc(p.supplier || '—')}</td><td class="r"><b>${qfmt(p.stock)}</b> ${esc(p.unit)}</td><td class="r">${qfmt(p.reorder_level)}</td><td class="r">${money(p.stock * num(p.cost))}</td><td>${stockBadge(p)}</td>
        <td class="r" style="white-space:nowrap"><button class="btn sm" data-a="${p.id}">Add</button> <button class="btn sec sm" data-u="${p.id}">Update</button> <button class="btn bad sm" data-z="${p.id}">Delete</button></td></tr>`).join('') || '<tr><td colspan="9" class="empty">No products match</td></tr>'}</table></div>`;
      $('#xq').oninput = e => { st.q = e.target.value; const p = e.target.selectionStart; draw().then(() => { const i = $('#xq'); i.focus(); i.setSelectionRange(p, p); }); };
      $('#xf').onchange = e => { st.f = e.target.value; draw(); };
      body.querySelectorAll('[data-a]').forEach(b => b.onclick = () => { const p = prods.find(x => x.id === +b.dataset.a);
        formModal(`Add stock: ${p.name}`, [{ name: 'qty', label: `Quantity received (${p.unit})`, type: 'number', step: isDec(p.unit) ? 'any' : '1', required: true }, { name: 'cost', label: `Buying price per ${p.unit} (optional)`, type: 'number', step: '0.01', default: p.cost }, { name: 'note', label: 'Note (optional)' }], {},
          async o => { await api('stock_add', { method: 'POST', body: { product_id: p.id, ...o } }); toast('Stock added'); reload(); }); });
      body.querySelectorAll('[data-u]').forEach(b => b.onclick = () => { const p = prods.find(x => x.id === +b.dataset.u);
        formModal(`Update stock: ${p.name}`, [{ name: 'stock', label: `Correct quantity on hand (${p.unit}), now ${qfmt(p.stock)}`, type: 'number', step: isDec(p.unit) ? 'any' : '1', required: true, default: p.stock }, { name: 'note', label: 'Reason (stock count, damage…)' }], {},
          async o => { await api('stock_set', { method: 'POST', body: { product_id: p.id, ...o } }); toast('Stock updated'); reload(); }); });
      body.querySelectorAll('[data-z]').forEach(b => b.onclick = guard(async () => { const p = prods.find(x => x.id === +b.dataset.z);
        if (!confirm(`Delete the stock of "${p.name}"? Its quantity (${qfmt(p.stock)} ${p.unit}) is set to 0. The product itself stays.`)) return;
        await api('stock_set', { method: 'POST', body: { product_id: p.id, stock: 0, note: 'Stock deleted' } }); toast('Stock deleted'); reload(); }));
    } else if (st.tab === 'log') {
      const log = await api('stock_log', { params: { all: 1 } });
      body.innerHTML = `<div style="overflow:auto"><table><tr><th>Date</th><th>Product</th><th class="r">Received</th><th class="r">Buying price</th><th>Supplier</th><th>Note</th><th>By</th><th class="r">Action</th></tr>${log.map(r => `<tr><td>${esc(fdt(r.created_at))}</td><td>${esc(r.product_name)}</td><td class="r">${qfmt(r.qty)} ${esc(r.unit || '')}</td><td class="r">${money(r.cost)}</td><td>${esc(r.supplier_name || '—')}</td><td>${esc(r.note || '')}</td><td>${esc(r.added_by || '')}</td><td class="r"><button class="btn bad sm" data-l="${r.id}">Delete</button></td></tr>`).join('') || '<tr><td colspan="8" class="empty">Nothing received yet</td></tr>'}</table></div>`;
      body.querySelectorAll('[data-l]').forEach(b => b.onclick = guard(async () => {
        if (!confirm('Delete this received-stock entry?')) return;
        const rev = confirm('Also take this quantity off the product\'s current stock?\n\nOK = yes, reduce stock   Cancel = keep the stock level as it is');
        await api('stock_log', { method: 'DELETE', params: { id: b.dataset.l, reverse: rev ? 1 : 0 } }); toast('Entry deleted'); reload(); }));
    } else {
      const adj = await api('stock_adjustments');
      body.innerHTML = `<div style="overflow:auto"><table><tr><th>Date</th><th>Product</th><th class="r">Before</th><th class="r">After</th><th class="r">Change</th><th>Reason</th><th>By</th></tr>${adj.map(a => `<tr><td>${esc(fdt(a.created_at))}</td><td>${esc(a.product_name)}</td><td class="r">${qfmt(a.old_qty)}</td><td class="r">${qfmt(a.new_qty)}</td><td class="r">${badge((a.new_qty - a.old_qty > 0 ? '+' : '') + qfmt(a.new_qty - a.old_qty), a.new_qty >= a.old_qty ? 'ok' : 'bad')}</td><td>${esc(a.note || '')}</td><td>${esc(a.by_user || '')}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No adjustments yet. Use Update on a product to correct its stock.</td></tr>'}</table></div>`;
    }
  }
  q$('.xtabs').onclick = e => { const b = e.target.closest('[data-t]'); if (!b) return; st.tab = b.dataset.t; document.querySelectorAll('.xtab').forEach(x => x.classList.toggle('on', x === b)); guard(draw)(); };
  $('#sexp').onclick = () => dl(`stock-${today()}.csv`, [{ h: 'sku', k: 'sku' }, { h: 'name', k: 'name' }, { h: 'category', csv: p => p.category || '' }, { h: 'supplier', csv: p => p.supplier || '' }, { h: 'unit', k: 'unit' }, { h: 'stock', k: 'stock' }, { h: 'reorder_level', k: 'reorder_level' }, { h: 'cost', k: 'cost' }, { h: 'stock_value', csv: p => +(p.stock * num(p.cost)).toFixed(2) }, { h: 'status', csv: stOf }], prods);
  $('#simp').onclick = () => importDialog({
    title: 'Import stock from CSV', help: 'Needed columns: <b>sku</b> and <b>stock</b>. Optional: <b>cost</b> (buying price). The "Export CSV" file can be edited and imported back.',
    extra: '<div class="field"><label>What should the numbers do?</label><select id="xmode"><option value="set">Set stock to exactly these quantities (stock count)</option><option value="add">Add these quantities to current stock (delivery)</option></select></div>',
    spec: { sku: ['sku', 'code', 'item_code'], stock: ['stock', 'quantity', 'qty', 'current_stock'], cost: ['cost', 'cost_price', 'buying_price'] },
    template: { name: 'stock-import-template.csv', text: 'sku,stock,cost\r\nMLK001,40,48\r\nEGG001,12,\r\n' },
    send: (rows, el) => api('stock_import', { method: 'POST', body: { rows, mode: $('#xmode', el).value } }), done: reload,
  });
  if (isAdmin()) $('#sclr').onclick = guard(async () => {
    const levels = confirm('Set the stock of EVERY product to 0?\n\nOK = yes   Cancel = no'), log = confirm('Also delete the whole received-stock log?\n\nOK = yes   Cancel = no');
    if (!levels && !log) return;
    if (!typeClear(`This will ${levels ? 'set all stock to 0' : ''}${levels && log ? ' and ' : ''}${log ? 'delete the received-stock log' : ''}.`)) return;
    await api('stock_clear', { method: 'POST', body: { confirm: 'CLEAR', levels, log } }); toast('Stock cleared'); reload();
  });
  reload();
}

VIEWS.sales = viewSalesX; VIEWS.customers = viewCustomersX; VIEWS.stock = viewStockX;
})();
