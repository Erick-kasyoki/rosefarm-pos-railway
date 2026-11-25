// PostgreSQL access (Railway Postgres, or any other PostgreSQL).
import pg from 'pg';

export class ApiError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// Return values the same way the old PHP/PDO code did, so the front end sees identical JSON:
// bigint (COUNT) -> number, DATE / TIMESTAMP -> plain text. NUMERIC stays text, exactly like PDO.
const TYPES = {
  getTypeParser: (oid, format) =>
    oid === 20 ? (v => parseInt(v, 10))
    : (oid === 1082 || oid === 1114) ? (v => v)
    : pg.types.getTypeParser(oid, format),
};

export const TZ = process.env.APP_TIMEZONE || 'Africa/Nairobi';
const SAFE_TZ = /^[A-Za-z0-9_/+-]+$/.test(TZ) ? TZ : 'UTC';

export const connectionString = () => process.env.DATABASE_URL || '';

let pool = null;
/**
 * TLS rules:
 *  - Railway private network (*.railway.internal) and localhost: no TLS (traffic never leaves Railway).
 *  - sslmode=disable in the URL: no TLS.
 *  - anything else (e.g. Railway's public proxy, Neon, Supabase): TLS. Railway's public proxy uses a self-signed
 *    certificate, so the certificate chain is not verified unless you set PGSSL_VERIFY=1.
 */
export function pgConfig(extra = {}) {
  const raw = connectionString();
  if (!raw) throw new ApiError('The database is not connected. In Railway open this service > Variables and add DATABASE_URL = ${{Postgres.DATABASE_URL}} (a reference to your Postgres service), then redeploy.', 503);
  const u = new URL(raw);
  const plain = ['localhost', '127.0.0.1', '::1', ''].includes(u.hostname) || u.hostname.endsWith('.railway.internal');
  const mode = u.searchParams.get('sslmode');
  u.searchParams.delete('sslmode'); u.searchParams.delete('channel_binding');
  return {
    connectionString: u.toString(),
    ssl: plain || mode === 'disable' ? false : { rejectUnauthorized: process.env.PGSSL_VERIFY === '1' },
    connectionTimeoutMillis: 8000,
    ...extra,
  };
}

function getPool() {
  if (pool) return pool;
  pool = new pg.Pool(pgConfig({ max: Math.max(2, parseInt(process.env.DB_POOL_MAX || '10', 10) || 10), idleTimeoutMillis: 30000 }));
  pool.on('error', e => console.error('[pos] idle db client error', e.message));
  return pool;
}

export const closePool = async () => { if (pool) { const p = pool; pool = null; await p.end().catch(() => {}); } };

// "?" placeholders -> $1, $2 ... (keeps every query from the PHP version unchanged).
function toPg(sql) { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); }

/** One database connection for the whole request: q() runs a query, tx() wraps work in a transaction. */
export async function withDb(fn) {
  const client = await getPool().connect();
  try {
    await client.query(`SET TIME ZONE '${SAFE_TZ}'`);
    let inTx = false;
    const db = {
      client,
      q: async (sql, params = []) => (await client.query({ text: toPg(sql), values: params, types: TYPES })),
      all: async (sql, params = []) => (await client.query({ text: toPg(sql), values: params, types: TYPES })).rows,
      one: async (sql, params = []) => (await client.query({ text: toPg(sql), values: params, types: TYPES })).rows[0] || null,
      val: async (sql, params = []) => { const r = (await client.query({ text: toPg(sql), values: params, types: TYPES })).rows[0]; return r ? Object.values(r)[0] : null; },
      raw: sql => client.query(sql),   // multi-statement scripts (no parameters)
      async tx(work) {
        await client.query('BEGIN'); inTx = true;
        try { const r = await work(db); await client.query('COMMIT'); inTx = false; return r; }
        catch (e) { try { await client.query('ROLLBACK'); } catch {} inTx = false; throw e; }
      },
    };
    return await fn(db);
  } finally {
    client.release();
  }
}
