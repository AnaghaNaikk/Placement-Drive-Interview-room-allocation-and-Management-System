// E1 — DBMS engine: every write that must be atomic lives here.
// Transactions (with transient-conflict retry for TiDB), row locks (SELECT ... FOR UPDATE in a
// fixed order), constraint handling, and the booking / cascade audit records (Conflicts, CascadeActions).
import { randomUUID } from 'node:crypto';
import { pool, query, withRetry } from '../config/db.js';
import { nowLocal, toTime } from '../utils/time.js';
import { addMinutes, overlaps, overlapsWithBuffer, toMinutes, turnoverMinutes, validateBookingWindow } from '../utils/interval.js';
import {
  ACTIVE_BOOKING_STATUSES, assignedStudentIds, detectBookingConflicts, fetchActiveOverlapping, fetchBufferNeighbors,
  fetchFutureRoomBookings, hasStudentOrPanelClash, planCascade,
} from './e2Dsa.js';
import { withRoomMutex } from './e3Os.js';

export const newId = (prefix) => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const marks = (n) => Array(n).fill('?').join(',');
const timeOf = (dt) => String(dt).slice(11, 19);
const dateOf = (dt) => String(dt).slice(0, 10);

/** Proposal rows still waiting for an officer: engine proposals ('proposed') and dataset rows ('pending'). */
export const OPEN_PROPOSAL = ['proposed', 'pending'];
const OPEN_SQL = OPEN_PROPOSAL.map((x) => `'${x}'`).join(',');
/** 'room_reassigned' is accepted as an alias of the dataset's 'room_changed'. */
export const canonicalAction = (t) => (t === 'room_reassigned' ? 'room_changed' : t);
export const ACTION_TYPES = ['room_changed', 'time_shifted', 'capacity_adjusted', 'booking_cancelled'];

/** One transaction, re-run from the start (new connection) if TiDB reports a transient conflict. */
async function withTx(fn) {
  return withRetry(async () => {
    const c = await pool.getConnection();
    try {
      await c.beginTransaction();
      const out = await fn(c);
      await c.commit();
      return out;
    } catch (e) {
      try { await c.rollback(); } catch { /* connection already gone */ }
      throw e;
    } finally {
      c.release();
    }
  });
}

/** Row-lock rooms in sorted order (prevents deadlocks between concurrent transactions). */
async function lockRooms(c, ids) {
  const list = [...new Set(ids.filter(Boolean))].sort();
  if (!list.length) return [];
  const [rows] = await c.query(`SELECT * FROM Rooms WHERE room_id IN (${marks(list.length)}) ORDER BY room_id FOR UPDATE`, list);
  return rows;
}
const allRooms = () => query('SELECT * FROM Rooms');

const plannerHooks = () => ({
  fetchOverlapping: fetchActiveOverlapping,
  fetchTimeClashes: hasStudentOrPanelClash,
  getAssignedCount: async (b) => (await assignedStudentIds(b.booking_id)).length,
});

// ---------------------------------------------------------------------------
// Booking submission (steps 1-6 of the workflow)
// ---------------------------------------------------------------------------
async function suggestAlternatives({ room_id, start, end, expected_students }) {
  const rooms = await allRooms();
  const busy = new Set((await fetchActiveOverlapping(addMinutes(start, -turnoverMinutes()), addMinutes(end, turnoverMinutes()))).map((b) => b.room_id));
  return rooms
    .filter((r) => r.status === 'active' && r.room_id !== room_id && !busy.has(r.room_id) && Number(r.capacity) >= Number(expected_students))
    .sort((a, b) => Number(a.capacity) - Number(b.capacity) || a.room_id.localeCompare(b.room_id))
    .slice(0, 5)
    .map((r) => ({ room_id: r.room_id, building: r.building, room_number: r.room_number, capacity: r.capacity }));
}

const triggerOf = (input) => ({ kind: 'booking', booking_id: null, room_id: input.room_id, start_time: input.start, end_time: input.end, priority: input.priority });

async function previewCascade(input, rooms) {
  const plan = await planCascade({ trigger: triggerOf(input), rooms, ...plannerHooks() });
  return plan.ok
    ? { feasible: true, moves: plan.moves.length, depth: plan.maxDepth, kinds: [...new Set(plan.moves.map((m) => m.action_type))] }
    : { feasible: false, reason: plan.reason };
}

