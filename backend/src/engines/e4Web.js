// E4 — Web technologies engine: REST API, JWT authentication, role-based access.
//
// Role model (enforced here, on the server — the UI only mirrors it):
//   admin             users & roles, system-level statistics. Nothing about bookings.
//   placement_officer drives, rooms, companies, bookings, conflicts, cascade decisions, reports.
//   recruiter         only their own company's drives and bookings; submits booking requests.
//   student           only their own profile, eligible drives and interview schedule.
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { pool, query } from '../config/db.js';
import { auth, allow } from '../middleware/auth.js';
import { checkEligibility } from './e2Dsa.js';
import { validateBookingWindow } from '../utils/interval.js';
import {
  analyzeBooking, approveCascadeGroup, assessGroup, assignStudents, cancelBooking, checkCascadeGroup, confirmBooking, newId,
  normalizeOverrides, OPEN_PROPOSAL, proposalGroupOf, proposeMaintenance, rejectCascadeGroup, submitBooking, scanRoomClashes,
} from './e1Dbms.js';
import { isDate, nowLocal, toTime, todayLocal } from '../utils/time.js';

const router = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const ROLES = ['admin', 'placement_officer', 'recruiter', 'student'];
const PO = 'placement_officer';

const int = (v, dflt, min, max) => Math.min(max, Math.max(min, Number.isInteger(Number(v)) ? Number(v) : dflt));
const page = (req, dflt = 25) => {
  const size = int(req.query.pageSize, dflt, 1, 100);
  return { size, offset: (int(req.query.page, 1, 1, 100000) - 1) * size };
};
const like = (q) => `%${String(q).replace(/[%_\\]/g, (m) => `\\${m}`)}%`;

// ---------------------------------------------------------------------------
// Recruiter ↔ company link (no schema change): a recruiter belongs to every
// company whose contact e-mail shares their e-mail domain. Company contact
// e-mails in the dataset are not unique, so this is a set, not a single id.
// ---------------------------------------------------------------------------
const domainOf = (email) => String(email || '').split('@')[1]?.trim().toLowerCase() || '';
async function companiesOfRecruiter(user) {
  const domain = domainOf(user.email);
  if (!domain) return [];
  return query("SELECT * FROM Companies WHERE LOWER(SUBSTRING_INDEX(email,'@',-1))=? ORDER BY company_name", [domain]);
}
async function recruiterScope(req) {
  const rows = await companiesOfRecruiter(req.user);
  return { companies: rows, ids: rows.map((c) => c.company_id) };
}

const bookingSelect = `SELECT b.booking_id,b.drive_id,b.room_id,b.booking_date,b.start_time,b.end_time,b.expected_students,b.panel_size,b.status,b.priority,
  r.building,r.room_number,r.capacity,d.job_role,d.company_id,c.company_name,u.name AS booked_by_name
  FROM Bookings b JOIN Rooms r ON r.room_id=b.room_id JOIN PlacementDrives d ON d.drive_id=b.drive_id
  JOIN Companies c ON c.company_id=d.company_id LEFT JOIN Users u ON u.user_id=b.booked_by`;
const bookingFrom = `FROM Bookings b JOIN Rooms r ON r.room_id=b.room_id JOIN PlacementDrives d ON d.drive_id=b.drive_id JOIN Companies c ON c.company_id=d.company_id`;
const IN = (n) => Array(n).fill('?').join(',');

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------
router.post('/auth/login', wrap(async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ message: 'Email or User ID and password are required' });
  const login = String(email).trim();
  const rows = /^U[A-Z0-9]+$/i.test(login)
    ? await query('SELECT * FROM Users WHERE user_id=?', [login.toUpperCase()])
    : await query('SELECT * FROM Users WHERE LOWER(email)=?', [login.toLowerCase()]);
  if (rows.length > 1) return res.status(409).json({ message: 'This email is shared by more than one account. Sign in with your unique User ID instead.' });
  const u = rows[0];
  let ok = false;
  if (u) { try { ok = await bcrypt.compare(String(password), u.password_hash); } catch { ok = false; } }
  if (!ok) return res.status(401).json({ message: 'Invalid credentials' });
  const user = { user_id: u.user_id, name: u.name, email: u.email, role: u.role };
  const token = jwt.sign({ user_id: u.user_id }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '8h' });
  res.json({ token, user });
}));

router.use(auth);

router.get('/auth/me', (req, res) => res.json({ user: req.user }));

router.post('/auth/password', wrap(async (req, res) => {
  const { current_password, new_password } = req.body || {};
  if (!new_password || String(new_password).length < 8) return res.status(400).json({ message: 'New password must be at least 8 characters' });
  const [u] = await query('SELECT password_hash FROM Users WHERE user_id=?', [req.user.user_id]);
  if (!(await bcrypt.compare(String(current_password || ''), u.password_hash).catch(() => false))) return res.status(403).json({ message: 'Current password is incorrect' });
  await query('UPDATE Users SET password_hash=? WHERE user_id=?', [await bcrypt.hash(String(new_password), 12), req.user.user_id]);
  res.json({ updated: true });
}));

