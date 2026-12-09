import test from 'node:test';
import assert from 'node:assert/strict';
import { planCascade, pickBestFit, checkEligibility, priorityRank } from '../../src/engines/e2Dsa.js';
import { overlaps } from '../../src/utils/interval.js';

// ---- tiny in-memory "database" -------------------------------------------------
const D = '2099-01-10';
const at = (h) => `${D} ${String(h).padStart(2, '0')}:00:00`;
const room = (id, capacity, status = 'active') => ({ room_id: id, capacity, status });
const bk = (id, room_id, from, to, expected = 10, priority = 'medium') =>
  ({ booking_id: id, room_id, start_time: at(from), end_time: at(to), expected_students: expected, priority, status: 'confirmed' });
function world(rooms, bookings) {
  return {
    rooms,
    fetchOverlapping: async (s, e) => bookings.filter((b) => overlaps(b.start_time, b.end_time, s, e)),
    fetchRoomBookings: async (id) => bookings.filter((b) => b.room_id === id),
  };
}
const trig = (room_id, from, to, priority = 'medium') => ({ kind: 'booking', booking_id: null, room_id, start_time: at(from), end_time: at(to), priority });
const NOFLEX = { allowTimeShift: false, allowCapacityAdjust: false }; // room-only cascade (chain tests)
const dest = (plan, id) => plan.moves.find((m) => m.booking.booking_id === id)?.to_room;

test('no blocker → no cascade needed', async () => {
  const w = world([room('R1', 20), room('R2', 20)], [bk('B1', 'R2', 10, 11)]);
  const plan = await planCascade({ trigger: trig('R1', 10, 11), ...w });
  assert.deepEqual([plan.ok, plan.moves.length], [true, 0]);
});

test('adjacent booking is not a blocker (half-open intervals)', async () => {
  const w = world([room('R1', 20), room('R2', 20)], [bk('B1', 'R1', 9, 10)]);
  assert.equal((await planCascade({ trigger: trig('R1', 10, 11), ...w })).moves.length, 0);
});

test('greedy best-fit: blocker moves to the SMALLEST free room that fits', async () => {
  const w = world([room('R1', 30), room('R2', 100), room('R3', 25), room('R4', 12), room('R5', 8)], [bk('B1', 'R1', 10, 11, 10)]);
  const plan = await planCascade({ trigger: trig('R1', 10, 11), ...w });
  assert.equal(plan.ok, true);
  assert.equal(dest(plan, 'B1'), 'R4'); // 12 seats ≥ 10, R5 (8) too small, R3/R2 bigger
});

test('capacity is respected when choosing the replacement room', async () => {
  const w = world([room('R1', 60), room('R2', 20), room('R3', 50)], [bk('B1', 'R1', 10, 11, 45)]);
  assert.equal(dest(await planCascade({ trigger: trig('R1', 10, 11), ...w }), 'B1'), 'R3');
});

test('maintenance rooms are never chosen', async () => {
  const w = world([room('R1', 30), room('R2', 12, 'maintenance'), room('R3', 40)], [bk('B1', 'R1', 10, 11, 10)]);
  assert.equal(dest(await planCascade({ trigger: trig('R1', 10, 11), ...w }), 'B1'), 'R3');
});

test('two blockers at the same time never share a replacement room', async () => {
  // Trigger wants R1; B1 and B2 are both in R1?? (legacy overlap) – they need two different rooms.
  const w = world([room('R1', 30), room('R2', 30), room('R3', 30)], [bk('B1', 'R1', 10, 11), bk('B2', 'R1', 10, 11)]);
  const plan = await planCascade({ trigger: trig('R1', 10, 11), ...w });
  assert.equal(plan.ok, true);
  assert.notEqual(dest(plan, 'B1'), dest(plan, 'B2'));
});

test('BFS depth 2: a displaced booking is itself relocated', async () => {
  // Only R2 fits B1 (R3 is too small); R2 is held by lower-priority B2 which can use R3.
  const w = world([room('R1', 50), room('R2', 40), room('R3', 15)], [bk('B1', 'R1', 10, 11, 30, 'medium'), bk('B2', 'R2', 10, 11, 10, 'low')]);
  const plan = await planCascade({ trigger: trig('R1', 10, 11, 'medium'), ...w, ...NOFLEX });
  assert.equal(plan.ok, true);
  assert.equal(plan.moves.length, 2);
  assert.equal(dest(plan, 'B1'), 'R2');
  assert.equal(dest(plan, 'B2'), 'R3');
  assert.equal(plan.maxDepth, 2);
});

