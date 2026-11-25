// RoseFarm POS web server for Railway: serves the static front end (public/) and the API (/api).
// No framework: just node:http. Listens on $PORT (Railway sets it).
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createGzip } from 'node:zlib';
import { dirname, join, normalize, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import handler, { install, authenticate } from './api.mjs';
import { startEvents, stopEvents, subscribe } from './lib/events.mjs';
import { closePool } from './lib/db.mjs';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PORT = parseInt(process.env.PORT || '3000', 10);
const MAX_BODY = 1048576 + 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.txt']);

// Same headers netlify.toml used to add. Railway terminates HTTPS at its edge, so HSTS is safe here.
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Strict-Transport-Security': 'max-age=31536000',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};

// Railway's edge proxy appends the real client address as the LAST x-forwarded-for entry; anything before it
// could be forged by the visitor, so never trust the first one (it would let someone dodge login throttling).
function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  return String(xff.length ? xff[xff.length - 1] : (req.socket.remoteAddress || '0.0.0.0')).replace(/^::ffff:/, '').slice(0, 45);
}

async function readBody(req) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > MAX_BODY) throw Object.assign(new Error('too large'), { tooLarge: true }); chunks.push(c); }
  return Buffer.concat(chunks);
}

async function serveApi(req, res) {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() === 'https' ? 'https' : 'http';
  const url = `${proto}://${req.headers.host || 'localhost'}${req.url}`;
  const method = req.method.toUpperCase();
  let body;
  if (!['GET', 'HEAD'].includes(method)) {
    try { body = await readBody(req); }
    catch (e) {
      if (e.tooLarge) { res.writeHead(413, { 'Content-Type': 'application/json', ...SECURITY }); return res.end('{"error":"Request is too large"}'); }
      throw e;
    }
  }
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
  const response = await handler(new Request(url, { method, headers, body }), { ip: clientIp(req) });
  const out = { ...SECURITY };
  response.headers.forEach((v, k) => { if (k !== 'set-cookie') out[k] = v; });
  const cookies = response.headers.getSetCookie();
  if (cookies.length) out['Set-Cookie'] = cookies;
  res.writeHead(response.status, out);
  res.end(method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()));
}

async function serveStatic(req, res) {
  let path;
  try { path = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (path.includes('\0')) { res.writeHead(400); return res.end(); }
  if (path.endsWith('/')) path += 'index.html';
  const file = normalize(join(PUBLIC, path));
  if (file !== PUBLIC && !file.startsWith(PUBLIC + sep)) { res.writeHead(403, SECURITY); return res.end('Forbidden'); }
  let st = await stat(file).catch(() => null);
  let target = file;
  if (st && st.isDirectory()) { target = join(file, 'index.html'); st = await stat(target).catch(() => null); }
  if (!st) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY }); return res.end('Not found'); }
  const ext = extname(target).toLowerCase();
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers = {
    ...SECURITY,
    'Content-Type': MIME[ext] || 'application/octet-stream',
    ETag: etag,
    // Always revalidate (cheap 304s), so a new deploy shows up immediately. Same as the old netlify.toml.
    'Cache-Control': 'public, max-age=0, must-revalidate',
    Vary: 'Accept-Encoding',
  };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
  const gz = COMPRESSIBLE.has(ext) && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
  if (gz) headers['Content-Encoding'] = 'gzip'; else headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  const s = createReadStream(target);
  s.on('error', () => res.destroy());
  gz ? s.pipe(createGzip()).pipe(res) : s.pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const p = (req.url || '/').split('?')[0];
    if (p === '/api' || p === '/api/') return await serveApi(req, res);
    if (p === '/events') {   // live updates (Server-Sent Events), signed-in users only
      if (!(await authenticate(new Request('http://x/events', { headers: { cookie: String(req.headers.cookie || '') } })))) { res.writeHead(401, { 'Content-Type': 'application/json', ...SECURITY }); return res.end('{"error":"Please log in"}'); }
      return subscribe(req, res);
    }
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405, { Allow: 'GET, HEAD', ...SECURITY }); return res.end(); }
    return await serveStatic(req, res);
  } catch (e) {
    console.error('[pos] unhandled', e && e.message);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json', ...SECURITY });
    res.end('{"error":"Something went wrong on the server. Please try again or contact the administrator."}');
  }
});
server.keepAliveTimeout = 65000;   // longer than Railway's proxy idle timeout, avoids sporadic 502s
server.headersTimeout = 66000;

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[pos] listening on :${PORT}`);
  // Create/upgrade the tables and the first admin right at startup, so the first visitor never waits for it.
  // If the database is not reachable yet (Railway starts both together), retry; requests still install lazily.
  (async () => {
    for (let i = 1; i <= 10; i++) {
      try { await install(); console.log('[pos] database ready'); startEvents(); return; }
      catch (e) { console.error(`[pos] database not ready (try ${i}/10): ${e && e.message}`); await new Promise(r => setTimeout(r, Math.min(2000 * i, 10000))); }
    }
  })();
});

const stop = sig => {
  console.log(`[pos] ${sig}, shutting down`);
  stopEvents().catch(() => {});
  server.close(() => closePool().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 8000).unref();
};
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