// ---------------------------------------------------------------------------
// Dashboards — each role receives only its own numbers
// ---------------------------------------------------------------------------
router.get('/dashboard', wrap(async (req, res) => {
  const today = todayLocal();
  const one = async (sql, p = []) => (await query(sql, p))[0];
  switch (req.user.role) {
    case 'admin': {
      const byRole = await query('SELECT role,COUNT(*) count FROM Users GROUP BY role');
      const total = byRole.reduce((s, r) => s + Number(r.count), 0);
      return res.json({
        role: 'admin', users: total, byRole,
        rooms: (await one('SELECT COUNT(*) n FROM Rooms')).n,
        companies: (await one('SELECT COUNT(*) n FROM Companies')).n,
        drives: (await one('SELECT COUNT(*) n FROM PlacementDrives')).n,
        students: (await one('SELECT COUNT(*) n FROM Students')).n,
        bookings: (await one('SELECT COUNT(*) n FROM Bookings')).n,
      });
    }
    case PO: {
      const b = await query('SELECT status,COUNT(*) count FROM Bookings GROUP BY status');
      const n = (s) => Number(b.find((x) => x.status === s)?.count || 0);
      return res.json({
        role: PO,
        rooms: (await one('SELECT COUNT(*) n FROM Rooms')).n,
        roomsInMaintenance: (await one("SELECT COUNT(*) n FROM Rooms WHERE status='maintenance'")).n,
        drives: (await one('SELECT COUNT(*) n FROM PlacementDrives')).n,
        upcomingDrives: (await one("SELECT COUNT(*) n FROM PlacementDrives WHERE status='scheduled' AND drive_date>=?", [today])).n,
        companies: (await one('SELECT COUNT(*) n FROM Companies')).n,
        confirmedBookings: n('confirmed'), pendingBookings: n('pending'),
        openConflicts: (await one('SELECT COUNT(*) n FROM Conflicts WHERE resolved_at IS NULL')).n,
        pendingProposals: (await one("SELECT COUNT(DISTINCT trigger_booking_id) n FROM CascadeActions WHERE status IN ('proposed','pending')")).n,
      });
    }
    case 'recruiter': {
      const { companies, ids } = await recruiterScope(req);
      if (!ids.length) return res.json({ role: 'recruiter', companies: [], drives: 0, bookings: [], upcomingInterviews: 0 });
      const m = IN(ids.length);
      return res.json({
        role: 'recruiter', companies: companies.map((c) => c.company_name),
        drives: (await one(`SELECT COUNT(*) n FROM PlacementDrives WHERE company_id IN (${m})`, ids)).n,
        bookings: await query(`SELECT b.status,COUNT(*) count ${bookingFrom} WHERE d.company_id IN (${m}) GROUP BY b.status`, ids),
        upcomingInterviews: (await one(`SELECT COUNT(*) n ${bookingFrom} WHERE d.company_id IN (${m}) AND b.status='confirmed' AND b.start_time>=?`, [...ids, nowLocal()])).n,
      });
    }
    default: {
      const [s] = await query('SELECT * FROM Students WHERE user_id=?', [req.user.user_id]);
      if (!s) return res.json({ role: 'student', profile: false });
      const drives = await query("SELECT * FROM PlacementDrives WHERE status='scheduled' AND drive_date>=?", [today]);
      const eligible = drives.filter((d) => checkEligibility(s, d).eligible).length;
      const next = await query(
        `SELECT b.start_time ${bookingFrom} WHERE b.status IN ('confirmed','pending') AND b.start_time>=?
         AND EXISTS (SELECT 1 FROM StudentBookings sb WHERE sb.booking_id=b.booking_id AND sb.student_id=?) ORDER BY b.start_time LIMIT 1`, [nowLocal(), s.student_id]);
      const total = await one(
        `SELECT COUNT(*) n FROM Bookings b WHERE b.status IN ('confirmed','pending') AND EXISTS (SELECT 1 FROM StudentBookings sb WHERE sb.booking_id=b.booking_id AND sb.student_id=?)`, [s.student_id]);
      return res.json({ role: 'student', profile: true, eligibleDrives: eligible, interviews: total.n, nextInterview: next[0]?.start_time || null });
    }
  }
}));

// ---------------------------------------------------------------------------
// Users — admin only
// ---------------------------------------------------------------------------
router.get('/users', allow('admin'), wrap(async (req, res) => {
  const { size, offset } = page(req, 20);
  const where = [], p = [];
  if (ROLES.includes(req.query.role)) { where.push('role=?'); p.push(req.query.role); }
  if (req.query.q) { where.push("(name LIKE ? ESCAPE '\\\\' OR email LIKE ? ESCAPE '\\\\' OR user_id LIKE ? ESCAPE '\\\\')"); p.push(like(req.query.q), like(req.query.q), like(req.query.q)); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [{ total }] = await query(`SELECT COUNT(*) total FROM Users ${w}`, p);
  const rows = await query(`SELECT user_id,name,email,phone,role FROM Users ${w} ORDER BY user_id LIMIT ${size} OFFSET ${offset}`, p);
  res.json({ rows, total });
}));

router.post('/users', allow('admin'), wrap(async (req, res) => {
  const { name, email, phone, password, role, company_id } = req.body || {};
  if (!name || !email || !password || !['admin', PO, 'recruiter'].includes(role)) {
    return res.status(400).json({ message: 'Name, email, password (8+ characters) and a role of admin, placement officer or recruiter are required' });
  }
  if (String(password).length < 8) return res.status(400).json({ message: 'Password must be at least 8 characters' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email))) return res.status(400).json({ message: 'Enter a valid email address' });
  let company = null;
  if (role === 'recruiter') {
    [company] = await query('SELECT * FROM Companies WHERE company_id=?', [company_id || '']);
    if (!company) return res.status(400).json({ message: 'Choose the company this recruiter represents' });
    if (domainOf(company.email) !== domainOf(email)) {
      return res.status(400).json({ message: `A recruiter's email must use their company's domain (@${domainOf(company.email)}) so the account can be linked to ${company.company_name}` });
    }
  }
  const user_id = newId('U');
  await query('INSERT INTO Users(user_id,name,email,phone,password_hash,role) VALUES(?,?,?,?,?,?)', [user_id, String(name).trim(), String(email).trim(), phone || null, await bcrypt.hash(String(password), 12), role]);
  res.status(201).json({ user_id, company: company?.company_name || null });
}));

