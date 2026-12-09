// Interval maths and scheduling guardrails.
//
// Overlap rule (half-open): Start1 < End2 AND Start2 < End1. Adjacent bookings do not overlap.
// Values are naive campus wall-clock strings ('YYYY-MM-DD HH:mm:ss' or with a "T"); they are
// never converted through a time zone, so nothing can shift by the server's UTC offset.
const norm = (v) => String(v).replace('T', ' ').slice(0, 19);

export const overlaps = (aStart, aEnd, bStart, bEnd) => norm(aStart) < norm(bEnd) && norm(bStart) < norm(aEnd);

/** Minutes since epoch for a naive datetime (UTC arithmetic only — avoids DST/zone surprises). */
export const toMinutes = (v) => {
  const m = norm(v).match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60000 : NaN;
};

export function addMinutes(v, minutes) {
  const d = new Date((toMinutes(v) + minutes) * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00`;
}

// ---- configuration (read at call time so tests / deployments can change it) ----
const hhmm = (v, dflt) => (/^\d{1,2}:\d{2}$/.test(String(v ?? '')) ? String(v).padStart(5, '0') : dflt);
export const businessHours = () => ({
  open: hhmm(process.env.BUSINESS_HOURS_START, '08:00'),
  close: hhmm(process.env.BUSINESS_HOURS_END, '20:00'),
});
/** Minimum gap (minutes) between consecutive bookings in the same room. */
export const turnoverMinutes = () => {
  const n = Number(process.env.ROOM_TURNOVER_MINUTES ?? 15);
  return Number.isFinite(n) && n >= 0 ? n : 15;
};

/** Overlap once both bookings are padded by the turnover buffer: S1 < E2+buf AND S2 < E1+buf. */
export const overlapsWithBuffer = (aS, aE, bS, bE, buffer = turnoverMinutes()) =>
  toMinutes(aS) < toMinutes(bE) + buffer && toMinutes(bS) < toMinutes(aE) + buffer;

/**
 * Guardrails for any booking window the system is about to write.
 * Returns null when valid, otherwise a clear human-readable message (use as HTTP 400).
 */
export function validateBookingWindow(start, end) {
  const s = norm(start), e = norm(end);
  if (Number.isNaN(toMinutes(s)) || Number.isNaN(toMinutes(e))) return 'Start and end must be valid date-times';
  if (s.slice(0, 10) !== e.slice(0, 10)) return 'A booking cannot span midnight: it must start and end on the same day';
  if (toMinutes(e) <= toMinutes(s)) return 'End time must be later than start time';
  const { open, close } = businessHours();
  if (s.slice(11, 16) < open || e.slice(11, 16) > close) return `Interviews can only be scheduled during campus hours (${open}–${close})`;
  return null;
}
