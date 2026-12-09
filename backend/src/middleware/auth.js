import jwt from 'jsonwebtoken';
import { query } from '../config/db.js';

/**
 * Verifies the JWT, then re-reads the account from the database so that a role
 * change or removed account takes effect immediately (not after token expiry).
 */
export async function auth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) return res.status(401).json({ message: 'Authentication required' });
    const claims = jwt.verify(header.slice(7), process.env.JWT_SECRET);
    const [user] = await query('SELECT user_id,name,email,role FROM Users WHERE user_id=?', [claims.user_id]);
    if (!user) return res.status(401).json({ message: 'Account no longer exists' });
    req.user = user;
    next();
  } catch (e) {
    if (e?.name === 'JsonWebTokenError' || e?.name === 'TokenExpiredError' || e?.name === 'NotBeforeError') {
      return res.status(401).json({ message: 'Invalid or expired token' });
    }
    next(e);
  }
}

/** Role gate: allow('placement_officer') etc. */
export const allow = (...roles) => (req, res, next) =>
  roles.includes(req.user?.role) ? next() : res.status(403).json({ message: 'You do not have permission for this action' });