test('BFS depth 3 is allowed', async () => {
  const w = world(
    [room('R1', 50), room('R2', 40), room('R3', 30), room('R4', 20)],
    [bk('B1', 'R1', 10, 11, 35, 'low'), bk('B2', 'R2', 10, 11, 25, 'low'), bk('B3', 'R3', 10, 11, 15, 'low')],
  );
  const plan = await planCascade({ trigger: trig('R1', 10, 11, 'high'), ...w, ...NOFLEX });
  assert.equal(plan.ok, true);
  assert.equal(plan.maxDepth, 3);
  assert.deepEqual([dest(plan, 'B1'), dest(plan, 'B2'), dest(plan, 'B3')], ['R2', 'R3', 'R4']);
});

test('BFS depth 4 is refused: maximum cascade depth is 3', async () => {
  const w = world(
    [room('R1', 60), room('R2', 50), room('R3', 40), room('R4', 30), room('R5', 20)],
    [bk('B1', 'R1', 10, 11, 45, 'low'), bk('B2', 'R2', 10, 11, 35, 'low'), bk('B3', 'R3', 10, 11, 25, 'low'), bk('B4', 'R4', 10, 11, 15, 'low')],
  );
  const plan = await planCascade({ trigger: trig('R1', 10, 11, 'high'), ...w, ...NOFLEX });
  assert.equal(plan.ok, false);
  assert.match(plan.reason, /maximum cascade depth of 3/);
});

test('visited set prevents cycles (A needs B\'s room, B needs A\'s room)', async () => {
  const w = world([room('R1', 20), room('R2', 20)], [bk('B1', 'R1', 10, 11, 18, 'low'), bk('B2', 'R2', 10, 11, 18, 'low')]);
  const plan = await planCascade({ trigger: trig('R1', 10, 11, 'high'), ...w, ...NOFLEX });
  assert.equal(plan.ok, false); // terminates (no infinite loop) with a clear failure
});

test('a higher-priority booking is never displaced by a lower-priority trigger', async () => {
  const w = world([room('R1', 30), room('R2', 30)], [bk('B1', 'R1', 10, 11, 10, 'high')]);
  const plan = await planCascade({ trigger: trig('R1', 10, 11, 'medium'), ...w, ...NOFLEX });
  assert.equal(plan.ok, false);
  assert.equal(plan.unresolved_booking_id, 'B1');
});

test('displacement only picks occupants that are not higher priority than the trigger', async () => {
  const w = world([room('R1', 50), room('R2', 40), room('R3', 15)], [bk('B1', 'R1', 10, 11, 30, 'medium'), bk('B2', 'R2', 10, 11, 10, 'high')]);
  assert.equal((await planCascade({ trigger: trig('R1', 10, 11, 'medium'), ...w, ...NOFLEX })).ok, false);
});

test('maintenance: every future booking is relocated, never into the closed room', async () => {
  const bookings = [bk('B1', 'R1', 9, 10, 10), bk('B2', 'R1', 11, 12, 10), bk('B3', 'R1', 13, 14, 10)];
  const w = world([room('R1', 30), room('R2', 12), room('R3', 40)], bookings);
  const plan = await planCascade({ trigger: { kind: 'maintenance', room_id: 'R1' }, ...w });
  assert.equal(plan.ok, true);
  assert.equal(plan.moves.length, 3);
  assert.ok(plan.moves.every((m) => m.to_room !== 'R1'));
});

test('maintenance with nowhere to go → no partial proposal', async () => {
  const w = world([room('R1', 30)], [bk('B1', 'R1', 9, 10, 10)]);
  const plan = await planCascade({ trigger: { kind: 'maintenance', room_id: 'R1' }, ...w });
  assert.equal(plan.ok, false);
});

test('result is deterministic for identical input', async () => {
  const mk = () => world([room('R1', 30), room('R2', 20), room('R3', 20), room('R4', 25)], [bk('B1', 'R1', 10, 11, 15)]);
  const a = await planCascade({ trigger: trig('R1', 10, 11), ...mk() });
  const b = await planCascade({ trigger: trig('R1', 10, 11), ...mk() });
  assert.equal(dest(a, 'B1'), 'R2');
  assert.equal(dest(a, 'B1'), dest(b, 'B1'));
});

