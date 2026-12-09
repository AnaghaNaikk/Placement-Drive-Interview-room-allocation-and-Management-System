import fs from 'node:fs';
import path from 'node:path';
import {parse} from 'csv-parse/sync';
const dir=path.resolve('data');
const specs={Users:['users.csv','user_id'],Rooms:['rooms.csv','room_id'],Companies:['companies.csv','company_id'],PlacementDrives:['placement_drives.csv','drive_id'],Students:['students.csv','student_id'],Bookings:['bookings.csv','booking_id'],StudentBookings:['student_bookings.csv','student_booking_id'],Conflicts:['conflicts.csv','conflict_id'],CascadeActions:['cascade_actions.csv','cascade_id']};
const data={}; let total=0,failed=false;
for(const [table,[file,pk]] of Object.entries(specs)){
 const p=path.join(dir,file);if(!fs.existsSync(p))throw new Error(`Missing ${file}`);
 const rows=parse(fs.readFileSync(p,'utf8'),{columns:true,skip_empty_lines:true,trim:true,relax_quotes:true});data[table]=rows;total+=rows.length;
 const ids=rows.map(r=>r[pk]);const dup=ids.length-new Set(ids).size;const missing=ids.filter(x=>!x).length;
 console.log(`${table}: ${rows.length} rows; ${dup} duplicate primary keys; ${missing} missing primary keys`);if(dup||missing)failed=true;
}
const refs=[['PlacementDrives','company_id','Companies','company_id'],['PlacementDrives','created_by','Users','user_id'],['Students','user_id','Users','user_id'],['Bookings','drive_id','PlacementDrives','drive_id'],['Bookings','room_id','Rooms','room_id'],['Bookings','booked_by','Users','user_id'],['StudentBookings','student_id','Students','student_id'],['StudentBookings','booking_id','Bookings','booking_id'],['Conflicts','booking_id','Bookings','booking_id'],['Conflicts','conflicting_booking_id','Bookings','booking_id'],['CascadeActions','trigger_booking_id','Bookings','booking_id'],['CascadeActions','affected_booking_id','Bookings','booking_id'],['CascadeActions','old_room_id','Rooms','room_id'],['CascadeActions','new_room_id','Rooms','room_id']];
for(const [t,c,p,pk] of refs){const parent=new Set(data[p].map(r=>r[pk]));const bad=data[t].filter(r=>r[c]!==undefined&&r[c]!==null&&String(r[c]).trim()!==''&&!parent.has(String(r[c]).trim()));console.log(`${t}.${c} -> ${p}.${pk}: ${bad.length} orphan references`);if(bad.length)failed=true;}
console.log(`TOTAL DATA ROWS: ${total}`);if(total!==52250)failed=true;
if(failed)process.exit(1);console.log('DATASET VALIDATION PASSED');