/**
 * input: { drive_id, room_id, booking_date, start, end, expected_students, panel_size,
 *          priority, student_ids, allowCascade }
 * user:  { user_id, role }
 * Returns { ok:true, booking_id, status, cascade? } or { ok:false, issues, alternatives, cascade_preview }.
 * Throws 400 for guardrail violations (campus hours, midnight, turnover buffer).
 */
export async function submitBooking(input, user) {
  const windowError = validateBookingWindow(input.start, input.end);
  if (windowError) throw httpError(400, windowError);
  const instantConfirm = user.role === 'placement_officer';

  return withRoomMutex(input.room_id, async () =>
    withTx(async (c) => {
      const [room] = await lockRooms(c, [input.room_id]);
      if (!room) throw httpError(404, 'Room not found');

      // Reads below use the pool (fresh committed state) after the room lock is held.
      const tooClose = await fetchBufferNeighbors(input.room_id, input.start, input.end);
      if (tooClose.length) {
        const n = tooClose[0];
        const buf = turnoverMinutes();
        const before = toMinutes(n.end_time) <= toMinutes(input.start);
        throw httpError(400, before
          ? `This room needs a ${buf}-minute turnover: booking ${n.booking_id} ends at ${timeOf(n.end_time).slice(0, 5)}. The earliest start is ${addMinutes(n.end_time, buf).slice(11, 16)}.`
          : `This room needs a ${buf}-minute turnover: booking ${n.booking_id} starts at ${timeOf(n.start_time).slice(0, 5)}. The latest end is ${addMinutes(n.start_time, -buf).slice(11, 16)}.`,
        { turnover_minutes: buf, neighbor_booking_id: n.booking_id });
      }

      const issues = await detectBookingConflicts({
        room_id: input.room_id, drive_id: input.drive_id, start_time: input.start, end_time: input.end,
        expected_students: input.expected_students, student_ids: input.student_ids,
      });
      const hard = issues.filter((i) => i.type !== 'room_clash');
      const clashes = issues.filter((i) => i.type === 'room_clash');

      if (hard.length || (clashes.length && !input.allowCascade)) {
        const rooms = await allRooms();
        return {
          ok: false,
          issues,
          alternatives: await suggestAlternatives(input),
          cascade_preview: !hard.length && clashes.length ? await previewCascade(input, rooms) : null,
        };
      }

      const booking_id = newId('B');
      const status = clashes.length ? 'pending' : instantConfirm ? 'confirmed' : 'pending';
      let plan = { ok: true, moves: [], maxDepth: 0 };
      if (clashes.length) {
        plan = await planCascade({ trigger: triggerOf(input), rooms: await allRooms(), ...plannerHooks() });
        if (!plan.ok) return { ok: false, issues, cascade_preview: { feasible: false, reason: plan.reason }, alternatives: await suggestAlternatives(input) };
      }

      await c.execute(
        'INSERT INTO Bookings(booking_id,drive_id,room_id,booking_date,start_time,end_time,expected_students,panel_size,status,priority,booked_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        [booking_id, input.drive_id, input.room_id, input.booking_date, input.start, input.end, input.expected_students, input.panel_size, status, input.priority, user.user_id],
      );
      for (const sid of input.student_ids) {
        await c.execute('INSERT INTO StudentBookings(student_booking_id,student_id,booking_id,status) VALUES(?,?,?,?)', [newId('SB'), sid, booking_id, 'registered']);
      }

      if (clashes.length) await recordProposal(c, { trigger_booking_id: booking_id, moves: plan.moves, blockers: clashes.map((x) => x.conflicting_booking_id), triggerLabel: booking_id });
      return {
        ok: true, booking_id, status,
        cascade: clashes.length ? { proposed_moves: plan.moves.length, depth: plan.maxDepth, kinds: [...new Set(plan.moves.map((m) => m.action_type))], message: 'Placement Officer approval is required before any booking is changed.' } : null,
      };
    }),
  );
}

/** Persist a proposal: Conflicts for the blockers + one CascadeActions row per move. */
async function recordProposal(c, { trigger_booking_id, moves, blockers = [], triggerLabel }) {
  const now = nowLocal();
  await c.execute(`UPDATE CascadeActions SET status='superseded' WHERE trigger_booking_id=? AND status IN (${OPEN_SQL})`, [trigger_booking_id]);
  for (const other of [...new Set(blockers)]) {
    const [open] = await c.execute('SELECT conflict_id FROM Conflicts WHERE booking_id=? AND conflicting_booking_id=? AND resolved_at IS NULL', [trigger_booking_id, other]);
    if (!open.length) {
      await c.execute(
        'INSERT INTO Conflicts(conflict_id,booking_id,conflicting_booking_id,student_id,conflict_type,description,detected_at) VALUES(?,?,?,?,?,?,?)',
        [newId('CF'), trigger_booking_id, other, null, 'room_clash', `Detected room clash between ${triggerLabel} and ${other}`, now],
      );
    }
  }
  for (const m of moves) {
    await c.execute(
      'INSERT INTO CascadeActions(cascade_id,trigger_booking_id,affected_booking_id,action_type,old_room_id,new_room_id,old_start_time,new_start_time,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
      [newId('CA'), trigger_booking_id, m.booking.booking_id, m.action_type, m.from_room, m.to_room, timeOf(m.booking.start_time), timeOf(m.to_start), 'proposed', now],
    );
  }
}