router.patch('/users/:id/role', allow('admin'), wrap(async (req, res) => {
  const { role } = req.body || {};
  if (!ROLES.includes(role)) return res.status(400).json({ message: 'Invalid role' });
  if (req.params.id === req.user.user_id) return res.status(409).json({ message: 'You cannot change your own role' });
  const [u] = await query('SELECT role FROM Users WHERE user_id=?', [req.params.id]);
  if (!u) return res.status(404).json({ message: 'User not found' });
  if (role === 'student' || u.role === 'student') return res.status(409).json({ message: 'Student accounts are tied to a student record and cannot be converted to or from another role' });
  await query('UPDATE Users SET role=? WHERE user_id=?', [role, req.params.id]);
  res.json({ user_id: req.params.id, role });
}));

router.post('/users/:id/reset-password', allow('admin'), wrap(async (req, res) => {
  const { password } = req.body || {};
  if (!password || String(password).length < 8) return res.status(400).json({ message: 'Password must be at least 8 characters' });
  const [r] = await pool.execute('UPDATE Users SET password_hash=? WHERE user_id=?', [await bcrypt.hash(String(password), 12), req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ message: 'User not found' });
  res.json({ updated: true });
}));

// ---------------------------------------------------------------------------
// Rooms — Placement Officer manages; Recruiter may view availability
// ---------------------------------------------------------------------------
router.get('/rooms', allow(PO, 'recruiter'), wrap(async (req, res) => {
  const rooms = await query('SELECT * FROM Rooms ORDER BY building,room_number,room_id');
  const date = req.query.date;
  if (date) {
    if (!isDate(date)) return res.status(400).json({ message: 'date must be YYYY-MM-DD' });
    const slots = await query("SELECT room_id,start_time,end_time FROM Bookings WHERE booking_date=? AND status IN ('confirmed','pending') ORDER BY start_time", [date]);
    for (const r of rooms) r.slots = slots.filter((s) => s.room_id === r.room_id).map((s) => ({ start_time: s.start_time, end_time: s.end_time }));
  }
  res.json(rooms);
}));

function roomBody(b) {
  const capacity = Number(b.capacity);
  if (!Number.isInteger(capacity) || capacity < 1) throw fail(400, 'Capacity must be a positive whole number');
  const status = b.status || 'active';
  if (!['active', 'maintenance'].includes(status)) throw fail(400, 'Room status must be active or maintenance');
  const floor = b.floor === '' || b.floor == null ? null : Number(b.floor);
  if (floor !== null && !Number.isInteger(floor)) throw fail(400, 'Floor must be a whole number');
  return [b.building || null, floor, b.room_number || null, capacity, b.room_type || null, status];
}
async function assertCanEnterMaintenance(roomId) {
  const hits = await query("SELECT booking_id FROM Bookings WHERE room_id=? AND status IN ('confirmed','pending') AND end_time>? LIMIT 1", [roomId, nowLocal()]);
  if (hits.length) throw fail(409, 'This room still has active future bookings. Propose a relocation and approve it first.');
}

router.post('/rooms', allow(PO), wrap(async (req, res) => {
  const room_id = newId('R');
  await query('INSERT INTO Rooms(room_id,building,floor,room_number,capacity,room_type,status) VALUES(?,?,?,?,?,?,?)', [room_id, ...roomBody(req.body)]);
  res.status(201).json({ room_id });
}));
router.put('/rooms/:id', allow(PO), wrap(async (req, res) => {
  const v = roomBody(req.body);
  if (v[5] === 'maintenance') await assertCanEnterMaintenance(req.params.id);
  const [r] = await pool.execute('UPDATE Rooms SET building=?,floor=?,room_number=?,capacity=?,room_type=?,status=? WHERE room_id=?', [...v, req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ message: 'Room not found' });
  res.json({ updated: true });
}));
router.patch('/rooms/:id/status', allow(PO), wrap(async (req, res) => {
  const { status } = req.body || {};
  if (!['active', 'maintenance'].includes(status)) return res.status(400).json({ message: 'Room status must be active or maintenance' });
  if (status === 'maintenance') await assertCanEnterMaintenance(req.params.id);
  const [r] = await pool.execute('UPDATE Rooms SET status=? WHERE room_id=?', [status, req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ message: 'Room not found' });
  res.json({ room_id: req.params.id, status });
}));
router.post('/rooms/:id/maintenance/propose', allow(PO), wrap(async (req, res) => res.json(await proposeMaintenance(req.params.id))));