test('pickBestFit ignores inactive and undersized rooms', () => {
  const rooms = [room('A', 5), room('B', 50, 'maintenance'), room('C', 30), room('D', 20)];
  assert.equal(pickBestFit(rooms, 10, () => true).room_id, 'D');
  assert.equal(pickBestFit(rooms, 40, () => true), null);
  assert.equal(pickBestFit(rooms, 10, (r) => r.room_id !== 'D').room_id, 'C');
});

test('priorityRank orders low < medium < high and defaults to medium', () => {
  assert.ok(priorityRank('low') < priorityRank('medium') && priorityRank('medium') < priorityRank('high'));
  assert.equal(priorityRank(null), priorityRank('medium'));
});

test('eligibility: CGPA floor and department list', () => {
  const s = { cgpa: 7.5, department: 'cs' };
  assert.deepEqual(checkEligibility(s, { min_cgpa: '7.50', allowed_departments: 'CS,IT' }), { eligible: true, reasons: [] });
  assert.equal(checkEligibility(s, { min_cgpa: '8.00', allowed_departments: 'CS' }).eligible, false);
  const wrongDept = checkEligibility(s, { min_cgpa: '6', allowed_departments: 'CIVIL,MECH' });
  assert.equal(wrongDept.eligible, false);
  assert.match(wrongDept.reasons[0], /CIVIL, MECH/);
  assert.equal(checkEligibility(s, { min_cgpa: null, allowed_departments: null }).eligible, true);
  assert.equal(checkEligibility(s, { min_cgpa: '9', allowed_departments: 'ECE' }).reasons.length, 2);
});

// ---- multi-action planning ------------------------------------------------------
const actionOf = (plan, id) => plan.moves.find((m) => m.booking.booking_id === id);

test('no free room at that time → time_shifted in the same room, same day, duration kept', async () => {
  const w = world([room('R1', 30)], [bk('B1', 'R1', 10, 11, 10)]);
  const plan = await planCascade({ trigger: trig('R1', 10, 11), ...w, allowCapacityAdjust: false });
  assert.equal(plan.ok, true);
  const m = actionOf(plan, 'B1');
  assert.equal(m.action_type, 'time_shifted');
  assert.equal(m.to_room, 'R1');
  assert.equal(m.to_start.slice(0, 10), D);
  assert.equal(Date.parse(m.to_end.replace(' ', 'T')) - Date.parse(m.to_start.replace(' ', 'T')), 3600000);
  assert.ok(!overlaps(m.to_start, m.to_end, at(10), at(11)));
});

test('time shift stays inside business hours', async () => {
  const w = world([room('R1', 30)], [bk('B1', 'R1', 8, 9, 10)]);
  const plan = await planCascade({ trigger: trig('R1', 8, 9), ...w, allowCapacityAdjust: false });
  assert.equal(plan.ok, true);
  assert.ok(actionOf(plan, 'B1').to_start.slice(11, 16) >= '08:00');
});

test('same-time free room is preferred over a time shift', async () => {
  const w = world([room('R1', 30), room('R2', 30)], [bk('B1', 'R1', 10, 11, 10)]);
  assert.equal(actionOf(await planCascade({ trigger: trig('R1', 10, 11), ...w }), 'B1').action_type, 'room_changed');
});

test('only a smaller room is free → capacity_adjusted (>= 60% of expected)', async () => {
  const w = world([room('R1', 50), room('R2', 30)], [bk('B1', 'R1', 10, 11, 40)]);
  const plan = await planCascade({ trigger: trig('R1', 10, 11), ...w, allowTimeShift: false });
  assert.equal(plan.ok, true);
  assert.equal(actionOf(plan, 'B1').action_type, 'capacity_adjusted');
  assert.equal(actionOf(plan, 'B1').to_room, 'R2');
});

test('capacity adjustment refuses rooms below the minimum ratio', async () => {
  const w = world([room('R1', 50), room('R2', 10)], [bk('B1', 'R1', 10, 11, 40)]);
  assert.equal((await planCascade({ trigger: trig('R1', 10, 11), ...w, allowTimeShift: false })).ok, false);
});