/** Re-analyse an existing booking that overlaps others in its room. */
export async function analyzeBooking(bookingId) {
  const [b] = await query(`SELECT * FROM Bookings WHERE booking_id=? AND status IN (${marks(ACTIVE_BOOKING_STATUSES.length)})`, [bookingId, ...ACTIVE_BOOKING_STATUSES]);
  if (!b) throw httpError(404, 'Active booking not found');
  return withRoomMutex(b.room_id, async () => {
    const plan = await planCascade({
      trigger: { kind: 'booking', booking_id: b.booking_id, room_id: b.room_id, start_time: b.start_time, end_time: b.end_time, priority: b.priority },
      rooms: await allRooms(), ...plannerHooks(),
    });
    if (!plan.ok) throw httpError(409, `A complete proposal cannot be generated: ${plan.reason}. Nothing was saved.`, { unresolved_booking_id: plan.unresolved_booking_id });
    if (!plan.moves.length) return { trigger_booking_id: b.booking_id, proposal_count: 0, message: 'No other bookings overlap this booking. Nothing needs to change.' };
    const blockers = (await fetchActiveOverlapping(b.start_time, b.end_time)).filter((o) => o.room_id === b.room_id && o.booking_id !== b.booking_id).map((o) => o.booking_id);
    await withTx((c) => recordProposal(c, { trigger_booking_id: b.booking_id, moves: plan.moves, blockers, triggerLabel: b.booking_id }));
    return { trigger_booking_id: b.booking_id, proposal_count: plan.moves.length, depth: plan.maxDepth, kinds: [...new Set(plan.moves.map((m) => m.action_type))], message: 'Proposal generated. Your approval is required before any booking changes.' };
  });
}

/** Maintenance: propose relocating every future active booking out of a room. */
export async function proposeMaintenance(roomId) {
  const [room] = await query('SELECT * FROM Rooms WHERE room_id=?', [roomId]);
  if (!room) throw httpError(404, 'Room not found');
  return withRoomMutex(roomId, async () => {
    const impacted = await fetchFutureRoomBookings(roomId, nowLocal());
    if (!impacted.length) return { proposal_count: 0, message: 'No active future bookings. The room can be set to maintenance now.' };
    const plan = await planCascade({
      trigger: { kind: 'maintenance', room_id: roomId }, rooms: await allRooms(), ...plannerHooks(),
      fetchRoomBookings: (id) => fetchFutureRoomBookings(id, nowLocal()),
    });
    if (!plan.ok) throw httpError(409, `No complete maintenance proposal is possible: ${plan.reason}. No changes were made.`, { unresolved_booking_id: plan.unresolved_booking_id });
    const trigger = impacted[0].booking_id;
    await withTx((c) => recordProposal(c, { trigger_booking_id: trigger, moves: plan.moves, blockers: [], triggerLabel: trigger }));
    return { trigger_booking_id: trigger, proposal_count: plan.moves.length, depth: plan.maxDepth, message: `Maintenance proposal generated for ${plan.moves.length} bookings; approval is required.` };
  });
}

// ---------------------------------------------------------------------------
// Proposal assessment: what would approving this group (with optional overrides) do, and is it valid?
// Shared by the review list (advisory), the dry-run check and the real approval (inside a transaction).
// ---------------------------------------------------------------------------
export async function proposalGroupOf(cascadeId) {
  const [a] = await query(`SELECT trigger_booking_id FROM CascadeActions WHERE cascade_id=? AND status IN (${OPEN_SQL})`, [cascadeId]);
  if (!a) throw httpError(404, 'Pending proposal not found');
  return a.trigger_booking_id;
}

