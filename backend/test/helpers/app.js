// Boots the real Express app against a throw-away *_test database with fixed fixtures.
// Refuses to run against any database whose name does not end in "_test".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';

export const PASSWORD = 'Passw0rd!';
export const DAY = '2099-01-10'; // far-future dates: always valid, never collides with real data

export async function boot() {
  const dbName = process.env.DB_NAME || '';
  if (!/_test$/.test(dbName)) throw new Error(`Refusing to run: DB_NAME must end with "_test" (got "${dbName}").`);
  process.env.JWT_SECRET ||= 'integration_test_secret_integration_test_secret';
  process.env.LOGIN_RATE_LIMIT = '100000';

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 4000), user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '', multipleStatements: true,
    ssl: process.env.DB_SSL === 'true' || (!['127.0.0.1', 'localhost'].includes(process.env.DB_HOST || '127.0.0.1') && process.env.DB_SSL !== 'false') ? { minVersion: 'TLSv1.2' } : undefined,
  });
  const schema = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../sql/schema.sql'), 'utf8')
    .replaceAll('placement_scheduler_final', dbName);
  await conn.query(schema);
  await conn.query(`USE \`${dbName}\``);
  await conn.query('SET FOREIGN_KEY_CHECKS=0');
  for (const t of ['CascadeActions', 'Conflicts', 'StudentBookings', 'Bookings', 'Students', 'PlacementDrives', 'Companies', 'Rooms', 'Users']) await conn.query(`DELETE FROM ${t}`);
  await conn.query('SET FOREIGN_KEY_CHECKS=1');

  const hash = await bcrypt.hash(PASSWORD, 4);
  const users = [
    ['UADM', 'Ada Admin', 'ada@college.edu', 'admin'],
    ['UPO1', 'Pat Officer', 'pat@college.edu', 'placement_officer'],
    ['UREC1', 'Rae Recruiter', 'rae@acme.com', 'recruiter'],
    ['UREC2', 'Rob Recruiter', 'rob@globex.com', 'recruiter'],
    ['UREC0', 'Nia Nocompany', 'nia@nowhere.org', 'recruiter'],
    ['UST1', 'Sam Student', 'sam@students.edu', 'student'],
    ['UST2', 'Sue Student', 'sue@students.edu', 'student'],
    ['UST3', 'Stu Lowcgpa', 'stu@students.edu', 'student'],
  ];
  for (const [id, name, email, role] of users) await conn.execute('INSERT INTO Users(user_id,name,email,phone,password_hash,role) VALUES(?,?,?,?,?,?)', [id, name, email, '9000000000', hash, role]);
  await conn.query(`INSERT INTO Companies(company_id,company_name,contact_person,email,phone,industry) VALUES
    ('C1','Acme Corp','A. Person','hr@acme.com','111','IT'),('C2','Globex','G. Person','hr@globex.com','222','Finance')`);
  await conn.query(`INSERT INTO Students(student_id,user_id,roll_no,department,year,cgpa) VALUES
    ('S1','UST1','CS001','CS',4,8.50),('S2','UST2','CS002','CS',4,8.00),('S3','UST3','ECE001','ECE',3,5.50)`);
  await conn.query(`INSERT INTO Rooms(room_id,building,floor,room_number,capacity,room_type,status) VALUES
    ('R1','A',1,'A101',10,'interview_room','active'),('R2','A',1,'A102',20,'interview_room','active'),
    ('R3','A',2,'A201',30,'interview_room','active'),('R4','B',1,'B101',5,'interview_room','active'),
    ('RM','B',2,'B201',40,'interview_room','maintenance')`);
  await conn.query(`INSERT INTO PlacementDrives(drive_id,company_id,job_role,drive_date,start_time,end_time,min_cgpa,allowed_departments,status,created_by) VALUES
    ('D1','C1','Developer','${DAY}','09:00:00','17:00:00',7.0,'CS,IT','scheduled','UPO1'),
    ('D2','C2','Analyst','${DAY}','09:00:00','17:00:00',6.0,'CS,ECE','scheduled','UPO1'),
    ('D3','C1','Tester','2099-01-11','09:00:00','17:00:00',9.0,'CS','scheduled','UPO1'),
    ('D4','C1','Old drive','2099-01-12','09:00:00','17:00:00',null,null,'cancelled','UPO1'),
    ('D5','C1','Second Acme drive','${DAY}','09:00:00','17:00:00',null,null,'scheduled','UPO1')`);
  await conn.end();

  const { createApp } = await import('../../src/app.js');
  const server = createApp().listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const { pool } = await import('../../src/config/db.js');

  const tokens = {};
  const api = async (who, method, url, body) => {
    const res = await fetch(base + url, {
      method, headers: { 'content-type': 'application/json', ...(who && tokens[who] ? { authorization: `Bearer ${tokens[who]}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* csv etc. */ }
    return { status: res.status, body: json, text };
  };
  for (const [id] of users) {
    const r = await api(null, 'POST', '/auth/login', { email: id, password: PASSWORD });
    tokens[id] = r.body.token;
  }
  const alias = { admin: 'UADM', po: 'UPO1', rec1: 'UREC1', rec2: 'UREC2', rec0: 'UREC0', st1: 'UST1', st2: 'UST2', st3: 'UST3' };
  const as = (who, method, url, body) => api(alias[who] || who, method, url, body);
  return { as, api, base, pool, close: async () => { server.close(); await pool.end(); } };
}

export const body = (over = {}) => ({ drive_id: 'D1', room_id: 'R3', booking_date: DAY, start_time: '10:00', end_time: '11:00', expected_students: 8, panel_size: 2, ...over });
