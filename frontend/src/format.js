const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dateOf = (v) => (v ? String(v).slice(0, 10) : '');
export const timeOf = (v) => (v ? String(v).replace('T', ' ').slice(11, 16) : '');
export function fmtDate(v) {
  const d = dateOf(v);
  if (!d) return '—';
  const [y, m, day] = d.split('-');
  return `${Number(day)} ${MONTHS[Number(m) - 1]} ${y}`;
}
export const fmtDateTime = (v) => (v ? `${fmtDate(v)}, ${timeOf(v)}` : '—');
export const fmtRange = (s, e) => (s ? `${fmtDate(s)} · ${timeOf(s)}–${timeOf(e)}` : '—');
export const fmtClock = (t) => (t ? String(t).slice(0, 5) : '—');
export const roomLabel = (r) => r?.room_number || r?.room_id || '—';
export const roleLabel = (r) => ({ admin: 'Admin', placement_officer: 'Placement Officer', recruiter: 'Recruiter', student: 'Student' })[r] || r;
export const today = () => new Date().toLocaleDateString('sv-SE');