/** Validates + normalises {cascade_id: {new_room_id?, new_start_time?}}. Throws 400 on malformed input. */
export function normalizeOverrides(raw, actions) {
  const out = {};
  if (raw == null) return out;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw httpError(400, 'overrides must be an object keyed by cascade id');
  const known = new Map(actions.map((a) => [a.cascade_id, a]));
  for (const [id, v] of Object.entries(raw)) {
    const a = known.get(id);
    if (!a) throw httpError(400, `Override refers to ${id}, which is not part of this proposal`);
    if (!v || typeof v !== 'object') continue;
    const o = {};
    if (v.new_room_id != null && String(v.new_room_id).trim() !== '') o.new_room_id = String(v.new_room_id).trim();
    if (v.new_start_time != null && String(v.new_start_time).trim() !== '') {
      const t = toTime(v.new_start_time);
      if (!t) throw httpError(400, `New start time for ${id} is not a valid time`);
      o.new_start_time = t;
    }
    if (!Object.keys(o).length) continue;
    if (canonicalAction(a.action_type) === 'booking_cancelled') throw httpError(400, 'A booking-cancellation proposal cannot be modified; approve or reject it');
    out[id] = o;
  }
  return out;
}

/**
 * Pure planning of one action against the current booking: where does it end up?
 * Room changes keep the time; time shifts keep the duration; capacity adjustments shrink the expected students.
 */
export function targetOf(action, booking, override = {}) {
  const type = canonicalAction(action.action_type);
  if (type === 'booking_cancelled') return { type, cancel: true };
  const minutes = toMinutes(booking.end_time) - toMinutes(booking.start_time);
  let startT = timeOf(booking.start_time);
  if (override.new_start_time) startT = override.new_start_time;
  else if (type === 'time_shifted' && action.new_start_time) startT = String(action.new_start_time).slice(0, 8);
  const start = `${dateOf(booking.start_time)} ${startT}`;
  return {
    type, cancel: false,
    room_id: override.new_room_id || action.new_room_id || booking.room_id,
    start, end: addMinutes(start, minutes),
    timeChanged: start.slice(0, 16) !== String(booking.start_time).slice(0, 16),
    capacityAdjust: type === 'capacity_adjusted',
  };
}

/**
 * assessGroup — returns { issues:[{cascade_id,status,message,needs_override?}], plan:[...] }.
 * `lock` (a transaction connection) turns the reads into locking reads. Without it, reads are advisory.
 */
