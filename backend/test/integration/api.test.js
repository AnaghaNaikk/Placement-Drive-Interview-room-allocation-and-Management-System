// Integration tests: real Express app + real SQL database (*_test only).
//   RUN_DB_TESTS=1 DB_NAME=placement_scheduler_test npm run test:integration
import test, { before, beforeEach, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { boot, body, DAY, PASSWORD } from '../helpers/app.js';

const run = process.env.RUN_DB_TESTS === '1';
const suite = run ? describe : describe.skip;
let t; // { as, api, pool, close }
const ids = (rows, key) => rows.map((r) => r[key]).sort();
const q = async (sql, p = []) => (await t.pool.query(sql, p))[0];
const bookingRoom = async (id) => (await q('SELECT room_id,status FROM Bookings WHERE booking_id=?', [id]))[0];

before(async () => { if (run) t = await boot(); });
after(async () => { if (t) await t.close(); });

suite('E4 · authentication', () => {
  test('login by e-mail (case-insensitive) and by user id', async () => {
    assert.equal((await t.api(null, 'POST', '/auth/login', { email: 'PAT@college.edu', password: PASSWORD })).status, 200);
    const r = await t.api(null, 'POST', '/auth/login', { email: 'UPO1', password: PASSWORD });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.role, 'placement_officer');
    assert.equal(r.body.user.password_hash, undefined);
  });
  test('wrong password, unknown user → identical 401 (no account enumeration)', async () => {
    const a = await t.api(null, 'POST', '/auth/login', { email: 'UPO1', password: 'nope' });
    const b = await t.api(null, 'POST', '/auth/login', { email: 'ghost@x.com', password: 'nope' });
    assert.deepEqual([a.status, b.status], [401, 401]);
    assert.equal(a.body.message, b.body.message);
  });
  test('missing / garbage token → 401', async () => {
    assert.equal((await t.api(null, 'GET', '/dashboard')).status, 401);
    const r = await fetch(`${t.base}/dashboard`, { headers: { authorization: 'Bearer not.a.jwt' } });
    assert.equal(r.status, 401);
  });
  test('role change takes effect immediately (token is not trusted for role)', async () => {
    await q("INSERT INTO Users(user_id,name,email,password_hash,role) SELECT 'UTMP','Tmp','tmp@acme.com',password_hash,'placement_officer' FROM Users WHERE user_id='UPO1'");
    const login = await t.api(null, 'POST', '/auth/login', { email: 'UTMP', password: PASSWORD });
    const token = login.body.token;
    const get = (path) => fetch(t.base + path, { headers: { authorization: `Bearer ${token}` } });
    assert.equal((await get('/students')).status, 200);
    await q("UPDATE Users SET role='student' WHERE user_id='UTMP'");
    assert.equal((await get('/students')).status, 403);
    await q("DELETE FROM Users WHERE user_id='UTMP'");
    assert.equal((await get('/students')).status, 401);
  });
  test('malformed JSON → 400, not 500', async () => {
    const r = await fetch(`${t.base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
    assert.equal(r.status, 400);
  });
  test('users can change their own password (and must know the current one)', async () => {
    assert.equal((await t.as('st3', 'POST', '/auth/password', { current_password: 'wrong', new_password: 'Newpass123' })).status, 403);
    assert.equal((await t.as('st3', 'POST', '/auth/password', { current_password: PASSWORD, new_password: 'short' })).status, 400);
    assert.equal((await t.as('st3', 'POST', '/auth/password', { current_password: PASSWORD, new_password: 'Newpass123' })).status, 200);
    assert.equal((await t.api(null, 'POST', '/auth/login', { email: 'UST3', password: 'Newpass123' })).status, 200);
    await t.as('st3', 'POST', '/auth/password', { current_password: 'Newpass123', new_password: PASSWORD });
  });
});

suite('E4 · role permission matrix (server-side)', () => {
  // [method, url, body, roles that must be allowed]
  const M = [
    ['GET', '/dashboard', undefined, ['admin', 'po', 'rec1', 'st1']],
    ['GET', '/users', undefined, ['admin']],
    ['GET', '/rooms', undefined, ['po', 'rec1']],
    ['GET', '/companies', undefined, ['admin', 'po', 'rec1']],
    ['GET', '/drives', undefined, ['po', 'rec1']],
    ['GET', '/students', undefined, ['po']],
    ['GET', '/bookings', undefined, ['po', 'rec1']],
    ['GET', '/conflicts', undefined, ['po']],
    ['GET', '/cascades', undefined, ['po']],
    ['GET', '/reports/summary', undefined, ['po']],
    ['GET', '/reports/export/bookings', undefined, ['po']],
    ['GET', '/my/schedule', undefined, ['st1']],
    ['GET', '/my/drives', undefined, ['st1']],
    ['GET', '/my/profile', undefined, ['st1']],
    ['GET', '/notifications', undefined, ['rec1', 'st1']],
    ['POST', '/users', {}, ['admin']],
    ['POST', '/rooms', {}, ['po']],
    ['POST', '/companies', {}, ['po']],
    ['POST', '/drives', {}, ['po']],
    ['POST', '/bookings', {}, ['po', 'rec1']],
    ['POST', '/bookings/NOPE/confirm', {}, ['po']],
    ['POST', '/bookings/NOPE/decline', {}, ['po']],
    ['POST', '/bookings/NOPE/cancel', {}, ['po', 'rec1']],
    ['POST', '/bookings/NOPE/students', { student_ids: ['S1'] }, ['po']],
    ['POST', '/bookings/NOPE/analyze', {}, ['po']],
    ['POST', '/cascades/NOPE/approve', {}, ['po']],
    ['POST', '/cascades/NOPE/reject', {}, ['po']],
    ['POST', '/cascades/NOPE/check', {}, ['po']],
    ['POST', '/rooms/R1/maintenance/propose', {}, ['po']],
    ['POST', '/conflicts/scan', {}, ['po']],
  ];
  const who = ['admin', 'po', 'rec1', 'st1'];
  for (const [method, url, b, allowed] of M) {
    test(`${method} ${url}`, async () => {
      for (const w of who) {
        const r = await t.as(w, method, url, b);
        if (allowed.includes(w)) assert.notEqual(r.status, 403, `${w} must be allowed (got ${r.status})`);
        else assert.equal(r.status, 403, `${w} must be refused (got ${r.status})`);
      }
    });
  }
  test('Admin cannot approve cascades or touch bookings; Placement Officer is the only approver', async () => {
    for (const w of ['admin', 'rec1', 'st1']) {
      assert.equal((await t.as(w, 'POST', '/cascades/ANY/approve')).status, 403);
      assert.equal((await t.as(w, 'POST', '/cascades/ANY/reject')).status, 403);
    }
  });
});

suite('E4 · data isolation between roles', () => {
  test('recruiter sees only their own company (and nothing when unlinked)', async () => {
    const drives = (await t.as('rec1', 'GET', '/drives?all=1')).body.rows;
    assert.deepEqual(ids(drives, 'drive_id'), ['D1', 'D3', 'D4', 'D5']);
    assert.deepEqual(ids((await t.as('rec2', 'GET', '/drives?all=1')).body.rows, 'drive_id'), ['D2']);
    assert.deepEqual((await t.as('rec1', 'GET', '/companies')).body.map((c) => c.company_id), ['C1']);
    assert.equal((await t.as('rec0', 'GET', '/drives')).body.total, 0);
    assert.equal((await t.as('rec0', 'GET', '/bookings')).body.total, 0);
    assert.equal((await t.as('rec0', 'GET', '/dashboard')).body.companies.length, 0);
  });
  test('recruiter cannot request, view, cancel or list students of another company', async () => {
    const mine = await t.as('po', 'POST', '/bookings', body({ drive_id: 'D2', room_id: 'R2', start_time: '14:00', end_time: '15:00' }));
    assert.equal(mine.status, 201);
    const other = mine.body.booking_id;
    assert.equal((await t.as('rec1', 'POST', '/bookings', body({ drive_id: 'D2', room_id: 'R3', start_time: '12:00', end_time: '13:00' }))).status, 403);
    assert.ok(!(await t.as('rec1', 'GET', '/bookings?pageSize=100')).body.rows.some((b) => b.booking_id === other));
    assert.equal((await t.as('rec1', 'POST', `/bookings/${other}/cancel`)).status, 404);
    assert.equal((await t.as('rec1', 'GET', `/bookings/${other}/students`)).status, 404);
    assert.equal((await t.as('rec2', 'GET', '/bookings?pageSize=100')).body.rows.some((b) => b.booking_id === other), true);
  });
  test('student gets only own data, with no internal/booker fields', async () => {
    const r = await t.as('st1', 'GET', '/my/schedule');
    for (const row of r.body.bookings) assert.deepEqual(Object.keys(row).sort(), ['booking_id', 'building', 'company_name', 'end_time', 'floor', 'job_role', 'room_number', 'start_time', 'status']);
    const p = (await t.as('st1', 'GET', '/my/profile')).body;
    assert.equal(p.student_id, 'S1');
    assert.equal(p.password_hash, undefined);
    assert.equal(JSON.stringify((await t.as('st1', 'GET', '/my/drives')).body).includes('contact'), false);
  });
  test('student eligibility: CGPA floor, department, scheduled & upcoming only', async () => {
    const s1 = (await t.as('st1', 'GET', '/my/drives')).body;
    assert.deepEqual(ids(s1.eligible, 'drive_id'), ['D1', 'D2', 'D5']);
    assert.deepEqual(ids(s1.other, 'drive_id'), ['D3']); // CGPA 9.0 required
    const s3 = (await t.as('st3', 'GET', '/my/drives')).body;
    assert.deepEqual(ids(s3.eligible, 'drive_id'), ['D5']); // ECE, CGPA 5.5
    assert.ok(![...s3.eligible, ...s3.other].some((d) => d.drive_id === 'D4'), 'cancelled drive must never be shown');
    assert.ok(s3.other.every((d) => d.reasons.length > 0));
  });
  test('admin sees system counts, never booking detail; company list is minimal', async () => {
    const d = (await t.as('admin', 'GET', '/dashboard')).body;
    assert.equal(d.role, 'admin');
    assert.ok(d.users >= 8 && Array.isArray(d.byRole));
    const c = (await t.as('admin', 'GET', '/companies')).body;
    assert.deepEqual(Object.keys(c[0]).sort(), ['company_id', 'company_name', 'email_domain', 'industry']);
  });
  test('dashboards expose only role-relevant numbers', async () => {
    assert.equal((await t.as('st1', 'GET', '/dashboard')).body.openConflicts, undefined);
    assert.equal((await t.as('rec1', 'GET', '/dashboard')).body.users, undefined);
    assert.equal((await t.as('po', 'GET', '/dashboard')).body.users, undefined);
  });
  test('SQL-injection style search strings are treated as text; pageSize is clamped', async () => {
    const r = await t.as('po', 'GET', `/bookings?q=${encodeURIComponent("' OR 1=1 --")}&pageSize=999999`);
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 0);
    assert.equal((await t.as('po', 'GET', '/students?pageSize=-5&page=abc')).status, 200);
  });
  test('CSV export neutralises spreadsheet formulas', async () => {
    await q("INSERT INTO Conflicts(conflict_id,booking_id,conflicting_booking_id,conflict_type,description,detected_at) VALUES('CFX',NULL,NULL,'room_clash','=HYPERLINK(\"x\")','2099-01-01 00:00:00')");
    const r = await t.as('po', 'GET', '/reports/export/conflicts');
    assert.match(r.text, /"'=HYPERLINK/);
    await q("DELETE FROM Conflicts WHERE conflict_id='CFX'");
  });
});

suite('E4 · admin user management', () => {
  test('recruiter needs a company and an e-mail on that company\'s domain', async () => {
    const base = { name: 'New Rec', email: 'new@acme.com', password: 'Password123', role: 'recruiter' };
    assert.equal((await t.as('admin', 'POST', '/users', base)).status, 400); // no company
    assert.equal((await t.as('admin', 'POST', '/users', { ...base, company_id: 'C2' })).status, 400); // wrong domain
    const ok = await t.as('admin', 'POST', '/users', { ...base, company_id: 'C1' });
    assert.equal(ok.status, 201);
    const login = await t.api(null, 'POST', '/auth/login', { email: ok.body.user_id, password: 'Password123' });
    assert.equal(login.status, 200);
    const scope = (await t.api(login.body.user.user_id, 'GET', '/drives?all=1')); // not registered alias → no auth
    assert.equal(scope.status, 401);
  });
  test('student accounts cannot be created or converted; self-role change is refused', async () => {
    assert.equal((await t.as('admin', 'POST', '/users', { name: 'X', email: 'x@y.com', password: 'Password123', role: 'student' })).status, 400);
    assert.equal((await t.as('admin', 'PATCH', '/users/UST1/role', { role: 'admin' })).status, 409);
    assert.equal((await t.as('admin', 'PATCH', '/users/UADM/role', { role: 'student' })).status, 409);
    assert.equal((await t.as('admin', 'PATCH', '/users/UREC0/role', { role: 'bogus' })).status, 400);
  });
  test('role change and password reset work; list supports search + role filter + paging', async () => {
    assert.equal((await t.as('admin', 'PATCH', '/users/UREC0/role', { role: 'placement_officer' })).status, 200);
    assert.equal((await t.as('po', 'GET', '/students')).status, 200);
    assert.equal((await t.as('admin', 'PATCH', '/users/UREC0/role', { role: 'recruiter' })).status, 200);
    assert.equal((await t.as('admin', 'POST', '/users/UREC0/reset-password', { password: 'short' })).status, 400);
    assert.equal((await t.as('admin', 'POST', '/users/UREC0/reset-password', { password: 'Reset12345' })).status, 200);
    assert.equal((await t.api(null, 'POST', '/auth/login', { email: 'UREC0', password: 'Reset12345' })).status, 200);
    const list = (await t.as('admin', 'GET', '/users?role=student&q=sam&pageSize=2')).body;
    assert.equal(list.total, 1);
    assert.equal(list.rows[0].password_hash, undefined);
  });
});

// ---------------------------------------------------------------------------------------------
// Helpers for the stateful suites below: every test starts from an empty booking calendar.
// ---------------------------------------------------------------------------------------------
const wipe = async () => { for (const tb of ['CascadeActions', 'Conflicts', 'StudentBookings', 'Bookings']) await q(`DELETE FROM ${tb}`); };
const ins = (id, drive, room, from, to, { exp = 10, status = 'confirmed', priority = 'medium', day = DAY } = {}) =>
  q('INSERT INTO Bookings(booking_id,drive_id,room_id,booking_date,start_time,end_time,expected_students,panel_size,status,priority,booked_by) VALUES(?,?,?,?,?,?,?,1,?,?,?)',
    [id, drive, room, day, `${day} ${from}:00`, `${day} ${to}:00`, exp, status, priority, 'UPO1']);
const insAction = (id, trigger, affected, type, oldRoom, newRoom, oldStart, newStart, status = 'pending') =>
  q('INSERT INTO CascadeActions(cascade_id,trigger_booking_id,affected_booking_id,action_type,old_room_id,new_room_id,old_start_time,new_start_time,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    [id, trigger, affected, type, oldRoom, newRoom, oldStart, newStart, status, `${DAY} 00:00:00`]);
const list = async () => (await t.as('po', 'GET', '/cascades?pageSize=50')).body;
const actionRow = async (cascadeId) => (await q('SELECT * FROM CascadeActions WHERE cascade_id=?', [cascadeId]))[0];
const approve = (id, overrides) => t.as('po', 'POST', `/cascades/${id}/approve`, overrides ? { overrides } : {});

suite('E4 + E1 + E2 · booking rules', () => {
  beforeEach(wipe);
  test('officer bookings confirm immediately; recruiter requests wait as pending', async () => {
    const po = await t.as('po', 'POST', '/bookings', body({ start_time: '08:00', end_time: '09:00' }));
    assert.deepEqual([po.status, po.body.status], [201, 'confirmed']);
    const rec = await t.as('rec1', 'POST', '/bookings', body({ drive_id: 'D5', room_id: 'R2', start_time: '08:00', end_time: '09:00' }));
    assert.deepEqual([rec.status, rec.body.status], [201, 'pending']);
    const mine = (await t.as('rec1', 'GET', '/bookings?q=A102')).body.rows.find((b) => b.booking_id === rec.body.booking_id);
    assert.equal(mine.status, 'pending');
    assert.equal((await t.as('rec1', 'POST', `/bookings/${rec.body.booking_id}/confirm`)).status, 403);
    assert.equal((await t.as('po', 'POST', `/bookings/${rec.body.booking_id}/confirm`)).body.status, 'confirmed');
    assert.equal((await t.as('po', 'POST', `/bookings/${rec.body.booking_id}/confirm`)).status, 409);
  });
  test('officer can decline a pending request; declined slot becomes free', async () => {
    const mk = () => t.as('rec1', 'POST', '/bookings', body({ room_id: 'R1', start_time: '09:00', end_time: '10:00', expected_students: 5, drive_id: 'D5' }));
    const r = await mk();
    assert.equal((await t.as('po', 'POST', `/bookings/${r.body.booking_id}/decline`)).body.status, 'cancelled');
    assert.equal((await mk()).status, 201);
  });
  test('input validation', async () => {
    const post = (o) => t.as('po', 'POST', '/bookings', body(o));
    assert.equal((await post({ booking_date: '2020-01-01' })).status, 400);
    assert.equal((await post({ start_time: '11:00', end_time: '10:00' })).status, 400);
    assert.equal((await post({ start_time: '11:00', end_time: '11:00' })).status, 400);
    assert.equal((await post({ start_time: 'abc' })).status, 400);
    assert.equal((await post({ expected_students: 0 })).status, 400);
    assert.equal((await post({ expected_students: 'x' })).status, 400);
    assert.equal((await post({ panel_size: 0 })).status, 400);
    assert.equal((await post({ booking_date: '2099-01-11' })).status, 400);
    assert.equal((await post({ drive_id: 'D4', booking_date: '2099-01-12' })).status, 409);
    assert.equal((await post({ drive_id: 'NOPE' })).status, 404);
    assert.equal((await post({ room_id: 'NOPE' })).status, 404);
    assert.equal((await post({ student_ids: ['S1', 'S2'], expected_students: 1 })).status, 400);
  });
  test('guardrails: campus hours 08:00–20:00 and midnight → HTTP 400 with a clear message', async () => {
    const post = (o) => t.as('po', 'POST', '/bookings', body(o));
    for (const [s, e, re] of [['07:00', '08:00', /08:00/], ['06:00', '07:00', /08:00/], ['19:30', '20:30', /20:00/], ['21:00', '22:30', /20:00/], ['23:00', '00:00', /./], ['23:00', '24:00', /./]]) {
      const r = await post({ start_time: s, end_time: e });
      assert.equal(r.status, 400, `${s}-${e}`);
      assert.match(r.body.message, re);
    }
    assert.equal((await post({ start_time: '08:00', end_time: '20:00', room_id: 'R2', expected_students: 5 })).status, 201); // edges are allowed
    assert.equal((await q('SELECT COUNT(*) n FROM Bookings'))[0].n, 1, 'rejected requests save nothing');
  });
  test('guardrails: 15-minute room turnover buffer between consecutive bookings (HTTP 400)', async () => {
    assert.equal((await t.as('po', 'POST', '/bookings', body({ room_id: 'R3', start_time: '10:00', end_time: '11:00' }))).status, 201);
    const after = await t.as('po', 'POST', '/bookings', body({ drive_id: 'D5', room_id: 'R3', start_time: '11:10', end_time: '12:00' }));
    assert.equal(after.status, 400);
    assert.match(after.body.message, /15-minute turnover.*11:15/);
    const before = await t.as('po', 'POST', '/bookings', body({ drive_id: 'D5', room_id: 'R3', start_time: '09:00', end_time: '09:50' }));
    assert.equal(before.status, 400);
    assert.match(before.body.message, /latest end is 09:45/);
    assert.equal((await t.as('po', 'POST', '/bookings', body({ drive_id: 'D5', room_id: 'R3', start_time: '11:15', end_time: '12:00' }))).status, 201);
    assert.equal((await t.as('po', 'POST', '/bookings', body({ drive_id: 'D2', room_id: 'R3', start_time: '09:00', end_time: '09:45' }))).status, 201);
    assert.equal((await t.as('po', 'POST', '/bookings', body({ drive_id: 'D1', room_id: 'R2', start_time: '11:00', end_time: '12:00', expected_students: 5 }))).status, 201, 'buffer is per room');
  });
  test('capacity and maintenance are hard conflicts with clear reasons', async () => {
    const cap = await t.as('po', 'POST', '/bookings', body({ room_id: 'R4', expected_students: 6, start_time: '15:00', end_time: '16:00' }));
    assert.equal(cap.status, 409);
    assert.ok(cap.body.conflicts.some((c) => c.type === 'capacity_conflict'));
    assert.ok(cap.body.alternatives.length > 0);
    const mnt = await t.as('po', 'POST', '/bookings', body({ room_id: 'RM', start_time: '15:00', end_time: '16:00' }));
    assert.ok(mnt.body.conflicts.some((c) => c.type === 'room_unavailable'));
  });
  test('room overlap is detected; a slot after the buffer is allowed; cancelled bookings do not block', async () => {
    const first = await t.as('po', 'POST', '/bookings', body({ room_id: 'R3', start_time: '16:00', end_time: '17:00', expected_students: 8 }));
    assert.equal(first.status, 201);
    const clash = await t.as('po', 'POST', '/bookings', body({ drive_id: 'D5', room_id: 'R3', start_time: '16:30', end_time: '17:30', expected_students: 8 }));
    assert.equal(clash.status, 409);
    assert.ok(clash.body.conflicts.some((c) => c.type === 'room_clash' && c.conflicting_booking_id === first.body.booking_id));
    assert.equal(clash.body.cascade_preview.feasible, true);
    assert.equal((await q('SELECT COUNT(*) n FROM Bookings WHERE start_time=?', [`${DAY} 16:30:00`]))[0].n, 0);
    assert.equal((await t.as('po', 'POST', '/bookings', body({ drive_id: 'D5', room_id: 'R3', start_time: '17:15', end_time: '18:15', expected_students: 8 }))).status, 201);
    await t.as('po', 'POST', `/bookings/${first.body.booking_id}/cancel`);
    assert.equal((await t.as('po', 'POST', '/bookings', body({ drive_id: 'D5', room_id: 'R3', start_time: '16:00', end_time: '17:00', expected_students: 8 }))).status, 201);
  });
  test('the same drive\'s interview panel cannot be in two rooms at once', async () => {
    assert.equal((await t.as('po', 'POST', '/bookings', body({ drive_id: 'D3', booking_date: '2099-01-11', room_id: 'R2', start_time: '09:00', end_time: '10:00' }))).status, 201);
    const r = await t.as('po', 'POST', '/bookings', body({ drive_id: 'D3', booking_date: '2099-01-11', room_id: 'R3', start_time: '09:30', end_time: '10:30' }));
    assert.equal(r.status, 409);
    assert.ok(r.body.conflicts.some((c) => c.type === 'panel_unavailable'));
  });
  test('a student cannot be in two interviews at the same time; assigned students see the interview', async () => {
    const a = await t.as('po', 'POST', '/bookings', body({ drive_id: 'D5', room_id: 'R2', start_time: '18:00', end_time: '19:00', student_ids: ['S1'] }));
    assert.equal(a.status, 201);
    const b = await t.as('po', 'POST', '/bookings', body({ drive_id: 'D2', room_id: 'R3', start_time: '18:30', end_time: '19:30', student_ids: ['S1'] }));
    assert.equal(b.status, 409);
    assert.ok(b.body.conflicts.some((c) => c.type === 'time_overlap' && c.student_id === 'S1'));
    const c = await t.as('po', 'POST', '/bookings', body({ drive_id: 'D2', room_id: 'R3', start_time: '18:30', end_time: '19:30' }));
    assert.equal((await t.as('po', 'POST', `/bookings/${c.body.booking_id}/students`, { student_ids: ['S1'] })).status, 409);
    assert.equal((await t.as('po', 'POST', `/bookings/${c.body.booking_id}/students`, { student_ids: ['S2'] })).status, 200);
    assert.equal((await t.as('po', 'POST', `/bookings/${c.body.booking_id}/students`, { student_ids: ['NOPE'] })).status, 400);
    assert.ok((await t.as('st1', 'GET', '/my/schedule')).body.bookings.some((x) => x.start_time.startsWith(`${DAY} 18:00`)));
    assert.equal((await t.as('st3', 'GET', '/my/schedule')).body.bookings.length, 0);
  });
  test('student schedule includes completed (past) interviews as well as upcoming and cancelled', async () => {
    for (const [id, st, from] of [['BS1', 'completed', '09:00'], ['BS2', 'confirmed', '11:00'], ['BS3', 'cancelled', '13:00'], ['BS4', 'pending', '15:00']]) {
      await ins(id, 'D1', 'R3', from, `${String(Number(from.slice(0, 2)) + 1).padStart(2, '0')}:00`, { status: st });
      await q('INSERT INTO StudentBookings(student_booking_id,student_id,booking_id,status) VALUES(?,?,?,?)', [`SB${id}`, 'S1', id, 'registered']);
    }
    const got = (await t.as('st1', 'GET', '/my/schedule')).body.bookings.map((b) => b.status).sort();
    assert.deepEqual(got, ['cancelled', 'completed', 'confirmed', 'pending']);
  });
  test('recruiters cannot assign students through the booking request', async () => {
    const r = await t.as('rec1', 'POST', '/bookings', body({ room_id: 'R1', start_time: '12:00', end_time: '13:00', expected_students: 3, student_ids: ['S3'] }));
    assert.equal(r.status, 201);
    assert.equal((await q('SELECT COUNT(*) n FROM StudentBookings WHERE booking_id=?', [r.body.booking_id]))[0].n, 0);
  });
  test('recruiter can cancel their own pending request but not twice', async () => {
    const r = await t.as('rec1', 'POST', '/bookings', body({ room_id: 'R1', start_time: '13:00', end_time: '14:00', expected_students: 3 }));
    assert.equal((await t.as('rec1', 'POST', `/bookings/${r.body.booking_id}/cancel`)).status, 200);
    assert.equal((await t.as('rec1', 'POST', `/bookings/${r.body.booking_id}/cancel`)).status, 409);
  });
  test('rooms endpoint reports availability slots for a date without exposing who booked', async () => {
    await ins('BR1', 'D1', 'R3', '10:00', '11:00');
    const r3 = (await t.as('rec1', 'GET', `/rooms?date=${DAY}`)).body.find((r) => r.room_id === 'R3');
    assert.ok(r3.slots.length > 0);
    assert.deepEqual(Object.keys(r3.slots[0]).sort(), ['end_time', 'start_time']);
    assert.equal((await t.as('rec1', 'GET', '/rooms?date=garbage')).status, 400);
  });
});

suite('E1 + E2 · cascade: propose → officer decides → apply', () => {
  beforeEach(wipe);
  // Occupant X sits in R3 (cap 30). A competing request for R3 forces X to move; best-fit target for 15 students is R2 (cap 20).
  async function setup(drive = 'D1', expected = 15) {
    const x = await t.as('po', 'POST', '/bookings', body({ drive_id: drive, room_id: 'R3', start_time: '10:00', end_time: '11:00', expected_students: expected }));
    assert.equal(x.status, 201);
    return x.body.booking_id;
  }
  const request = (over = {}) => t.as('rec2', 'POST', '/bookings', body({ drive_id: 'D2', room_id: 'R3', start_time: '10:00', end_time: '11:00', expected_students: 5, ...over }));
  /** Fill R1, R2, R4 for the whole campus day with unmovable (high priority) bookings. */
  const blockOtherRooms = async (rooms = ['R1', 'R2', 'R4']) => { for (const r of rooms) await ins(`BLK${r}`, 'D5', r, '08:00', '20:00', { exp: 1, priority: 'high' }); };

  test('without opting in, a clash is reported (with a preview) and nothing is saved', async () => {
    await setup();
    const r = await request();
    assert.equal(r.status, 409);
    assert.deepEqual([r.body.cascade_preview.feasible, r.body.cascade_preview.moves], [true, 1]);
    assert.equal((await q("SELECT COUNT(*) n FROM CascadeActions WHERE status IN ('proposed','pending')"))[0].n, 0);
  });

  test('opting in creates a PENDING request + proposal; NOTHING moves before approval', async () => {
    const x = await setup();
    const r = await request({ allow_cascade: true });
    assert.equal(r.status, 201);
    assert.equal(r.body.status, 'pending');
    assert.equal(r.body.cascade.proposed_moves, 1);
    assert.deepEqual(await bookingRoom(x), { room_id: 'R3', status: 'confirmed' });
    const props = (await list()).rows.filter((p) => p.trigger_booking_id === r.body.booking_id);
    assert.equal(props.length, 1);
    assert.deepEqual([props[0].affected_booking_id, props[0].old_room_id, props[0].new_room_id, props[0].status, props[0].action_type], [x, 'R3', 'R2', 'proposed', 'room_changed']);
    assert.equal((await q('SELECT COUNT(*) n FROM Conflicts WHERE booking_id=? AND conflicting_booking_id=? AND resolved_at IS NULL', [r.body.booking_id, x]))[0].n, 1);
    assert.equal((await t.as('po', 'POST', `/bookings/${r.body.booking_id}/confirm`)).status, 409);
    for (const w of ['admin', 'rec1', 'rec2', 'st1']) {
      assert.equal((await t.as(w, 'POST', `/cascades/${props[0].cascade_id}/approve`)).status, 403);
      assert.equal((await t.as(w, 'POST', `/cascades/${props[0].cascade_id}/check`)).status, 403);
    }
    assert.deepEqual(await bookingRoom(x), { room_id: 'R3', status: 'confirmed' });
  });

  test('approval applies atomically, confirms the request, resolves conflicts, logs CascadeActions, notifies the student', async () => {
    const x = await setup();
    await t.as('po', 'POST', `/bookings/${x}/students`, { student_ids: ['S2'] });
    const r = await request({ allow_cascade: true });
    const prop = (await list()).rows.find((p) => p.trigger_booking_id === r.body.booking_id);
    const done = await approve(prop.cascade_id);
    assert.equal(done.status, 200);
    assert.equal(done.body.applied_count, 1);
    assert.deepEqual(await bookingRoom(x), { room_id: 'R2', status: 'confirmed' });
    assert.deepEqual(await bookingRoom(r.body.booking_id), { room_id: 'R3', status: 'confirmed' });
    assert.equal((await actionRow(prop.cascade_id)).status, 'applied');
    assert.equal((await q('SELECT COUNT(*) n FROM Conflicts WHERE booking_id=? AND resolved_at IS NULL', [r.body.booking_id]))[0].n, 0);
    assert.equal((await approve(prop.cascade_id)).status, 404);
    const n = (await t.as('st2', 'GET', '/notifications')).body;
    assert.ok(n.some((m) => m.kind === 'room_changed' && /in room A102/.test(m.message)), JSON.stringify(n));
    assert.equal((await t.as('st3', 'GET', '/notifications')).body.length, 0);
  });

  test('rejection declines the request and leaves every existing booking untouched', async () => {
    const x = await setup();
    const r = await request({ allow_cascade: true });
    const prop = (await list()).rows.find((p) => p.trigger_booking_id === r.body.booking_id);
    const rej = await t.as('po', 'POST', `/cascades/${prop.cascade_id}/reject`);
    assert.equal(rej.status, 200);
    assert.equal(rej.body.request_declined, true);
    assert.deepEqual(await bookingRoom(x), { room_id: 'R3', status: 'confirmed' });
    assert.equal((await bookingRoom(r.body.booking_id)).status, 'cancelled');
    assert.equal((await actionRow(prop.cascade_id)).status, 'rejected');
    assert.equal((await q('SELECT COUNT(*) n FROM Conflicts WHERE booking_id=? AND resolved_at IS NULL', [r.body.booking_id]))[0].n, 0);
  });

  test('stale proposal is refused (rolled back) and fixed with Modify & approve', async () => {
    const x = await setup();
    const r = await request({ allow_cascade: true });
    const { rows, issues } = await list();
    const prop = rows.find((p) => p.trigger_booking_id === r.body.booking_id);
    assert.equal(issues[prop.cascade_id], undefined, 'a fresh proposal has no issues');
    await q("UPDATE Bookings SET room_id='R1',expected_students=5 WHERE booking_id=?", [x]); // someone else moved it
    assert.ok((await list()).issues[prop.cascade_id][0].needs_override, 'the review list shows the problem up front');
    const res = await approve(prop.cascade_id);
    assert.equal(res.status, 409);
    assert.match(res.body.message, /assumed room R3/);
    assert.equal((await bookingRoom(r.body.booking_id)).status, 'pending');
    assert.equal((await actionRow(prop.cascade_id)).status, 'proposed');
    const fixed = await approve(prop.cascade_id, { [prop.cascade_id]: { new_room_id: 'R2' } });
    assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
    assert.deepEqual(await bookingRoom(x), { room_id: 'R2', status: 'confirmed' });
    assert.deepEqual(await bookingRoom(r.body.booking_id), { room_id: 'R3', status: 'confirmed' });
  });

  test('destination room taken after the proposal → approval refused, nothing changes', async () => {
    const x = await setup();
    const r = await request({ allow_cascade: true });
    const prop = (await list()).rows.find((p) => p.trigger_booking_id === r.body.booking_id);
    assert.equal(prop.new_room_id, 'R2');
    await ins('BTAKE', 'D5', 'R2', '10:00', '11:00', { exp: 5 });
    const res = await approve(prop.cascade_id);
    assert.equal(res.status, 409);
    assert.deepEqual(await bookingRoom(x), { room_id: 'R3', status: 'confirmed' });
    assert.equal((await bookingRoom(r.body.booking_id)).status, 'pending');
  });

  test('requests that cannot be seated even with every cascade option are refused with a reason', async () => {
    await blockOtherRooms();
    await ins('BWIDE', 'D1', 'R3', '08:00', '20:00', { exp: 28, priority: 'low' }); // cannot move: no room, no free time
    const r = await request({ allow_cascade: true });
    assert.equal(r.status, 409);
    assert.equal(r.body.cascade_preview.feasible, false);
    assert.equal((await q("SELECT COUNT(*) n FROM CascadeActions WHERE status IN ('proposed','pending')"))[0].n, 0);
  });

  test('a higher-priority booking cannot be displaced by a normal request', async () => {
    await t.as('po', 'POST', '/bookings', body({ room_id: 'R3', start_time: '10:00', end_time: '11:00', expected_students: 15, priority: 'high' }));
    const r = await request({ allow_cascade: true });
    assert.equal(r.status, 409);
    assert.match(r.body.cascade_preview.reason, /higher priority/);
  });

  test('time_shifted: no room is free → blocker moves later in its own room; Modify & approve overrides the time', async () => {
    await blockOtherRooms();
    const x = await setup();
    const r = await request({ allow_cascade: true });
    assert.equal(r.status, 201);
    const prop = (await list()).rows.find((p) => p.trigger_booking_id === r.body.booking_id);
    assert.equal(prop.action_type, 'time_shifted');
    assert.equal(prop.new_room_id, 'R3');
    assert.ok(prop.new_start_time >= '11:15:00' || prop.new_start_time <= '08:45:00');
    // an override outside campus hours is a clear 400 and changes nothing
    const bad = await approve(prop.cascade_id, { [prop.cascade_id]: { new_start_time: '07:00' } });
    assert.equal(bad.status, 400);
    assert.match(bad.body.message, /08:00/);
    // dry run mirrors the real answer
    const chk = await t.as('po', 'POST', `/cascades/${prop.cascade_id}/check`, { overrides: { [prop.cascade_id]: { new_start_time: '14:00' } } });
    assert.deepEqual([chk.status, chk.body.ok], [200, true]);
    assert.equal((await bookingRoom(x)).room_id, 'R3');
    const ok = await approve(prop.cascade_id, { [prop.cascade_id]: { new_start_time: '14:00' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.modified_count, 1);
    const moved = (await q('SELECT start_time,end_time FROM Bookings WHERE booking_id=?', [x]))[0];
    assert.deepEqual([moved.start_time, moved.end_time], [`${DAY} 14:00:00`, `${DAY} 15:00:00`]);
    assert.equal((await actionRow(prop.cascade_id)).new_start_time.slice(0, 8), '14:00:00');
    assert.deepEqual(await bookingRoom(r.body.booking_id), { room_id: 'R3', status: 'confirmed' });
  });

  test('capacity_adjusted: only a smaller room is free → expected students are reduced on approval', async () => {
    await blockOtherRooms(['R1', 'R4']);
    await ins('BNB1', 'D5', 'R3', '08:00', '09:45', { exp: 1, priority: 'high' });
    await ins('BNB2', 'D5', 'R3', '11:15', '20:00', { exp: 1, priority: 'high' });
    const x = await setup('D1', 28); // R3 (30) is the only room that really fits; R2 seats 20
    const r = await request({ allow_cascade: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const prop = (await list()).rows.find((p) => p.trigger_booking_id === r.body.booking_id);
    assert.deepEqual([prop.action_type, prop.new_room_id], ['capacity_adjusted', 'R2']);
    assert.equal((await approve(prop.cascade_id)).status, 200);
    const b = (await q('SELECT room_id,expected_students FROM Bookings WHERE booking_id=?', [x]))[0];
    assert.deepEqual([b.room_id, Number(b.expected_students)], ['R2', 20]);
  });

  test('legacy dataset rows: pending room_reassigned rows are listed, approvable, and logged as applied', async () => {
    await ins('BX', 'D1', 'R3', '10:00', '11:00');
    await ins('BT', 'D2', 'R3', '10:00', '11:00', { status: 'pending' });
    await insAction('CAL1', 'BT', 'BX', 'room_reassigned', 'R3', 'R2', '10:00:00', '10:00:00');
    const { rows, total } = await list();
    assert.equal(total, 1);
    assert.deepEqual([rows[0].cascade_id, rows[0].status, rows[0].action_type], ['CAL1', 'pending', 'room_reassigned']);
    assert.equal((await approve('CAL1')).status, 200);
    assert.deepEqual(await bookingRoom('BX'), { room_id: 'R2', status: 'confirmed' });
    assert.equal((await bookingRoom('BT')).status, 'confirmed');
    assert.equal((await actionRow('CAL1')).status, 'applied');
    assert.equal((await list()).total, 0);
  });

  test('legacy dataset rows: booking_cancelled is applied on approval; it cannot be "modified"', async () => {
    await ins('BX', 'D1', 'R3', '10:00', '11:00');
    await ins('BT', 'D2', 'R2', '10:00', '11:00');
    await insAction('CAC1', 'BT', 'BX', 'booking_cancelled', 'R3', null, '10:00:00', null);
    assert.equal((await list()).rows[0].action_type, 'booking_cancelled');
    assert.equal((await approve('CAC1', { CAC1: { new_room_id: 'R1' } })).status, 400);
    assert.equal((await bookingRoom('BX')).status, 'confirmed');
    assert.equal((await approve('CAC1')).status, 200);
    assert.equal((await bookingRoom('BX')).status, 'cancelled');
    assert.equal((await actionRow('CAC1')).status, 'applied');
  });

  test('legacy dataset rows: time_shifted and capacity_adjusted are listed and applied', async () => {
    await ins('BX', 'D1', 'R3', '10:00', '11:00', { exp: 25 });
    await ins('BY', 'D2', 'R2', '14:00', '15:00', { exp: 15 });
    await insAction('CAT1', 'BX', 'BX', 'time_shifted', 'R3', 'R3', '10:00:00', '12:00:00');
    await insAction('CAK1', 'BY', 'BY', 'capacity_adjusted', 'R2', 'R1', '14:00:00', '14:00:00');
    assert.deepEqual((await list()).rows.map((r) => r.action_type).sort(), ['capacity_adjusted', 'time_shifted']);
    assert.equal((await approve('CAT1')).status, 200);
    assert.equal((await q('SELECT start_time FROM Bookings WHERE booking_id=?', ['BX']))[0].start_time, `${DAY} 12:00:00`);
    // R1 seats 10 but the booking has no students assigned yet → allowed, expected reduced to the room's capacity
    assert.equal((await approve('CAK1')).status, 200);
    const by = (await q('SELECT room_id,expected_students FROM Bookings WHERE booking_id=?', ['BY']))[0];
    assert.deepEqual([by.room_id, Number(by.expected_students)], ['R1', 10]);
  });

  test('legacy dataset rows: stale rows show an issue, are blocked, can be modified, and reject never cancels bookings', async () => {
    await ins('BX', 'D1', 'R2', '10:00', '11:00'); // proposal below believes BX is in R3
    await ins('BT', 'D2', 'R3', '10:00', '11:00', { status: 'pending' });
    await insAction('CST1', 'BT', 'BX', 'room_reassigned', 'R3', 'R1', '10:00:00', '10:00:00');
    const { issues } = await list();
    assert.match(issues.CST1[0].message, /assumed room R3/);
    assert.equal((await approve('CST1')).status, 409);
    assert.equal((await bookingRoom('BX')).room_id, 'R2');
    const ok = await approve('CST1', { CST1: { new_room_id: 'R1' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await bookingRoom('BX')).room_id, 'R1');

    await ins('BU', 'D1', 'R2', '12:00', '13:00');
    await insAction('CST2', 'BT', 'BU', 'room_reassigned', 'R3', 'R1', '12:00:00', '12:00:00');
    const rej = await t.as('po', 'POST', '/cascades/CST2/reject');
    assert.equal(rej.status, 200);
    assert.equal(rej.body.request_declined, false);
    assert.equal((await actionRow('CST2')).status, 'rejected');
    assert.equal((await bookingRoom('BU')).status, 'confirmed');
    assert.equal((await bookingRoom('BT')).status, 'confirmed'); // approved earlier with CST1 and untouched by the legacy reject
  });

  test('a group is all-or-nothing: one invalid action rolls back the others (Bookings, CascadeActions, Conflicts)', async () => {
    await ins('BA', 'D1', 'R3', '09:00', '10:00');
    await ins('BB', 'D5', 'R3', '12:00', '13:00', { exp: 5 });
    await ins('BT', 'D2', 'R2', '09:00', '10:00', { status: 'pending' });
    await insAction('CG1', 'BT', 'BA', 'room_changed', 'R3', 'R1', '09:00:00', '09:00:00', 'proposed');
    await insAction('CG2', 'BT', 'BB', 'room_changed', 'R3', 'R4', '12:00:00', '12:00:00', 'proposed');
    await q("INSERT INTO Conflicts(conflict_id,booking_id,conflicting_booking_id,conflict_type,description,detected_at) VALUES('CFG','BT','BA','room_clash','x',?)", [`${DAY} 00:00:00`]);
    const res = await approve('CG1', { CG2: { new_room_id: 'RM' } }); // RM is under maintenance
    assert.equal(res.status, 409);
    assert.deepEqual([(await bookingRoom('BA')).room_id, (await bookingRoom('BB')).room_id, (await bookingRoom('BT')).status], ['R3', 'R3', 'pending']);
    assert.deepEqual([(await actionRow('CG1')).status, (await actionRow('CG2')).status], ['proposed', 'proposed']);
    assert.equal((await q("SELECT COUNT(*) n FROM Conflicts WHERE conflict_id='CFG' AND resolved_at IS NULL"))[0].n, 1);
    // valid decision applies all three tables together
    assert.equal((await approve('CG1')).status, 200);
    assert.deepEqual([(await bookingRoom('BA')).room_id, (await bookingRoom('BB')).room_id, (await bookingRoom('BT')).status], ['R1', 'R4', 'confirmed']);
    assert.equal((await q("SELECT COUNT(*) n FROM Conflicts WHERE conflict_id='CFG' AND resolved_at IS NOT NULL"))[0].n, 1);
  });

  test('obsolete proposals (affected booking already cancelled) cannot be approved but can be rejected', async () => {
    await ins('BX', 'D1', 'R3', '10:00', '11:00', { status: 'cancelled' });
    await ins('BT', 'D2', 'R2', '10:00', '11:00');
    await insAction('COB1', 'BT', 'BX', 'room_reassigned', 'R3', 'R1', '10:00:00', '10:00:00');
    assert.equal((await approve('COB1')).status, 409);
    assert.equal((await t.as('po', 'POST', '/cascades/COB1/reject')).status, 200);
  });

  test('conflict scan finds legacy double-bookings; analyze → approve resolves them', async () => {
    await ins('BLEG1', 'D5', 'R3', '10:00', '11:00');
    await ins('BLEG2', 'D2', 'R3', '10:30', '11:30', { status: 'pending' });
    const scan = await t.as('po', 'POST', '/conflicts/scan');
    assert.ok(scan.body.new_conflicts >= 1);
    assert.equal((await t.as('po', 'POST', '/conflicts/scan')).body.new_conflicts, 0);
    assert.ok((await t.as('po', 'GET', '/conflicts?pageSize=100')).body.rows.find((c) => c.booking_id === 'BLEG1' && c.conflicting_booking_id === 'BLEG2'));
    assert.equal((await t.as('po', 'POST', '/bookings/BLEG1/analyze')).body.proposal_count, 1);
    const prop = (await list()).rows.find((p) => p.trigger_booking_id === 'BLEG1');
    assert.equal(prop.affected_booking_id, 'BLEG2');
    assert.equal((await approve(prop.cascade_id)).status, 200);
    assert.notEqual((await bookingRoom('BLEG2')).room_id, 'R3');
    assert.equal((await t.as('po', 'POST', '/conflicts/scan')).body.new_conflicts, 0);
  });

  test('re-analysing supersedes the previous proposal instead of duplicating it', async () => {
    await ins('BRE1', 'D5', 'R3', '12:00', '13:00');
    await ins('BRE2', 'D2', 'R3', '12:00', '13:00', { status: 'pending' });
    await t.as('po', 'POST', '/bookings/BRE1/analyze');
    await t.as('po', 'POST', '/bookings/BRE1/analyze');
    assert.equal((await q("SELECT COUNT(*) n FROM CascadeActions WHERE trigger_booking_id='BRE1' AND status='proposed'"))[0].n, 1);
    assert.equal((await q("SELECT COUNT(*) n FROM CascadeActions WHERE trigger_booking_id='BRE1' AND status='superseded'"))[0].n, 1);
  });

  test('maintenance: blocked while bookings remain → relocate via proposal → then allowed', async () => {
    const b = await t.as('po', 'POST', '/bookings', body({ drive_id: 'D5', room_id: 'R1', start_time: '09:00', end_time: '10:00', expected_students: 4 }));
    assert.equal(b.status, 201);
    assert.equal((await t.as('po', 'PATCH', '/rooms/R1/status', { status: 'maintenance' })).status, 409);
    assert.equal((await t.as('po', 'PUT', '/rooms/R1', { building: 'A', floor: 1, room_number: 'A101', capacity: 10, room_type: 'x', status: 'maintenance' })).status, 409);
    assert.equal((await t.as('po', 'POST', '/rooms/R1/maintenance/propose')).body.proposal_count, 1);
    const row = (await list()).rows.find((p) => p.affected_booking_id === b.body.booking_id);
    assert.equal(row.new_room_id, 'R4');
    assert.equal((await approve(row.cascade_id)).status, 200);
    assert.equal((await bookingRoom(b.body.booking_id)).room_id, 'R4');
    assert.equal((await t.as('po', 'PATCH', '/rooms/R1/status', { status: 'maintenance' })).status, 200);
    assert.equal((await t.as('po', 'PATCH', '/rooms/R1/status', { status: 'active' })).status, 200);
  });

  test('dashboard counts every open proposal group (engine and dataset rows)', async () => {
    await ins('BX', 'D1', 'R3', '10:00', '11:00');
    await ins('BT', 'D2', 'R2', '10:00', '11:00');
    await insAction('CD1', 'BT', 'BX', 'room_reassigned', 'R3', 'R1', '10:00:00', '10:00:00');
    const d = (await t.as('po', 'GET', '/dashboard')).body;
    assert.equal(JSON.stringify(d).includes('"pendingProposals":1'), true, JSON.stringify(d));
  });

  test('recruiter is told about conflicts affecting their bookings, without learning who the other party is', async () => {
    await setup();
    await request({ allow_cascade: true });
    const n = (await t.as('rec2', 'GET', '/notifications')).body;
    assert.ok(n.length > 0);
    assert.ok(!/Acme/.test(JSON.stringify(n)), 'no identity of the other company is leaked');
  });
});

suite('E3 · concurrency (mutual exclusion + row locks)', () => {
  before(wipe);
  test('12 simultaneous requests for the same room and time → exactly one wins', async () => {
    const attempts = await Promise.all(Array.from({ length: 12 }, (_, i) =>
      t.as(i % 2 ? 'po' : 'rec1', 'POST', '/bookings', body({ drive_id: i % 3 ? 'D1' : 'D5', room_id: 'R2', start_time: '10:00', end_time: '11:00', expected_students: 6 }))));
    const wins = attempts.filter((a) => a.status === 201);
    assert.equal(wins.length, 1, attempts.map((a) => a.status).join(','));
    assert.ok(attempts.filter((a) => a.status !== 201).every((a) => a.status === 409));
    assert.equal((await q("SELECT COUNT(*) n FROM Bookings WHERE room_id='R2' AND start_time=? AND status IN ('confirmed','pending')", [`${DAY} 10:00:00`]))[0].n, 1);
  });
  test('simultaneous bookings of DIFFERENT rooms all succeed (locks are per room)', async () => {
    const res = await Promise.all(['R2', 'R3', 'R4'].map((room_id, i) => t.as('po', 'POST', '/bookings', body({ drive_id: ['D1', 'D2', 'D5'][i], room_id, start_time: '13:30', end_time: '14:30', expected_students: 4 }))));
    assert.deepEqual(res.map((r) => r.status), [201, 201, 201]);
  });
  test('two officers approving the same proposal at once → applied exactly once', async () => {
    const x = await t.as('po', 'POST', '/bookings', body({ drive_id: 'D1', room_id: 'R3', start_time: '16:00', end_time: '17:00', expected_students: 15 }));
    const r = await t.as('rec2', 'POST', '/bookings', body({ drive_id: 'D2', room_id: 'R3', start_time: '16:00', end_time: '17:00', expected_students: 5, allow_cascade: true }));
    const prop = (await list()).rows.find((p) => p.trigger_booking_id === r.body.booking_id);
    const results = await Promise.all([1, 2, 3, 4].map(() => approve(prop.cascade_id)));
    assert.equal(results.filter((y) => y.status === 200).length, 1, results.map((y) => y.status).join(','));
    assert.ok(results.filter((y) => y.status !== 200).every((y) => [404, 409].includes(y.status)));
    assert.equal((await bookingRoom(x.body.booking_id)).room_id, 'R2');
  });
  test('final invariant: no active double-booking anywhere in the database', async () => {
    const n = (await q("SELECT COUNT(*) n FROM Bookings a JOIN Bookings b ON a.room_id=b.room_id AND a.booking_id<b.booking_id AND a.start_time<b.end_time AND b.start_time<a.end_time WHERE a.status IN('confirmed','pending') AND b.status IN('confirmed','pending')"))[0].n;
    assert.equal(n, 0);
  });
});
