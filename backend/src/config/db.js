import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
dotenv.config();

// TiDB (MySQL-compatible). TiDB Cloud listens on port 4000 and requires TLS;
// a local TiDB / MySQL on localhost does not. Override with DB_SSL=true|false.
const host = process.env.DB_HOST || '127.0.0.1';
const isLocal = ['127.0.0.1', 'localhost', '::1'].includes(host);
const useSsl = process.env.DB_SSL ? process.env.DB_SSL === 'true' : !isLocal;

export const pool = mysql.createPool({
  host,
  port: Number(process.env.DB_PORT || 4000),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'placement_scheduler_final',
  ssl: useSsl ? { minVersion: 'TLSv1.2', rejectUnauthorized: true } : undefined,
  waitForConnections: true,
  connectionLimit: 15,
  queueLimit: 0,
  dateStrings: true,
});

export async function query(sql, params = []) {
  const [rows] = await pool.execute(sql, params);
  return rows;
}

// ---------------------------------------------------------------------------
// Transaction retry (TiDB): optimistic/pessimistic write conflicts, deadlocks and
// lock-wait timeouts are transient. 8002 = txn retryable, 8005 = write conflict,
// 9007 = write conflict (pessimistic), 1213 = deadlock, 1205 = lock wait timeout.
// ---------------------------------------------------------------------------
export const RETRYABLE_ERRNOS = new Set([8002, 8005, 9007, 1213, 1205]);
export const isRetryableDbError = (e) => RETRYABLE_ERRNOS.has(Number(e?.errno ?? e?.code));

/**
 * Runs fn up to `attempts` times, retrying only on transient database conflicts, with
 * short exponential backoff + jitter. fn must be safe to re-run from the start (it is
 * handed a brand-new transaction each attempt). Any other error is thrown immediately;
 * if every attempt conflicts the last error is thrown with `.retriesExhausted = true`.
 */
export async function withRetry(fn, { attempts = 3, baseDelayMs = 40, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (e) {
      last = e;
      if (!isRetryableDbError(e)) throw e;
      if (attempt < attempts) await sleep(baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * baseDelayMs));
    }
  }
  last.retriesExhausted = true;
  throw last;
}