export async function assessGroup(triggerId, actions, overrides = {}, lock = null) {
  const run = async (sql, params = []) => {
    if (lock) return (await lock.query(`${sql} FOR UPDATE`, params))[0];
    return query(sql, params);
  };
  const issues = [];
  const plan = [];
  const ids = [...new Set([triggerId, ...actions.map((a) => a.affected_booking_id)])];
  const books = await run(`SELECT * FROM Bookings WHERE booking_id IN (${marks(ids.length)}) ORDER BY booking_id`, ids);
  const byId = new Map(books.map((b) => [b.booking_id, b]));
  const trig = byId.get(triggerId);
  const roomIds = [...new Set([trig?.room_id, ...actions.flatMap((a) => [a.new_room_id, overrides[a.cascade_id]?.new_room_id])].filter(Boolean))];
  const rooms = roomIds.length ? await run(`SELECT * FROM Rooms WHERE room_id IN (${marks(roomIds.length)}) ORDER BY room_id`, roomIds) : [];
  const roomById = new Map(rooms.map((r) => [r.room_id, r]));
  const issue = (a, status, message, extra = {}) => issues.push({ cascade_id: a.cascade_id, status, message, ...extra });

  const movedIds = new Set(actions.map((a) => a.affected_booking_id));
  const final = new Map(); // booking_id -> {room_id,start,end}
  for (const a of actions) {
    const b = byId.get(a.affected_booking_id);
    const ov = overrides[a.cascade_id];
    if (!b) { issue(a, 409, `Booking ${a.affected_booking_id} no longer exists`); continue; }
    if (!ACTIVE_BOOKING_STATUSES.includes(b.status)) { issue(a, 409, `Booking ${b.booking_id} is already ${b.status}, so this proposal is obsolete. Reject it.`, { obsolete: true }); continue; }
    const t = { cascade_id: a.cascade_id, booking_id: b.booking_id, ...targetOf(a, b, ov) };
    plan.push(t);
    if (t.cancel) { continue; }

    // Staleness: the proposal assumed a different current state. Only an explicit officer override may proceed.
    const type = canonicalAction(a.action_type);
    const wasStart = String(a.old_start_time || '').slice(0, 5);
    if (!ov && ((a.old_room_id && a.old_room_id !== b.room_id) || (wasStart && wasStart !== timeOf(b.start_time).slice(0, 5)))) {
      issue(a, 409, `Booking ${b.booking_id} is now in room ${b.room_id} at ${timeOf(b.start_time).slice(0, 5)}; this proposal assumed room ${a.old_room_id} at ${wasStart}. Use “Modify & approve” to choose the new target, or reject.`, { stale: true, needs_override: true });
      continue;
    }
    if (type === 'time_shifted' || t.timeChanged) {
      const w = validateBookingWindow(t.start, t.end);
      if (w) { issue(a, 400, w, { needs_override: true }); continue; }
    }
    const room = roomById.get(t.room_id);
    if (!room) { issue(a, 409, `Room ${t.room_id} does not exist`, { needs_override: true }); continue; }
    if (room.status !== 'active') { issue(a, 409, `Room ${room.room_number || room.room_id} is under ${room.status}`, { needs_override: true }); continue; }
    const assigned = (await assignedStudentIds(b.booking_id)).length;
    if (t.capacityAdjust) {
      if (Number(room.capacity) < assigned) { issue(a, 409, `Room ${room.room_number} seats ${room.capacity} but ${assigned} students are already assigned`, { needs_override: true }); continue; }
      t.newExpected = Math.min(Number(b.expected_students), Number(room.capacity));
    } else if (Number(room.capacity) < Number(b.expected_students)) {
      issue(a, 409, `Room ${room.room_number} seats ${room.capacity} but the booking expects ${b.expected_students}`, { needs_override: true }); continue;
    }
    if (t.timeChanged && (await hasStudentOrPanelClash({ ...b, room_id: t.room_id }, t.start, t.end))) {
      issue(a, 409, 'The new time clashes with one of its students\' other interviews or with the same drive\'s panel', { needs_override: true }); continue;
    }
    final.set(b.booking_id, { room_id: t.room_id, start: t.start, end: t.end, cascade_id: a.cascade_id });
  }
  if (trig && ACTIVE_BOOKING_STATUSES.includes(trig.status) && !final.has(trig.booking_id) && !movedIds.has(trig.booking_id)) {
    final.set(trig.booking_id, { room_id: trig.room_id, start: trig.start_time, end: trig.end_time });
  }
  // Moves that cancel a booking leave the room entirely.
  const cancelled = new Set(plan.filter((p) => p.cancel).map((p) => p.booking_id));

  // The set must not collide with itself (buffer included) …
  const placed = [...final.entries()];
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const [, x] = placed[i], [, y] = placed[j];
      if (x.room_id === y.room_id && overlapsWithBuffer(x.start, x.end, y.start, y.end)) {
        const bad = x.cascade_id ? x : y;
        issues.push({ cascade_id: bad.cascade_id || null, status: 409, message: `Two placements in room ${x.room_id} would overlap or leave less than ${turnoverMinutes()} minutes between them`, needs_override: true });
      }
    }
  }
  // … nor with any other active booking in the destination rooms (current read when locking).
  for (const [id, p] of placed) {
    const hits = await run(
      `SELECT booking_id FROM Bookings WHERE room_id=? AND start_time < ? AND end_time > ? AND status IN (${marks(ACTIVE_BOOKING_STATUSES.length)})`,
      [p.room_id, addMinutes(p.end, turnoverMinutes()), addMinutes(p.start, -turnoverMinutes()), ...ACTIVE_BOOKING_STATUSES],
    );
    const other = hits.find((h) => h.booking_id !== id && !final.has(h.booking_id) && !movedIds.has(h.booking_id) && !cancelled.has(h.booking_id));
    if (other) issues.push({ cascade_id: p.cascade_id || null, status: 409, message: `Room ${p.room_id} has booking ${other.booking_id} at or too close to that time`, needs_override: true });
  }
  return { issues, plan, trigger: trig || null };
}

// ---------------------------------------------------------------------------
// Officer decisions (steps 7-10). A cascade is NEVER applied without these.
// ---------------------------------------------------------------------------
async function openActions(execFn, triggerBookingId, lock) {
  const sql = `SELECT * FROM CascadeActions WHERE trigger_booking_id=? AND status IN (${OPEN_SQL}) ORDER BY cascade_id${lock ? ' FOR UPDATE' : ''}`;
  return execFn(sql, [triggerBookingId]);
}

