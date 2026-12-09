// Campus-local wall-clock helpers.
// Booking times are stored as naive DATETIME values in campus time. The database
// server (TiDB Cloud runs in UTC) must never be asked for NOW(), so "now" is
// computed here in APP_TIMEZONE and passed to SQL as a parameter.
const TZ = process.env.APP_TIMEZONE || 'Asia/Kolkata';

/** 'YYYY-MM-DD HH:mm:ss' in campus time. */
export function nowLocal(date = new Date()) {
  return date.toLocaleString('sv-SE', { timeZone: TZ });
}

export const todayLocal = () => nowLocal().slice(0, 10);

/** Normalise 'HH:mm' | 'HH:mm:ss' | 'YYYY-MM-DD[T ]HH:mm[:ss]' to 'HH:mm:ss', or null if invalid. */
export function toTime(value) {
  const m = String(value ?? '').trim().match(/(?:^|[T ])(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const [h, mi, s] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
  if (h > 23 || mi > 59 || s > 59) return null;
  return [h, mi, s].map((x) => String(x).padStart(2, '0')).join(':');
}

export const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
