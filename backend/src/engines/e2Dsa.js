// E2 — DSA engine
//  * half-open interval overlap            (Start1 < End2 AND Start2 < End1)
//  * BFS over the "who must move" graph    (queue + visited set, max depth 3)
//  * greedy best-fit room selection        (smallest room that still fits)
import { query } from '../config/db.js';
import { addMinutes, overlaps, overlapsWithBuffer, turnoverMinutes, validateBookingWindow } from '../utils/interval.js';

export { overlaps };

/** Cancelled and completed bookings never take part in conflict detection. */
export const ACTIVE_BOOKING_STATUSES = ['confirmed', 'pending'];
export const MAX_CASCADE_DEPTH = 3;

const RANK = { low: 1, medium: 2, high: 3 };
export const priorityRank = (p) => RANK[String(p || 'medium').toLowerCase()] || RANK.medium;

const bySize = (a, b) => Number(a.capacity) - Number(b.capacity) || String(a.room_id).localeCompare(String(b.room_id));

/**
 * Greedy best-fit: among rooms that are free for the whole interval and large
 * enough, take the smallest one (ties broken by room id). Pure function.
 * @param rooms     candidate rooms
 * @param isFree    (room) => boolean
 */
export function pickBestFit(rooms, expectedStudents, isFree) {
  return [...rooms]
    .filter((r) => r.status === 'active' && Number(r.capacity) >= Number(expectedStudents))
    .sort(bySize)
    .find(isFree) || null;
}

/**
 * BFS cascade planner (pure: all data access is injected so it can be unit tested).
 *
 * A trigger wants a room for an interval (kind 'booking') or wants a room emptied
 * (kind 'maintenance'). Bookings occupying it are "level 1" and must move. For every booking
 * that must move, the least disruptive option that works is chosen, in this order:
 *   1. room_changed      – smallest free room that fits, same time (greedy best-fit)
 *   2. time_shifted      – same day, inside business hours, nearest free slot (own room first)
 *   3. room_changed      – take a room held by lower-priority bookings and displace THEM one level
 *                          deeper (BFS; max depth 3; visited set; never a higher-priority booking)
 *   4. capacity_adjusted – last resort: a smaller free room at the same time; the booking's
 *                          expected students are reduced to that room's capacity
 * All "free" checks include the room turnover buffer. Nothing here touches the database.
 *
 * @returns {{ok:true,moves:Array,maxDepth:number}|{ok:false,reason:string,unresolved_booking_id?:string}}
 *   moves: [{booking, action_type, from_room, to_room, to_start, to_end, depth}]
 */