/** Dry-run: validate a group with optional overrides, change nothing. */
export async function checkCascadeGroup(triggerBookingId, rawOverrides) {
  const actions = await openActions((s, p) => query(s, p), triggerBookingId, false);
  if (!actions.length) throw httpError(404, 'No pending proposal group found');
  const overrides = normalizeOverrides(rawOverrides, actions);
  const { issues } = await assessGroup(triggerBookingId, actions, overrides);
  return { ok: !issues.length, issues };
}

/**
 * Approve (optionally with overrides = "Modify & approve"). One transaction updates
 * Bookings, CascadeActions and the open Conflicts together, or nothing at all.
 */
export async function approveCascadeGroup(triggerBookingId, officerId, rawOverrides) {
  const pre = await query(`SELECT * FROM CascadeActions WHERE trigger_booking_id=? AND status IN (${OPEN_SQL})`, [triggerBookingId]);
  if (!pre.length) throw httpError(404, 'No pending proposal group found');
  const [trigger] = await query('SELECT room_id FROM Bookings WHERE booking_id=?', [triggerBookingId]);
  const preOv = normalizeOverrides(rawOverrides, pre);
  const affected = await query(`SELECT room_id FROM Bookings WHERE booking_id IN (${marks(pre.length)})`, pre.map((a) => a.affected_booking_id));
  const roomKeys = [trigger?.room_id, ...affected.map((b) => b.room_id), ...pre.flatMap((a) => [a.old_room_id, a.new_room_id, preOv[a.cascade_id]?.new_room_id])];

  return withRoomMutex(roomKeys, () =>
    withTx(async (c) => {
      const [actions] = await c.execute(`SELECT * FROM CascadeActions WHERE trigger_booking_id=? AND status IN (${OPEN_SQL}) ORDER BY cascade_id FOR UPDATE`, [triggerBookingId]);
      if (!actions.length) throw httpError(404, 'No pending proposal group found');
      const overrides = normalizeOverrides(rawOverrides, actions);

      const ids = [...new Set([triggerBookingId, ...actions.map((a) => a.affected_booking_id)])].sort();
      await c.query(`SELECT booking_id FROM Bookings WHERE booking_id IN (${marks(ids.length)}) ORDER BY booking_id FOR UPDATE`, ids);
      const [bookingRows] = await c.query(`SELECT room_id FROM Bookings WHERE booking_id IN (${marks(ids.length)})`, ids);
      await lockRooms(c, [...bookingRows.map((b) => b.room_id), ...actions.flatMap((a) => [a.new_room_id, overrides[a.cascade_id]?.new_room_id])]);

      const { issues, plan, trigger: trig } = await assessGroup(triggerBookingId, actions, overrides, c);
      if (issues.length) {
        throw httpError(Math.max(...issues.map((i) => i.status)) === 400 && issues.every((i) => i.status === 400) ? 400 : 409,
          issues.length === 1 ? issues[0].message : `${issues.length} problems: ${issues.map((i) => i.message).join(' · ')}`, { issues });
      }

      const now = nowLocal();
      const note = `Cascade ${triggerBookingId} ${Object.keys(overrides).length ? 'modified and ' : ''}approved by ${officerId}`;
      const touched = new Set([triggerBookingId]);
      for (const p of plan) {
        touched.add(p.booking_id);
        const a = actions.find((x) => x.cascade_id === p.cascade_id);
        if (p.cancel) {
          await c.execute("UPDATE Bookings SET status='cancelled' WHERE booking_id=?", [p.booking_id]);
          await c.execute("UPDATE CascadeActions SET status='applied' WHERE cascade_id=?", [a.cascade_id]);
          continue;
        }
        await c.execute(
          'UPDATE Bookings SET room_id=?,start_time=?,end_time=?,expected_students=COALESCE(?,expected_students) WHERE booking_id=?',
          [p.room_id, p.start, p.end, p.newExpected ?? null, p.booking_id],
        );
        // Record what was actually applied (matters when the officer modified the proposal).
        await c.execute("UPDATE CascadeActions SET status='applied',new_room_id=?,new_start_time=? WHERE cascade_id=?", [p.room_id, timeOf(p.start), a.cascade_id]);
      }
      const movedIds = new Set(actions.map((a) => a.affected_booking_id));
      if (trig && trig.status === 'pending' && !movedIds.has(trig.booking_id)) await c.execute("UPDATE Bookings SET status='confirmed' WHERE booking_id=?", [trig.booking_id]);
      const all = [...touched];
      await c.execute(
        `UPDATE Conflicts SET resolved_at=?,resolution=? WHERE resolved_at IS NULL AND (booking_id IN (${marks(all.length)}) OR conflicting_booking_id IN (${marks(all.length)}))`,
        [now, note, ...all, ...all],
      );
      return { trigger_booking_id: triggerBookingId, applied_count: actions.length, modified_count: Object.keys(overrides).length, status: 'applied' };
    }),
  );
}