// ---------------------------------------------------------------------------
// Companies
// ---------------------------------------------------------------------------
router.get('/companies', allow('admin', PO, 'recruiter'), wrap(async (req, res) => {
  if (req.user.role === 'admin') {
    // Only what is needed to link a new recruiter account to a company.
    const rows = await query("SELECT company_id,company_name,industry,LOWER(SUBSTRING_INDEX(email,'@',-1)) AS email_domain FROM Companies ORDER BY company_name");
    return res.json(rows);
  }
  if (req.user.role === 'recruiter') return res.json((await recruiterScope(req)).companies);
  const { size, offset } = page(req, 25);
  const q = req.query.q ? `WHERE company_name LIKE ? ESCAPE '\\\\' OR industry LIKE ? ESCAPE '\\\\' OR company_id LIKE ? ESCAPE '\\\\'` : '';
  const p = req.query.q ? [like(req.query.q), like(req.query.q), like(req.query.q)] : [];
  const [{ total }] = await query(`SELECT COUNT(*) total FROM Companies ${q}`, p);
  if (req.query.all === '1') return res.json({ rows: await query('SELECT * FROM Companies ORDER BY company_name'), total });
  res.json({ rows: await query(`SELECT * FROM Companies ${q} ORDER BY company_name LIMIT ${size} OFFSET ${offset}`, p), total });
}));
function companyBody(b) {
  if (!b.company_name) throw fail(400, 'Company name is required');
  return [b.company_name, b.contact_person || null, b.email || null, b.phone || null, b.industry || null];
}
router.post('/companies', allow(PO), wrap(async (req, res) => {
  const company_id = newId('C');
  await query('INSERT INTO Companies(company_id,company_name,contact_person,email,phone,industry) VALUES(?,?,?,?,?,?)', [company_id, ...companyBody(req.body)]);
  res.status(201).json({ company_id });
}));
router.put('/companies/:id', allow(PO), wrap(async (req, res) => {
  const [r] = await pool.execute('UPDATE Companies SET company_name=?,contact_person=?,email=?,phone=?,industry=? WHERE company_id=?', [...companyBody(req.body), req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ message: 'Company not found' });
  res.json({ updated: true });
}));

