// Cross-platform test runner (Node's --test does not expand globs on Windows / Node 20).
//   node test/run.js unit          → pure engine tests, no database needed
//   node test/run.js integration   → API + database tests (needs RUN_DB_TESTS=1 and a *_test database)
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), process.argv[2] || 'unit');
const files = readdirSync(dir).filter((f) => f.endsWith('.test.js')).map((f) => path.join(dir, f));
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(r.status ?? 1);
