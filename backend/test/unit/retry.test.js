import test from 'node:test';
import assert from 'node:assert/strict';
import { withRetry, isRetryableDbError } from '../../src/config/db.js';

const err = (errno) => Object.assign(new Error('x'), { errno });
const fast = { sleep: async () => {} };

test('retries transient TiDB/MySQL conflict codes up to 3 attempts', async () => {
  for (const code of [8002, 8005, 9007, 1213, 1205]) {
    assert.equal(isRetryableDbError(err(code)), true);
    let n = 0;
    const out = await withRetry(async () => { if (++n < 3) throw err(code); return 'ok'; }, fast);
    assert.equal(out, 'ok'); assert.equal(n, 3);
  }
});
test('gives up after 3 attempts and flags retriesExhausted', async () => {
  let n = 0;
  await assert.rejects(withRetry(async () => { n++; throw err(1213); }, fast), (e) => e.retriesExhausted === true);
  assert.equal(n, 3);
});
test('non-transient errors are not retried', async () => {
  let n = 0;
  await assert.rejects(withRetry(async () => { n++; throw err(1062); }, fast));
  assert.equal(n, 1);
});