export async function rejectCascadeGroup(triggerBookingId, officerId) {
  return withTx(async (c) => {
    const [actions] = await c.execute(`SELECT * FROM CascadeActions WHERE trigger_booking_id=? AND status IN (${OPEN_SQL}) FOR UPDATE`, [triggerBookingId]);
    if (!actions.length) throw httpError(404, 'No pending proposal group found');
    await c.execute(`UPDATE CascadeActions SET status='rejected' WHERE trigger_booking_id=? AND status IN (${OPEN_SQL})`, [triggerBookingId]);
    // Only proposals generated by this system ('proposed') belong to a request that is waiting on them.
    // Rejecting imported legacy rows ('pending') just closes the proposal; it never cancels bookings.
    const engineGroup = actions.some((a) => a.status === 'proposed');
    const movedItself = actions.some((a) => a.affected_booking_id === triggerBookingId);
    let declined = false;
    if (engineGroup && !movedItself) {
      const [r] = await c.execute("UPDATE Bookings SET status='cancelled' WHERE booking_id=? AND status='pending'", [triggerBookingId]);
      declined = r.affectedRows > 0;
    }
    // Only close the conflict if the clashing request itself was declined. If the overlap
    // is between existing bookings it still exists, so the conflict must stay open.
    if (declined) {
      await c.execute('UPDATE Conflicts SET resolved_at=?,resolution=? WHERE resolved_at IS NULL AND booking_id=?', [nowLocal(), `Request declined: cascade proposal rejected by ${officerId}`, triggerBookingId]);
    }
    return { trigger_booking_id: triggerBookingId, rejected_count: actions.length, request_declined: declined, status: 'rejected' };
  });
}

// ---------------------------------------------------------------------------
// Pending-request review and cancellation
// ---------------------------------------------------------------------------
export async function confirmBooking(bookingId) {
  const [b0] = await query('SELECT * FROM Bookings WHERE booking_id=?', [bookingId]);
  if (!b0) throw httpError(404, 'Booking not found');
  return withRoomMutex(b0.room_id, () =>
    withTx(async (c) => {
      await lockRooms(c, [b0.room_id]);
      const [[b]] = await c.execute('SELECT * FROM Bookings WHERE booking_id=? FOR UPDATE', [bookingId]);
      if (b.status !== 'pending') throw httpError(409, `Only pending requests can be confirmed (this one is ${b.status})`);
      const [open] = await c.execute(`SELECT cascade_id FROM CascadeActions WHERE trigger_booking_id=? AND status IN (${OPEN_SQL}) LIMIT 1`, [bookingId]);
      if (open.length) throw httpError(409, 'This request has a cascade proposal awaiting a decision. Approve or reject that proposal instead.');
      const issues = await detectBookingConflicts({
        room_id: b.room_id, drive_id: b.drive_id, start_time: b.start_time, end_time: b.end_time,
        expected_students: b.expected_students, booking_id: b.booking_id,
      });
      if (issues.length) throw httpError(409, `Cannot confirm: ${issues[0].description}. Use “Check clash” to resolve it.`, { issues });
      await c.execute("UPDATE Bookings SET status='confirmed' WHERE booking_id=?", [bookingId]);
      return { booking_id: bookingId, status: 'confirmed' };
    }),
  );
}

export async function cancelBooking(bookingId, { decline = false, actor } = {}) {
  return withTx(async (c) => {
    const [[b]] = await c.execute('SELECT * FROM Bookings WHERE booking_id=? FOR UPDATE', [bookingId]);
    if (!b) throw httpError(404, 'Booking not found');
    if (decline ? b.status !== 'pending' : !ACTIVE_BOOKING_STATUSES.includes(b.status)) {
      throw httpError(409, decline ? 'Only pending requests can be declined' : 'Completed or cancelled bookings cannot be cancelled');
    }
    await c.execute("UPDATE Bookings SET status='cancelled' WHERE booking_id=?", [bookingId]);
    await c.execute(`UPDATE CascadeActions SET status='superseded' WHERE trigger_booking_id=? AND status IN (${OPEN_SQL})`, [bookingId]);
    await c.execute('UPDATE Conflicts SET resolved_at=?,resolution=? WHERE resolved_at IS NULL AND (booking_id=? OR conflicting_booking_id=?)',
      [nowLocal(), decline ? `Request declined by ${actor}` : `Booking cancelled by ${actor}`, bookingId, bookingId]);
    return { booking_id: bookingId, status: 'cancelled' };
  });
}

