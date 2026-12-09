import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { pool } from './config/db.js';
import api from './engines/e4Web.js';

export function createApp() {
  const secret = process.env.JWT_SECRET || '';
  if (secret.length < 32 || /replace_this|changeme/i.test(secret)) {
    throw new Error('JWT_SECRET must be set to a random value of at least 32 characters (see .env.example).');
  }
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet({ crossOriginResourcePolicy: false }));
  app.use(cors({ origin: (process.env.CLIENT_URL || 'http://localhost:5173').split(',').map((x) => x.trim()) }));
  app.use(express.json({ limit: '200kb' }));
  app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, max: Number(process.env.LOGIN_RATE_LIMIT || 30), standardHeaders: true, legacyHeaders: false }));

  // Public, and deliberately minimal: it must not reveal infrastructure details.
  app.get('/api/health', async (req, res) => {
    try { await pool.query('SELECT 1'); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); }
  });

  app.use('/api', api);
  app.use((req, res) => res.status(404).json({ message: 'API route not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const prod = process.env.NODE_ENV === 'production';
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'A record with the same unique value already exists' });
    if (err.code === 'ER_NO_REFERENCED_ROW_2' || err.code === 'ER_NO_REFERENCED_ROW') return res.status(400).json({ message: 'A referenced record does not exist' });
    if (err.code === 'ER_ROW_IS_REFERENCED_2') return res.status(409).json({ message: 'This record is in use and cannot be removed' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ message: 'Malformed JSON body' });
    if (err.retriesExhausted) return res.status(503).set('Retry-After', '2').json({ message: 'The system is busy right now. Nothing was changed; please try again in a moment.' });
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ message: status >= 500 && prod ? 'Request failed' : err.message || 'Internal server error', ...(err.issues ? { conflicts: err.issues } : {}), ...(err.unresolved_booking_id ? { unresolved_booking_id: err.unresolved_booking_id } : {}) });
  });
  return app;
}
