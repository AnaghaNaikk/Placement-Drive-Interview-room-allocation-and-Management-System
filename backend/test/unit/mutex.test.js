import test from 'node:test';
import assert from 'node:assert/strict';
import {withRoomMutex, activeRoomLocks} from '../../src/engines/e3Os.js';

test('same-room operations are serialized',async()=>{let active=0,maxActive=0;const work=()=>withRoomMutex(7,async()=>{active++;maxActive=Math.max(maxActive,active);await new Promise(r=>setTimeout(r,15));active--;});await Promise.all([work(),work(),work()]);assert.equal(maxActive,1)});
test('multiple room locks use the same deterministic lock set',async()=>{const result=await withRoomMutex([9,2,9],async()=>42);assert.equal(result,42)});

test('opposite lock orders [A,B] and [B,A] cannot deadlock', async () => {
  const order = [];
  const t = (keys, tag) => withRoomMutex(keys, async () => { order.push(`${tag}-in`); await new Promise((r) => setTimeout(r, 10)); order.push(`${tag}-out`); });
  await Promise.race([
    Promise.all([t(['A', 'B'], 'x'), t(['B', 'A'], 'y'), t(['A'], 'z')]),
    new Promise((_, rej) => setTimeout(() => rej(new Error('deadlock')), 2000)),
  ]);
  // critical sections never interleave
  for (let i = 0; i < order.length; i += 2) assert.equal(order[i].slice(0, 1), order[i + 1].slice(0, 1));
});
test('different rooms run in parallel', async () => {
  let active = 0, peak = 0;
  const run = (k) => withRoomMutex(k, async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 20)); active--; });
  await Promise.all([run('R1'), run('R2'), run('R3')]);
  assert.equal(peak, 3);
});
test('lock is released when the critical section throws', async () => {
  await assert.rejects(withRoomMutex('E', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await withRoomMutex('E', async () => 'ok'), 'ok');
  assert.equal(activeRoomLocks(), 0);
});
test('FIFO fairness: waiters run in arrival order', async () => {
  const seen = [];
  await Promise.all([1, 2, 3, 4].map((n) => withRoomMutex('F', async () => { seen.push(n); await new Promise((r) => setTimeout(r, 3)); })));
  assert.deepEqual(seen, [1, 2, 3, 4]);
});
