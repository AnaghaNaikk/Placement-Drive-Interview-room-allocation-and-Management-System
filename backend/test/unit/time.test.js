import test from 'node:test';
import assert from 'node:assert/strict';
import { toTime, isDate, nowLocal } from '../../src/utils/time.js';

test('toTime normalises supported shapes', () => {
  assert.equal(toTime('9:05'), '09:05:00');
  assert.equal(toTime('09:05:30'), '09:05:30');
  assert.equal(toTime('2026-11-04T10:00'), '10:00:00');
  assert.equal(toTime('2026-11-04 10:00:00'), '10:00:00');
});
test('toTime rejects invalid values', () => {
  for (const bad of ['', null, 'abc', '25:00', '10:61', '10']) assert.equal(toTime(bad), null);
});
test('isDate validates calendar dates', () => {
  assert.equal(isDate('2026-02-28'), true);
  assert.equal(isDate('2026-13-01'), false);
  assert.equal(isDate('28-02-2026'), false);
});
test('nowLocal is an SQL-style datetime string', () => assert.match(nowLocal(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/));
