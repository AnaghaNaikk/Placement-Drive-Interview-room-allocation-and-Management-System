import { createApp } from './app.js';
import { pool } from './config/db.js';

const port = Number(process.env.PORT || 5000);
const app = createApp();
// Behind a reverse proxy / load balancer (Render, Nginx, TiDB-hosted apps…) req.ip must come from
// X-Forwarded-For, otherwise the login rate limiter sees every user as the proxy's single address.
// Set TRUST_PROXY=0 when the API is exposed directly to the internet.
app.set('trust proxy', process.env.TRUST_PROXY === '0' ? false : Number(process.env.TRUST_PROXY || 1));

const server = app.listen(port, () => console.log(`Smart Placement Scheduler API listening on http://localhost:${port}`));
const stop = () => server.close(async () => { await pool.end(); process.exit(0); });
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
