import test from 'node:test';
import assert from 'node:assert/strict';
import {overlaps} from '../../src/utils/interval.js';

test('overlapping intervals are detected',()=>assert.equal(overlaps('2026-11-04T10:00:00','2026-11-04T12:00:00','2026-11-04T11:00:00','2026-11-04T13:00:00'),true));
test('adjacent intervals do not overlap',()=>assert.equal(overlaps('2026-11-04T10:00:00','2026-11-04T11:00:00','2026-11-04T11:00:00','2026-11-04T12:00:00'),false));
test('contained interval overlaps',()=>assert.equal(overlaps('2026-11-04T09:00:00','2026-11-04T17:00:00','2026-11-04T11:00:00','2026-11-04T12:00:00'),true));
test('non-overlapping intervals do not overlap',()=>assert.equal(overlaps('2026-11-04T09:00:00','2026-11-04T10:00:00','2026-11-04T11:00:00','2026-11-04T12:00:00'),false));

test('identical intervals overlap', () => assert.equal(overlaps('2026-11-04 10:00:00', '2026-11-04 11:00:00', '2026-11-04 10:00:00', '2026-11-04 11:00:00'), true));
test('overlap is symmetric', () => {
  const a = ['2026-11-04 10:00:00', '2026-11-04 12:00:00'], b = ['2026-11-04 11:59:00', '2026-11-04 13:00:00'];
  assert.equal(overlaps(...a, ...b), overlaps(...b, ...a));
});
test('different days never overlap', () => assert.equal(overlaps('2026-11-04 10:00:00', '2026-11-04 11:00:00', '2026-11-05 10:00:00', '2026-11-05 11:00:00'), false));
test('SQL datetime and ISO "T" formats compare identically (no timezone shift)', () =>
  assert.equal(overlaps('2026-11-04T10:00:00', '2026-11-04T11:00:00', '2026-11-04 10:30:00', '2026-11-04 11:30:00'), true));

import { validateBookingWindow, overlapsWithBuffer, turnoverMinutes } from '../../src/utils/interval.js';
test('guardrail: business hours 08:00–20:00', () => {
  assert.equal(validateBookingWindow('2099-01-10 08:00:00', '2099-01-10 20:00:00'), null);
  assert.match(validateBookingWindow('2099-01-10 07:45:00', '2099-01-10 09:00:00'), /08:00/);
  assert.match(validateBookingWindow('2099-01-10 19:00:00', '2099-01-10 20:15:00'), /20:00/);
});
test('guardrail: no booking spans midnight, end must follow start', () => {
  assert.match(validateBookingWindow('2099-01-10 19:00:00', '2099-01-11 01:00:00'), /midnight/);
  assert.ok(validateBookingWindow('2099-01-10 10:00:00', '2099-01-10 10:00:00'));
});
test('turnover buffer defaults to 15 minutes and applies to neighbours only', () => {
  assert.equal(turnoverMinutes(), 15);
  const d = (t) => `2099-01-10 ${t}:00`;
  assert.equal(overlapsWithBuffer(d('11:00'), d('12:00'), d('10:00'), d('11:00'), 15), true);
  assert.equal(overlapsWithBuffer(d('11:15'), d('12:00'), d('10:00'), d('11:00'), 15), false);
});