export async function assignStudents(bookingId, studentIds) {
  const [b0] = await query('SELECT room_id FROM Bookings WHERE booking_id=?', [bookingId]);
  if (!b0) throw httpError(404, 'Booking not found');
  return withRoomMutex(b0.room_id, () =>
    withTx(async (c) => {
      const [[b]] = await c.execute('SELECT * FROM Bookings WHERE booking_id=? FOR UPDATE', [bookingId]);
      if (!ACTIVE_BOOKING_STATUSES.includes(b.status)) throw httpError(409, `Students cannot be assigned to a ${b.status} booking`);
      const [existing] = await c.execute('SELECT DISTINCT student_id FROM StudentBookings WHERE booking_id=?', [bookingId]);
      const have = new Set(existing.map((x) => x.student_id));
      const add = studentIds.filter((s) => !have.has(s));
      if (have.size + add.length > Number(b.expected_students)) throw httpError(409, 'Student assignment exceeds the booking\'s expected student count');
      for (const sid of add) {
        const [s] = await c.execute('SELECT student_id FROM Students WHERE student_id=?', [sid]);
        if (!s.length) throw httpError(400, `Student ${sid} not found`);
      }
      if (add.length) {
        const clashes = (await detectBookingConflicts({
          room_id: b.room_id, drive_id: null, start_time: b.start_time, end_time: b.end_time,
          expected_students: b.expected_students, booking_id: b.booking_id, student_ids: add,
        })).filter((i) => i.type === 'time_overlap');
        if (clashes.length) throw httpError(409, clashes[0].description, { issues: clashes });
      }
      for (const sid of add) await c.execute('INSERT INTO StudentBookings(student_booking_id,student_id,booking_id,status) VALUES(?,?,?,?)', [newId('SB'), sid, bookingId, 'registered']);
      return { assigned: add.length, total_assigned: have.size + add.length, capacity: Number(b.expected_students) };
    }),
  );
}

// ---------------------------------------------------------------------------
// Conflict scan: record overlapping active bookings that are not yet logged.
// The booking that is kept in place (higher priority, then confirmed, then older id)
// becomes Conflicts.booking_id; the one that would have to move is conflicting_booking_id.
// ---------------------------------------------------------------------------
export async function scanRoomClashes() {
  const pairs = await query(
    `SELECT a.booking_id AS a_id,a.priority AS a_pri,a.status AS a_status,b.booking_id AS b_id,b.priority AS b_pri,b.status AS b_status
     FROM Bookings a JOIN Bookings b ON a.room_id=b.room_id AND a.booking_id<b.booking_id AND a.start_time<b.end_time AND b.start_time<a.end_time
     WHERE a.status IN ('confirmed','pending') AND b.status IN ('confirmed','pending')`,
  );
  const rank = { low: 1, medium: 2, high: 3 };
  const keep = (a, b) => {
    const ra = rank[a.pri] || 2, rb = rank[b.pri] || 2;
    if (ra !== rb) return ra > rb;
    if (a.status !== b.status) return a.status === 'confirmed';
    return a.id < b.id;
  };
  const now = nowLocal();
  let created = 0;
  for (const p of pairs) {
    const a = { id: p.a_id, pri: p.a_pri, status: p.a_status }, b = { id: p.b_id, pri: p.b_pri, status: p.b_status };
    const [stay, move] = keep(a, b) ? [a, b] : [b, a];
    const [open] = await pool.execute(
      'SELECT conflict_id FROM Conflicts WHERE resolved_at IS NULL AND conflict_type=? AND ((booking_id=? AND conflicting_booking_id=?) OR (booking_id=? AND conflicting_booking_id=?))',
      ['room_clash', stay.id, move.id, move.id, stay.id],
    );
    if (open.length) continue;
    await pool.execute(
      'INSERT INTO Conflicts(conflict_id,booking_id,conflicting_booking_id,student_id,conflict_type,description,detected_at) VALUES(?,?,?,?,?,?,?)',
      [newId('CF'), stay.id, move.id, null, 'room_clash', `Detected room clash between ${stay.id} and ${move.id}`, now],
    );
    created++;
  }
  return { overlapping_pairs: pairs.length, new_conflicts: created, message: created ? `${created} new conflict(s) recorded.` : 'No new conflicts found.' };
}