export async function planCascade({
  trigger, rooms, fetchOverlapping, fetchRoomBookings, maxDepth = MAX_CASCADE_DEPTH,
  fetchTimeClashes, getAssignedCount, allowTimeShift = true, allowCapacityAdjust = true,
  shiftStepMinutes = 30, maxShiftMinutes = 120, minCapacityRatio = 0.6,
}) {
  const depthLimit = Math.min(MAX_CASCADE_DEPTH, maxDepth);
  const isMaintenance = trigger.kind === 'maintenance';
  const triggerRank = isMaintenance ? RANK.high : priorityRank(trigger.priority);
  const closedRooms = new Set(isMaintenance ? [trigger.room_id] : []);
  const buffer = turnoverMinutes();
  const near = (aS, aE, bS, bE) => overlapsWithBuffer(aS, aE, bS, bE, buffer);

  // Where bookings will sit after the plan; these can never be displaced again.
  const planned = [];
  if (!isMaintenance) planned.push({ room_id: trigger.room_id, start_time: trigger.start_time, end_time: trigger.end_time });

  const visited = new Set(trigger.booking_id ? [trigger.booking_id] : []);

  const level1 = isMaintenance
    ? await fetchRoomBookings(trigger.room_id)
    : (await fetchOverlapping(trigger.start_time, trigger.end_time)).filter(
        (b) => b.room_id === trigger.room_id && b.booking_id !== trigger.booking_id,
      );
  if (!level1.length) return { ok: true, moves: [], maxDepth: 0 };

  const queue = [];
  for (const b of level1) {
    if (priorityRank(b.priority) > triggerRank) {
      return { ok: false, reason: `Booking ${b.booking_id} has higher priority and cannot be displaced`, unresolved_booking_id: b.booking_id };
    }
    visited.add(b.booking_id);
    queue.push({ booking: b, depth: 1 });
  }

  const usable = rooms.filter((r) => r.status === 'active' && !closedRooms.has(r.room_id)).sort(bySize);
  const cache = new Map();
  // Everything within the turnover buffer of [start,end] (the injected fetch returns plain overlaps).
  const around = async (start, end) => {
    const key = `${start}|${end}`;
    if (!cache.has(key)) cache.set(key, await fetchOverlapping(addMinutes(start, -buffer), addMinutes(end, buffer)));
    return cache.get(key);
  };
  const fixedIn = (r, s, e) => planned.filter((p) => p.room_id === r.room_id && near(p.start_time, p.end_time, s, e));
  const dbIn = (touching, r, s, e) => touching.filter((o) => o.room_id === r.room_id && !visited.has(o.booking_id) && near(o.start_time, o.end_time, s, e));
  const isFree = (touching, r, s, e) => !fixedIn(r, s, e).length && !dbIn(touching, r, s, e).length;

  const moves = [];
  let deepest = 0;
  const place = (b, depth, action_type, room, to_start, to_end) => {
    planned.push({ room_id: room.room_id, start_time: to_start, end_time: to_end });
    moves.push({ booking: b, action_type, from_room: b.room_id, to_room: room.room_id, to_start, to_end, depth });
  };

  while (queue.length) {
    const { booking: b, depth } = queue.shift(); // BFS: FIFO
    deepest = Math.max(deepest, depth);
    const touching = await around(b.start_time, b.end_time);
    const fits = (r) => Number(r.capacity) >= Number(b.expected_students);
    const candidates = usable.filter((r) => r.room_id !== b.room_id && fits(r));

    // 1) Greedy best-fit among rooms that are completely free at the same time.
    const free = pickBestFit(candidates, b.expected_students, (r) => isFree(touching, r, b.start_time, b.end_time));
    if (free) { place(b, depth, 'room_changed', free, b.start_time, b.end_time); continue; }

    // 2) Shift the interview within the same day (nearest slot first, later before earlier).
    if (allowTimeShift) {
      let shifted = false;
      const deltas = [];
      for (let d = shiftStepMinutes; d <= maxShiftMinutes; d += shiftStepMinutes) deltas.push(d, -d);
      for (const delta of deltas) {
        const s2 = addMinutes(b.start_time, delta), e2 = addMinutes(b.end_time, delta);
        if (validateBookingWindow(s2, e2)) continue; // outside campus hours / midnight
        if (fetchTimeClashes && (await fetchTimeClashes(b, s2, e2))) continue; // student or panel clash
        const t2 = await around(s2, e2);
        const own = usable.find((r) => r.room_id === b.room_id && fits(r));
        const order = [...(own ? [own] : []), ...[...candidates].sort(bySize)];
        const room = order.find((r) => isFree(t2, r, s2, e2));
        if (room) { place(b, depth, 'time_shifted', room, s2, e2); shifted = true; break; }
      }
      if (shifted) continue;
    }

    // 3) Displace the smallest set of lower-priority bookings (one level deeper).
    let best = null;
    if (depth < depthLimit) {
      for (const r of candidates) {
        const occupants = dbIn(touching, r, b.start_time, b.end_time);
        if (fixedIn(r, b.start_time, b.end_time).length || !occupants.length) continue;
        if (!occupants.every((o) => priorityRank(o.priority) <= triggerRank)) continue;
        if (!best || occupants.length < best.occupants.length) best = { room: r, occupants };
      }
    }
    if (best) {
      place(b, depth, 'room_changed', best.room, b.start_time, b.end_time);
      for (const o of best.occupants) { visited.add(o.booking_id); queue.push({ booking: o, depth: depth + 1 }); }
      continue;
    }

    // 4) Last resort: a smaller free room at the same time; expected students shrink to its capacity.
    if (allowCapacityAdjust) {
      const assigned = getAssignedCount ? await getAssignedCount(b) : 0;
      const floor = Math.max(assigned, Math.ceil(Number(b.expected_students) * minCapacityRatio), 1);
      const smaller = usable
        .filter((r) => r.room_id !== b.room_id && Number(r.capacity) < Number(b.expected_students) && Number(r.capacity) >= floor)
        .sort((x, y) => Number(y.capacity) - Number(x.capacity) || x.room_id.localeCompare(y.room_id)) // closest to the original size
        .find((r) => isFree(touching, r, b.start_time, b.end_time));
      if (smaller) { place(b, depth, 'capacity_adjusted', smaller, b.start_time, b.end_time); continue; }
    }

    return {
      ok: false,
      reason: depth >= depthLimit
        ? `No free room for booking ${b.booking_id} within the maximum cascade depth of ${depthLimit}`
        : `No suitable room or time exists for booking ${b.booking_id}`,
      unresolved_booking_id: b.booking_id,
    };
  }
  return { ok: true, moves, maxDepth: deepest };
}

/** Student eligibility for a drive: CGPA floor + allowed department list. Pure. */
export function checkEligibility(student, drive) {
  const reasons = [];
  if (drive.min_cgpa != null && Number(student.cgpa) < Number(drive.min_cgpa)) {
    reasons.push(`Minimum CGPA ${Number(drive.min_cgpa).toFixed(1)} required`);
  }
  const allowed = String(drive.allowed_departments || '')
    .split(/[,/]/)
    .map((x) => x.trim().toUpperCase())
    .filter(Boolean);
  if (allowed.length && !allowed.includes(String(student.department || '').toUpperCase())) {
    reasons.push(`Open to ${allowed.join(', ')} only`);
  }
  return { eligible: reasons.length === 0, reasons };
}

// ---------------------------------------------------------------------------
// Database-backed helpers (read-only)
// ---------------------------------------------------------------------------
const marks = (n) => Array(n).fill('?').join(',');

