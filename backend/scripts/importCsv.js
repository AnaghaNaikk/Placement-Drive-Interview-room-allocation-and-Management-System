import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import {parse} from 'csv-parse/sync';
import {pool} from '../src/config/db.js';
const dir=path.resolve('data');
const specs=[
 ['Users','users.csv',['user_id','name','email','phone','password_hash','role']],
 ['Rooms','rooms.csv',['room_id','building','floor','room_number','capacity','room_type','status']],
 ['Companies','companies.csv',['company_id','company_name','contact_person','email','phone','industry']],
 ['PlacementDrives','placement_drives.csv',['drive_id','company_id','job_role','drive_date','start_time','end_time','min_cgpa','allowed_departments','status','created_by']],
 ['Students','students.csv',['student_id','user_id','roll_no','department','year','cgpa']],
 ['Bookings','bookings.csv',['booking_id','drive_id','room_id','booking_date','start_time','end_time','expected_students','panel_size','status','priority','booked_by']],
 ['StudentBookings','student_bookings.csv',['student_booking_id','student_id','booking_id','status']],
 ['Conflicts','conflicts.csv',['conflict_id','booking_id','conflicting_booking_id','conflict_type','description','detected_at','resolved_at','resolution']],
 ['CascadeActions','cascade_actions.csv',['cascade_id','trigger_booking_id','affected_booking_id','action_type','old_room_id','new_room_id','old_start_time','new_start_time','status','created_at']]
];
const nullable=new Set(['phone','building','floor','room_number','room_type','contact_person','email','min_cgpa','allowed_departments','created_by','user_id','department','year','cgpa','panel_size','priority','booked_by','booking_id','conflicting_booking_id','detected_at','resolved_at','resolution','old_room_id','new_room_id','old_start_time','new_start_time','created_at']);
function dateDMY(s){if(!s)return null;const m=String(s).trim().match(/^(\d{2})-(\d{2})-(\d{4})$/);if(!m)throw new Error(`Invalid date: ${s}`);return `${m[3]}-${m[2]}-${m[1]}`;}
function datetimeDMY(s){if(!s)return null;const m=String(s).trim().match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}:\d{2})(?::(\d{2}))?$/);if(!m)throw new Error(`Invalid datetime: ${s}`);return `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]||'00'}`;}
function transform(table,row,cols){const out={};for(const k of cols){let v=row[k]??'';v=String(v).trim();if(!v){out[k]=nullable.has(k)?null:'';continue;}
 if((table==='PlacementDrives'&&k==='drive_date')||(table==='Bookings'&&k==='booking_date'))v=dateDMY(v);
 if(table==='Bookings'&&(k==='start_time'||k==='end_time'))v=`${dateDMY(row.booking_date)} ${v}`;
 if(table==='Conflicts'&&(k==='detected_at'||k==='resolved_at'))v=datetimeDMY(v);
 if(table==='CascadeActions'&&k==='created_at')v=datetimeDMY(v);
 if(table==='CascadeActions'&&['old_start_time','new_start_time'].includes(k))v=v;
  out[k]=v;
 }
 if(table==='CascadeActions'){const blank=Object.keys(row).find(k=>k.trim()==='');if(blank)out.created_at=datetimeDMY(row[blank]);}
 return out;}
async function main(){const conn=await pool.getConnection();try{await conn.beginTransaction();let total=0;for(const [table,file,cols] of specs){const full=path.join(dir,file);if(!fs.existsSync(full))throw new Error(`Missing dataset file: ${full}`);const raw=parse(fs.readFileSync(full,'utf8'),{columns:true,skip_empty_lines:true,trim:true,relax_quotes:true,relax_column_count:false,bom:true});if(!raw.length)throw new Error(`${file} contains no data`);const sourceCols=Object.keys(raw[0]);for(const col of cols){if(table==='CascadeActions'&&['created_at','old_end_time','new_end_time'].includes(col))continue;if(!sourceCols.includes(col))throw new Error(`${file} missing column ${col}`);}if(table==='CascadeActions'&&!sourceCols.some(k=>k.trim()===''))throw new Error('CascadeActions blank timestamp header not found');let inserted=0,existing=0;
const sql=`INSERT IGNORE INTO \`${table}\` (${cols.map(k=>`\`${k}\``).join(',')}) VALUES ?`;
const BATCH=500; // multi-row inserts: ~100x fewer network round trips than one INSERT per row (matters on TiDB Cloud)
for(let i=0;i<raw.length;i+=BATCH){const chunk=raw.slice(i,i+BATCH).map(r=>{const row=transform(table,r,cols);return cols.map(k=>row[k]);});
const [r]=await conn.query(sql,[chunk]);inserted+=r.affectedRows;existing+=chunk.length-r.affectedRows;}
total+=raw.length;console.log(`${table}: ${inserted} inserted, ${existing} already present (${raw.length} source rows)`);}await conn.commit();console.log(`Import committed. Source rows: ${total}. Existing rows were not overwritten.`);}catch(e){await conn.rollback();throw e;}finally{conn.release();await pool.end();}}
main().catch(e=>{console.error('Import failed; transaction rolled back:',e.message);process.exit(1)});
