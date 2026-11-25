// Live updates. Any change publishes a tiny message through PostgreSQL NOTIFY; every web server instance LISTENs and
// pushes it to the browsers connected with Server-Sent Events. (Postgres in the middle means this keeps working if
// Railway runs more than one instance.) Messages carry no business data: just "something changed, refetch".
import pg from 'pg';
import { pgConfig } from './db.mjs';

const CHANNEL = 'pos_events';
const subs = new Set();
let listener = null, retry = null, stopped = false;

/** Tell every open screen that something changed. Safe to call with any db handle. Never throws. */
export async function publish(db, type, data = {}) {
  try { await db.q('SELECT pg_notify(?, ?)', [CHANNEL, JSON.stringify({ type, ...data })]); } catch (e) { console.error('[pos] publish failed:', e.message); }
}

function broadcast(payload) {
  let msg; try { msg = JSON.parse(payload); } catch { return; }
  const frame = `event: ${String(msg.type).replace(/[^a-z_]/gi, '')}\ndata: ${payload}\n\n`;
  for (const s of subs) { try { s.res.write(frame); } catch { subs.delete(s); } }
}

export async function startEvents() {
  if (stopped) return;
  clearTimeout(retry);
  const c = new pg.Client(pgConfig());
  const lost = e => {
    if (listener !== c) return;
    listener = null; console.error('[pos] live-update connection lost:', e && e.message);
    c.removeAllListeners(); c.end().catch(() => {});
    if (!stopped) retry = setTimeout(startEvents, 3000);
  };
  c.on('error', lost); c.on('end', () => lost());
  c.on('notification', m => { if (m.channel === CHANNEL) broadcast(m.payload); });
  try { listener = c; await c.connect(); await c.query(`LISTEN ${CHANNEL}`); console.log('[pos] live updates on'); }
  catch (e) { lost(e); }
}
export async function stopEvents() { stopped = true; clearTimeout(retry); for (const s of subs) { try { s.res.end(); } catch {} } subs.clear(); if (listener) { const c = listener; listener = null; await c.end().catch(() => {}); } }

/** Attach a browser to the stream. */
export function subscribe(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\nevent: hello\ndata: {}\n\n');
  const s = { res };
  subs.add(s);
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 20000);
  const done = () => { clearInterval(ping); subs.delete(s); };
  req.on('close', done); res.on('error', done);
}
export const subscriberCount = () => subs.size;