export async function fetchActiveOverlapping(start, end) {
  return query(
    `SELECT * FROM Bookings WHERE start_time < ? AND end_time > ? AND status IN (${marks(ACTIVE_BOOKING_STATUSES.length)})`,
    [end, start, ...ACTIVE_BOOKING_STATUSES],
  );
}

export async function fetchFutureRoomBookings(roomId, nowLocalStr) {
  return query(
    `SELECT * FROM Bookings WHERE room_id=? AND end_time > ? AND status IN (${marks(ACTIVE_BOOKING_STATUSES.length)}) ORDER BY start_time`,
    [roomId, nowLocalStr, ...ACTIVE_BOOKING_STATUSES],
  );
}

/**
 * Checks a booking against: room existence/maintenance, capacity, room overlap,
 * the drive's interview panel (same drive cannot sit in two rooms at once) and
 * per-student schedule overlap. Conflict types match the dataset vocabulary.
 */
export async function detectBookingConflicts({ room_id, drive_id, start_time, end_time, expected_students, booking_id = null, student_ids = [] }) {
  const issues = [];
  const [room] = await query('SELECT * FROM Rooms WHERE room_id=?', [room_id]);
  if (!room) issues.push({ type: 'room_unavailable', description: 'Room does not exist' });
  else if (room.status !== 'active') issues.push({ type: 'room_unavailable', description: `Room is under ${room.status} and cannot be booked` });
  else if (Number(room.capacity) < Number(expected_students)) {
    issues.push({ type: 'capacity_conflict', description: `Room capacity ${room.capacity} is below the expected ${expected_students} students` });
  }

  const m = marks(ACTIVE_BOOKING_STATUSES.length);
  const skip = booking_id ? ' AND booking_id<>?' : '';
  const extra = booking_id ? [booking_id] : [];

  const clashes = await query(
    `SELECT booking_id FROM Bookings WHERE room_id=? AND start_time < ? AND end_time > ? AND status IN (${m})${skip}`,
    [room_id, end_time, start_time, ...ACTIVE_BOOKING_STATUSES, ...extra],
  );
  for (const hit of clashes) {
    issues.push({ type: 'room_clash', conflicting_booking_id: hit.booking_id, description: `Room is already booked for this time (booking ${hit.booking_id})` });
  }

  if (drive_id) {
    const panel = await query(
      `SELECT booking_id FROM Bookings WHERE drive_id=? AND room_id<>? AND start_time < ? AND end_time > ? AND status IN (${m})${skip}`,
      [drive_id, room_id, end_time, start_time, ...ACTIVE_BOOKING_STATUSES, ...extra],
    );
    for (const hit of panel) {
      issues.push({ type: 'panel_unavailable', conflicting_booking_id: hit.booking_id, description: `The drive's interview panel is already in another room at this time (booking ${hit.booking_id})` });
    }
  }

  if (student_ids.length) {
    const rows = await query(
      `SELECT DISTINCT sb.student_id, b.booking_id FROM StudentBookings sb JOIN Bookings b ON b.booking_id=sb.booking_id
       WHERE sb.student_id IN (${marks(student_ids.length)}) AND b.start_time < ? AND b.end_time > ? AND b.status IN (${m})${booking_id ? ' AND b.booking_id<>?' : ''}`,
      [...student_ids, end_time, start_time, ...ACTIVE_BOOKING_STATUSES, ...extra],
    );
    for (const x of rows) {
      issues.push({ type: 'time_overlap', student_id: x.student_id, conflicting_booking_id: x.booking_id, description: `Student ${x.student_id} already has an interview at this time (booking ${x.booking_id})` });
    }
  }
  return issues;
}

/** Bookings in the same room that are inside the turnover buffer of [start,end] but do not truly overlap it. */
export async function fetchBufferNeighbors(roomId, start, end, excludeId = null) {
  const buf = turnoverMinutes();
  if (!buf) return [];
  const rows = await query(
    `SELECT booking_id,start_time,end_time FROM Bookings WHERE room_id=? AND start_time < ? AND end_time > ? AND status IN (${marks(ACTIVE_BOOKING_STATUSES.length)})`,
    [roomId, addMinutes(end, buf), addMinutes(start, -buf), ...ACTIVE_BOOKING_STATUSES],
  );
  return rows.filter((r) => r.booking_id !== excludeId && !overlaps(r.start_time, r.end_time, start, end));
}

export async function assignedStudentIds(bookingId) {
  return (await query('SELECT DISTINCT student_id FROM StudentBookings WHERE booking_id=?', [bookingId])).map((r) => r.student_id);
}

/** True if moving `booking` to [start,end] would double-book one of its students or its drive's panel. */
export async function hasStudentOrPanelClash(booking, start, end) {
  const issues = await detectBookingConflicts({
    room_id: booking.room_id, drive_id: booking.drive_id, start_time: start, end_time: end,
    expected_students: 0, booking_id: booking.booking_id, student_ids: await assignedStudentIds(booking.booking_id),
  });
  return issues.some((i) => i.type === 'time_overlap' || i.type === 'panel_unavailable');
}