// ---------------------------------------------------------------------------
// Placement drives — Placement Officer manages; Recruiter sees own company's
// ---------------------------------------------------------------------------
router.get('/drives', allow(PO, 'recruiter'), wrap(async (req, res) => {
  const where = [], p = [];
  if (req.user.role === 'recruiter') {
    const { ids } = await recruiterScope(req);
    if (!ids.length) return res.json({ rows: [], total: 0 });
    where.push(`d.company_id IN (${IN(ids.length)})`); p.push(...ids);
  }
  if (req.query.status) { where.push('d.status=?'); p.push(String(req.query.status)); }
  if (req.query.q) { where.push("(c.company_name LIKE ? ESCAPE '\\\\' OR d.job_role LIKE ? ESCAPE '\\\\' OR d.drive_id LIKE ? ESCAPE '\\\\')"); p.push(like(req.query.q), like(req.query.q), like(req.query.q)); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const from = `FROM PlacementDrives d JOIN Companies c ON c.company_id=d.company_id ${w}`;
  const [{ total }] = await query(`SELECT COUNT(*) total ${from}`, p);
  if (req.query.all === '1') return res.json({ rows: await query(`SELECT d.*,c.company_name ${from} ORDER BY d.drive_date DESC`, p), total });
  const { size, offset } = page(req, 25);
  res.json({ rows: await query(`SELECT d.*,c.company_name ${from} ORDER BY d.drive_date DESC,d.drive_id LIMIT ${size} OFFSET ${offset}`, p), total });
}));

function driveBody(b) {
  const { company_id, job_role, drive_date, start_time, end_time, min_cgpa, allowed_departments } = b;
  const status = b.status || 'scheduled';
  if (!company_id || !job_role || !drive_date) throw fail(400, 'Company, job role and drive date are required');
  if (!isDate(drive_date)) throw fail(400, 'Drive date must be a valid date');
  if (!['scheduled', 'completed', 'cancelled'].includes(status)) throw fail(400, 'Status must be scheduled, completed or cancelled');
  const s = start_time ? toTime(start_time) : null, e = end_time ? toTime(end_time) : null;
  if ((start_time && !s) || (end_time && !e)) throw fail(400, 'Times must be valid');
  if (s && e && s >= e) throw fail(400, 'End time must be after start time');
  const cg = min_cgpa === '' || min_cgpa == null ? null : Number(min_cgpa);
  if (cg !== null && !(cg >= 0 && cg <= 10)) throw fail(400, 'Minimum CGPA must be between 0 and 10');
  const depts = allowed_departments ? String(allowed_departments).split(/[,/]/).map((x) => x.trim().toUpperCase()).filter(Boolean).join(',') : null;
  return [company_id, job_role, drive_date, s, e, cg, depts || null, status];
}
router.post('/drives', allow(PO), wrap(async (req, res) => {
  const drive_id = newId('PD');
  await query('INSERT INTO PlacementDrives(drive_id,company_id,job_role,drive_date,start_time,end_time,min_cgpa,allowed_departments,status,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)', [drive_id, ...driveBody(req.body), req.user.user_id]);
  res.status(201).json({ drive_id });
}));
router.put('/drives/:id', allow(PO), wrap(async (req, res) => {
  const [r] = await pool.execute('UPDATE PlacementDrives SET company_id=?,job_role=?,drive_date=?,start_time=?,end_time=?,min_cgpa=?,allowed_departments=?,status=? WHERE drive_id=?', [...driveBody(req.body), req.params.id]);
  if (!r.affectedRows) return res.status(404).json({ message: 'Drive not found' });
  res.json({ updated: true });
}));

// ---------------------------------------------------------------------------
// Students directory — Placement Officer only
// ---------------------------------------------------------------------------
router.get('/students', allow(PO), wrap(async (req, res) => {
  const { size, offset } = page(req, 25);
  const where = [], p = [];
  if (req.query.department) { where.push('s.department=?'); p.push(String(req.query.department)); }
  if (req.query.q) { where.push("(s.student_id LIKE ? ESCAPE '\\\\' OR s.roll_no LIKE ? ESCAPE '\\\\' OR u.name LIKE ? ESCAPE '\\\\')"); p.push(like(req.query.q), like(req.query.q), like(req.query.q)); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const from = `FROM Students s LEFT JOIN Users u ON u.user_id=s.user_id ${w}`;
  const [{ total }] = await query(`SELECT COUNT(*) total ${from}`, p);
  res.json({ rows: await query(`SELECT s.student_id,s.roll_no,s.department,s.year,s.cgpa,u.name,u.email ${from} ORDER BY s.student_id LIMIT ${size} OFFSET ${offset}`, p), total });
}));

// ---------------------------------------------------------------------------
// Bookings
// ---------------------------------------------------------------------------
router.get('/bookings', allow(PO, 'recruiter'), wrap(async (req, res) => {
  const where = [], p = [];
  if (req.user.role === 'recruiter') {
    const { ids } = await recruiterScope(req);
    if (!ids.length) return res.json({ rows: [], total: 0 });
    where.push(`d.company_id IN (${IN(ids.length)})`); p.push(...ids);
  }
  if (req.query.status) { where.push('b.status=?'); p.push(String(req.query.status)); }
  if (req.query.q) {
    where.push("(b.booking_id LIKE ? ESCAPE '\\\\' OR c.company_name LIKE ? ESCAPE '\\\\' OR d.job_role LIKE ? ESCAPE '\\\\' OR r.room_number LIKE ? ESCAPE '\\\\')");
    p.push(like(req.query.q), like(req.query.q), like(req.query.q), like(req.query.q));
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { size, offset } = page(req, 25);
  const [{ total }] = await query(`SELECT COUNT(*) total ${bookingFrom} ${w}`, p);
  // Pending first (they need attention), then the newest interviews.
  const rows = await query(`${bookingSelect} ${w} ORDER BY (b.status='pending') DESC, b.start_time DESC, b.booking_id LIMIT ${size} OFFSET ${offset}`, p);
  res.json({ rows, total });
}));

async function parseBookingRequest(req) {
  const b = req.body || {};
  const date = String(b.booking_date || '');
  const startT = toTime(b.start_time), endT = toTime(b.end_time);
  if (!b.drive_id || !b.room_id || !isDate(date) || !startT || !endT) throw fail(400, 'Drive, room, date, start time and end time are required');
  const windowError = validateBookingWindow(`${date} ${startT}`, `${date} ${endT}`);
  if (windowError) throw fail(400, windowError);
  const expected = Number(b.expected_students), panel = Number(b.panel_size ?? 1);
  if (!Number.isInteger(expected) || expected < 1) throw fail(400, 'Expected students must be a positive whole number');
  if (!Number.isInteger(panel) || panel < 1 || panel > 50) throw fail(400, 'Panel size must be between 1 and 50');
  if (date < todayLocal()) throw fail(400, 'Bookings cannot be made for a past date');

  const [drive] = await query('SELECT * FROM PlacementDrives WHERE drive_id=?', [b.drive_id]);
  if (!drive) throw fail(404, 'Placement drive not found');
  if (req.user.role === 'recruiter') {
    const { ids } = await recruiterScope(req);
    if (!ids.includes(drive.company_id)) throw fail(403, 'You can only request rooms for your own company\'s drives');
  }
  if (drive.status !== 'scheduled') throw fail(409, `This drive is ${drive.status}; rooms can only be booked for scheduled drives`);
  if (String(drive.drive_date).slice(0, 10) !== date) throw fail(400, `This drive takes place on ${String(drive.drive_date).slice(0, 10)}; the booking must be on the same day`);

  const isOfficer = req.user.role === PO;
  let student_ids = [];
  if (isOfficer && Array.isArray(b.student_ids)) student_ids = [...new Set(b.student_ids.map(String))];
  if (student_ids.length > expected) throw fail(400, 'More students listed than the expected student count');
  const priority = isOfficer && ['low', 'medium', 'high'].includes(b.priority) ? b.priority : 'medium';
  return {
    drive_id: drive.drive_id, room_id: String(b.room_id), booking_date: date,
    start: `${date} ${startT}`, end: `${date} ${endT}`, expected_students: expected, panel_size: panel, priority, student_ids,
    allowCascade: b.allow_cascade === true,
  };
}

router.post('/bookings', allow(PO, 'recruiter'), wrap(async (req, res) => {
  const result = await submitBooking(await parseBookingRequest(req), req.user);
  if (!result.ok) {
    return res.status(409).json({
      message: 'This request has conflicts and was not saved.', conflicts: result.issues,
      alternatives: result.alternatives || [], cascade_preview: result.cascade_preview || null,
    });
  }
  res.status(201).json(result);
}));

router.post('/bookings/:id/confirm', allow(PO), wrap(async (req, res) => res.json(await confirmBooking(req.params.id))));
router.post('/bookings/:id/decline', allow(PO), wrap(async (req, res) => res.json(await cancelBooking(req.params.id, { decline: true, actor: req.user.user_id }))));
router.post('/bookings/:id/cancel', allow(PO, 'recruiter'), wrap(async (req, res) => {
  if (req.user.role === 'recruiter') {
    const { ids } = await recruiterScope(req);
    const [b] = await query('SELECT d.company_id FROM Bookings b JOIN PlacementDrives d ON d.drive_id=b.drive_id WHERE b.booking_id=?', [req.params.id]);
    if (!b || !ids.includes(b.company_id)) return res.status(404).json({ message: 'Booking not found' });
  }
  res.json(await cancelBooking(req.params.id, { actor: req.user.user_id }));
}));

router.get('/bookings/:id/students', allow(PO, 'recruiter'), wrap(async (req, res) => {
  if (req.user.role === 'recruiter') {
    const { ids } = await recruiterScope(req);
    const [b] = await query('SELECT d.company_id FROM Bookings b JOIN PlacementDrives d ON d.drive_id=b.drive_id WHERE b.booking_id=?', [req.params.id]);
    if (!b || !ids.includes(b.company_id)) return res.status(404).json({ message: 'Booking not found' });
  }
  res.json(await query(
    'SELECT DISTINCT s.student_id,s.roll_no,s.department,s.cgpa,u.name FROM StudentBookings sb JOIN Students s ON s.student_id=sb.student_id LEFT JOIN Users u ON u.user_id=s.user_id WHERE sb.booking_id=? ORDER BY s.student_id', [req.params.id]));
}));
router.post('/bookings/:id/students', allow(PO), wrap(async (req, res) => {
  const ids = [...new Set((req.body?.student_ids || []).map((x) => String(x).trim()).filter(Boolean))];
  if (!ids.length) return res.status(400).json({ message: 'Provide at least one student ID' });
  res.json(await assignStudents(req.params.id, ids));
}));

// ---------------------------------------------------------------------------
// Conflicts & cascade — Placement Officer only
// ---------------------------------------------------------------------------
router.get('/conflicts', allow(PO), wrap(async (req, res) => {
  const { size, offset } = page(req, 25);
  const types = ['room_clash', 'time_overlap', 'panel_unavailable', 'capacity_conflict', 'room_unavailable'];
  const typeFilter = types.includes(req.query.type) ? req.query.type : null;
  const where = (req.query.view === 'resolved' ? 'WHERE cf.resolved_at IS NOT NULL' : 'WHERE cf.resolved_at IS NULL') + (typeFilter ? ` AND cf.conflict_type='${typeFilter}'` : '');
  const [{ total }] = await query(`SELECT COUNT(*) total FROM Conflicts cf ${where}`);
  const rows = await query(
    `SELECT cf.*,c1.company_name AS company_name,c2.company_name AS other_company_name,
       b1.status AS booking_status,b2.status AS other_status
     FROM Conflicts cf
     LEFT JOIN Bookings b1 ON b1.booking_id=cf.booking_id LEFT JOIN PlacementDrives d1 ON d1.drive_id=b1.drive_id LEFT JOIN Companies c1 ON c1.company_id=d1.company_id
     LEFT JOIN Bookings b2 ON b2.booking_id=cf.conflicting_booking_id LEFT JOIN PlacementDrives d2 ON d2.drive_id=b2.drive_id LEFT JOIN Companies c2 ON c2.company_id=d2.company_id
     ${where} ORDER BY cf.detected_at DESC,cf.conflict_id LIMIT ${size} OFFSET ${offset}`);
  res.json({ rows, total });
}));
router.post('/conflicts/scan', allow(PO), wrap(async (req, res) => res.json(await scanRoomClashes())));

const CASCADE_SELECT = `SELECT ca.*,b.start_time,b.end_time,b.expected_students,b.status AS affected_status,b.room_id AS current_room_id,c.company_name,d.job_role,
       ro.building AS old_building,ro.room_number AS old_room_number,rn.building AS new_building,rn.room_number AS new_room_number,rn.capacity AS new_capacity,
       t.status AS trigger_status,tc.company_name AS trigger_company,td.job_role AS trigger_role,t.start_time AS trigger_start,t.end_time AS trigger_end,
       tr.building AS trigger_building,tr.room_number AS trigger_room_number
     FROM CascadeActions ca
     JOIN Bookings b ON b.booking_id=ca.affected_booking_id JOIN PlacementDrives d ON d.drive_id=b.drive_id JOIN Companies c ON c.company_id=d.company_id
     LEFT JOIN Rooms ro ON ro.room_id=ca.old_room_id LEFT JOIN Rooms rn ON rn.room_id=ca.new_room_id
     LEFT JOIN Bookings t ON t.booking_id=ca.trigger_booking_id LEFT JOIN PlacementDrives td ON td.drive_id=t.drive_id LEFT JOIN Companies tc ON tc.company_id=td.company_id LEFT JOIN Rooms tr ON tr.room_id=t.room_id`;
const OPEN_IN = OPEN_PROPOSAL.map((x) => `'${x}'`).join(',');

// Open proposals = every 'proposed' (engine) and 'pending' (dataset) row, all four action types.
// Paged by proposal group; each group carries advisory problems so stale dataset rows are visible up front.
router.get('/cascades', allow(PO), wrap(async (req, res) => {
  const { size, offset } = page(req, 10);
  if (req.query.view === 'history') {
    const [{ total }] = await query(`SELECT COUNT(*) total FROM CascadeActions WHERE status NOT IN (${OPEN_IN})`);
    const rows = await query(`${CASCADE_SELECT} WHERE ca.status NOT IN (${OPEN_IN}) ORDER BY ca.created_at DESC,ca.cascade_id LIMIT ${size} OFFSET ${offset}`);
    return res.json({ rows, total, issues: {} });
  }
  const [{ total }] = await query(`SELECT COUNT(DISTINCT trigger_booking_id) total FROM CascadeActions WHERE status IN (${OPEN_IN})`);
  const groups = await query(
    `SELECT trigger_booking_id FROM CascadeActions WHERE status IN (${OPEN_IN}) GROUP BY trigger_booking_id ORDER BY MAX(created_at) DESC,trigger_booking_id LIMIT ${size} OFFSET ${offset}`);
  if (!groups.length) return res.json({ rows: [], total, issues: {} });
  const ids = groups.map((g) => g.trigger_booking_id);
  const rows = await query(`${CASCADE_SELECT} WHERE ca.status IN (${OPEN_IN}) AND ca.trigger_booking_id IN (${IN(ids.length)}) ORDER BY ca.created_at DESC,ca.trigger_booking_id,ca.cascade_id`, ids);
  const issues = {};
  for (const id of ids) {
    const acts = rows.filter((r) => r.trigger_booking_id === id);
    const { issues: found } = await assessGroup(id, acts, {});
    for (const i of found) (issues[i.cascade_id || `group:${id}`] ||= []).push({ message: i.message, needs_override: !!i.needs_override, obsolete: !!i.obsolete });
  }
  res.json({ rows, total, issues });
}));
router.post('/bookings/:id/analyze', allow(PO), wrap(async (req, res) => res.json(await analyzeBooking(req.params.id))));
router.post('/cascades/:id/approve', allow(PO), wrap(async (req, res) => {
  const result = await approveCascadeGroup(await proposalGroupOf(req.params.id), req.user.user_id, req.body?.overrides);
  res.json({ message: result.modified_count ? `Modified and approved: ${result.applied_count} booking(s) updated` : `Approved: ${result.applied_count} booking(s) updated`, ...result });
}));
// Dry run: would this approval (with these overrides) succeed? Changes nothing.
router.post('/cascades/:id/check', allow(PO), wrap(async (req, res) => {
  res.json(await checkCascadeGroup(await proposalGroupOf(req.params.id), req.body?.overrides));
}));
router.post('/cascades/:id/reject', allow(PO), wrap(async (req, res) => {
  const result = await rejectCascadeGroup(await proposalGroupOf(req.params.id), req.user.user_id);
  res.json({ message: 'Proposal rejected. Existing bookings were not changed.', ...result });
}));

// ---------------------------------------------------------------------------
// Student self-service — a student only ever receives their own data
// ---------------------------------------------------------------------------
async function myStudent(req) {
  const [s] = await query(
    'SELECT s.*,u.name,u.email,u.phone FROM Students s JOIN Users u ON u.user_id=s.user_id WHERE s.user_id=?', [req.user.user_id]);
  if (!s) throw fail(404, 'No student profile is linked to this account');
  return s;
}
router.get('/my/profile', allow('student'), wrap(async (req, res) => {
  const s = await myStudent(req);
  res.json({ student_id: s.student_id, name: s.name, email: s.email, phone: s.phone, roll_no: s.roll_no, department: s.department, year: s.year, cgpa: s.cgpa });
}));
router.get('/my/schedule', allow('student'), wrap(async (req, res) => {
  const s = await myStudent(req);
  const rows = await query(
    `SELECT b.booking_id,b.start_time,b.end_time,b.status,r.building,r.room_number,r.floor,d.job_role,c.company_name
     FROM Bookings b JOIN Rooms r ON r.room_id=b.room_id JOIN PlacementDrives d ON d.drive_id=b.drive_id JOIN Companies c ON c.company_id=d.company_id
     WHERE EXISTS (SELECT 1 FROM StudentBookings sb WHERE sb.booking_id=b.booking_id AND sb.student_id=?) AND b.status IN ('confirmed','pending','completed','cancelled')
     ORDER BY b.start_time`, [s.student_id]);
  res.json({ bookings: rows, now: nowLocal() });
}));
router.get('/my/drives', allow('student'), wrap(async (req, res) => {
  const s = await myStudent(req);
  const drives = await query(
    `SELECT d.drive_id,d.job_role,d.drive_date,d.start_time,d.end_time,d.min_cgpa,d.allowed_departments,c.company_name,c.industry
     FROM PlacementDrives d JOIN Companies c ON c.company_id=d.company_id WHERE d.status='scheduled' AND d.drive_date>=? ORDER BY d.drive_date,d.drive_id`, [todayLocal()]);
  const eligible = [], other = [];
  for (const d of drives) {
    const r = checkEligibility(s, d);
    (r.eligible ? eligible : other).push(r.eligible ? d : { ...d, reasons: r.reasons });
  }
  res.json({ eligible, other });
}));

// ---------------------------------------------------------------------------
// Notifications — derived from existing records (no extra table)
// ---------------------------------------------------------------------------
const place = (b, r) => r || b || 'unassigned'; // room numbers already include the building letter
router.get('/notifications', allow('recruiter', 'student'), wrap(async (req, res) => {
  const out = [];
  if (req.user.role === 'student') {
    const s = await myStudent(req);
    const moves = await query(
      `SELECT DISTINCT ca.cascade_id,ca.created_at,ca.action_type,b.start_time,b.end_time,c.company_name,
         ro.building AS ob,ro.room_number AS orn,rn.building AS nb,rn.room_number AS nrn
       FROM CascadeActions ca JOIN Bookings b ON b.booking_id=ca.affected_booking_id JOIN PlacementDrives d ON d.drive_id=b.drive_id JOIN Companies c ON c.company_id=d.company_id
       LEFT JOIN Rooms ro ON ro.room_id=ca.old_room_id LEFT JOIN Rooms rn ON rn.room_id=ca.new_room_id
       WHERE ca.status='applied' AND ca.action_type IN ('room_changed','room_reassigned','time_shifted','capacity_adjusted') AND EXISTS (SELECT 1 FROM StudentBookings sb WHERE sb.booking_id=b.booking_id AND sb.student_id=?)
       ORDER BY ca.created_at DESC LIMIT 15`, [s.student_id]);
    for (const m of moves) out.push({ kind: 'room_changed', at: m.created_at, message: `Your ${m.company_name} interview is now on ${String(m.start_time).slice(0, 16)} in room ${place(m.nb, m.nrn)}${m.action_type === 'time_shifted' ? ' (time changed)' : ''}.` });
    const cancelled = await query(
      `SELECT b.booking_id,b.start_time,c.company_name FROM Bookings b JOIN PlacementDrives d ON d.drive_id=b.drive_id JOIN Companies c ON c.company_id=d.company_id
       WHERE b.status='cancelled' AND b.start_time>=? AND EXISTS (SELECT 1 FROM StudentBookings sb WHERE sb.booking_id=b.booking_id AND sb.student_id=?) ORDER BY b.start_time LIMIT 10`, [nowLocal(), s.student_id]);
    for (const b of cancelled) out.push({ kind: 'cancelled', at: b.start_time, message: `Your ${b.company_name} interview on ${String(b.start_time).slice(0, 16)} was cancelled.` });
  } else {
    const { ids } = await recruiterScope(req);
    if (ids.length) {
      const m = IN(ids.length);
      const conflicts = await query(
        `SELECT cf.detected_at,b.booking_id,c.company_name,b.start_time FROM Conflicts cf
         JOIN Bookings b ON b.booking_id=cf.booking_id OR b.booking_id=cf.conflicting_booking_id JOIN PlacementDrives d ON d.drive_id=b.drive_id JOIN Companies c ON c.company_id=d.company_id
         WHERE cf.resolved_at IS NULL AND d.company_id IN (${m}) ORDER BY cf.detected_at DESC LIMIT 15`, ids);
      for (const x of conflicts) out.push({ kind: 'conflict', at: x.detected_at, message: `Booking ${x.booking_id} (${String(x.start_time).slice(0, 16)}) overlaps another booking in the same room. The Placement Officer is resolving it.` });
      const moves = await query(
        `SELECT ca.created_at,ca.status,b.booking_id,b.start_time,rn.building AS nb,rn.room_number AS nrn,ro.building AS ob,ro.room_number AS orn
         FROM CascadeActions ca JOIN Bookings b ON b.booking_id=ca.affected_booking_id JOIN PlacementDrives d ON d.drive_id=b.drive_id
         LEFT JOIN Rooms ro ON ro.room_id=ca.old_room_id LEFT JOIN Rooms rn ON rn.room_id=ca.new_room_id
         WHERE ca.action_type IN ('room_changed','room_reassigned','time_shifted','capacity_adjusted') AND ca.status IN ('proposed','pending','applied') AND d.company_id IN (${m}) ORDER BY ca.created_at DESC LIMIT 15`, ids);
      for (const x of moves) {
        out.push({ kind: x.status === 'applied' ? 'room_changed' : 'proposal', at: x.created_at,
          message: x.status === 'applied'
            ? `Booking ${x.booking_id} was updated: now in room ${place(x.nb, x.nrn)} at ${String(x.start_time).slice(0, 16)} (was room ${place(x.ob, x.orn)}).`
            : `Booking ${x.booking_id} may change to room ${place(x.nb, x.nrn)}; awaiting Placement Officer approval.` });
      }
    }
  }
  out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  res.json(out.slice(0, 20));
}));

// ---------------------------------------------------------------------------
// Reports — Placement Officer only
// ---------------------------------------------------------------------------
router.get('/reports/summary', allow(PO), wrap(async (req, res) => {
  res.json({
    bookingStatuses: await query('SELECT status,COUNT(*) count FROM Bookings GROUP BY status ORDER BY count DESC'),
    conflictTypes: await query('SELECT conflict_type,COUNT(*) count FROM Conflicts GROUP BY conflict_type ORDER BY count DESC'),
    cascadeStatuses: await query('SELECT status,COUNT(*) count FROM CascadeActions GROUP BY status ORDER BY count DESC'),
  });
}));
router.get('/reports/export/:entity', allow(PO), wrap(async (req, res) => {
  const sql = {
    bookings: 'SELECT booking_id,drive_id,room_id,booking_date,start_time,end_time,expected_students,panel_size,status,priority,booked_by FROM Bookings ORDER BY booking_date DESC,booking_id',
    conflicts: 'SELECT conflict_id,booking_id,conflicting_booking_id,student_id,conflict_type,description,detected_at,resolved_at,resolution FROM Conflicts ORDER BY detected_at DESC',
    cascades: 'SELECT cascade_id,trigger_booking_id,affected_booking_id,action_type,old_room_id,new_room_id,old_start_time,new_start_time,status,created_at FROM CascadeActions ORDER BY created_at DESC',
  }[req.params.entity];
  if (!sql) return res.status(400).json({ message: 'Export type must be bookings, conflicts or cascades' });
  const rows = await query(sql);
  const cols = rows.length ? Object.keys(rows[0]) : [];
  // Prefix cells that start with = + - @ so spreadsheet apps cannot treat them as formulas.
  const esc = (v) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = `'${s}`; return `"${s.replaceAll('"', '""')}"`; };
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename=${req.params.entity}-report.csv`);
  res.send([cols.map(esc).join(','), ...rows.map((r) => cols.map((k) => esc(r[k])).join(','))].join('\r\n'));
}));

export default router;
