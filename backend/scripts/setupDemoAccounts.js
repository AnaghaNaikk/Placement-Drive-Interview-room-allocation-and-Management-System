import 'dotenv/config';
import bcrypt from 'bcryptjs';
import {pool} from '../src/config/db.js';
const password='password';
try{for(const role of ['admin','placement_officer','student']){const [rows]=await pool.query('SELECT user_id,email,name FROM Users WHERE role=? ORDER BY user_id LIMIT 1',[role]);if(!rows.length){console.log(`No ${role} account found`);continue;}const hash=await bcrypt.hash(password,12);await pool.execute('UPDATE Users SET password_hash=? WHERE user_id=?',[hash,rows[0].user_id]);console.log(`${role}: User ID ${rows[0].user_id} | ${rows[0].email} | password: ${password}`);}console.log('For recruiter access, sign in as admin and create a recruiter account from User Accounts.');}catch(e){console.error(e.message);process.exitCode=1;}finally{await pool.end();}
