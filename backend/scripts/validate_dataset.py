import csv, os, sys
base=os.path.join(os.path.dirname(__file__),'..','data')
spec={'Users':('users.csv','user_id'),'Rooms':('rooms.csv','room_id'),'Companies':('companies.csv','company_id'),'PlacementDrives':('placement_drives.csv','drive_id'),'Students':('students.csv','student_id'),'Bookings':('bookings.csv','booking_id'),'StudentBookings':('student_bookings.csv','student_booking_id'),'Conflicts':('conflicts.csv','conflict_id'),'CascadeActions':('cascade_actions.csv','cascade_id')}
data={}; total=0; failed=False
for table,(fn,pk) in spec.items():
 with open(os.path.join(base,fn),newline='',encoding='utf-8-sig') as f: rows=list(csv.DictReader(f))
 data[table]=rows; total+=len(rows); ids=[r.get(pk,'').strip() for r in rows]
 dup=len(ids)-len(set(ids)); missing=sum(not x for x in ids)
 print(f'{table}: {len(rows)} rows; duplicate {pk}: {dup}; missing {pk}: {missing}')
 failed |= bool(dup or missing)
refs=[('PlacementDrives','company_id','Companies','company_id'),('PlacementDrives','created_by','Users','user_id'),('Students','user_id','Users','user_id'),('Bookings','drive_id','PlacementDrives','drive_id'),('Bookings','room_id','Rooms','room_id'),('Bookings','booked_by','Users','user_id'),('StudentBookings','student_id','Students','student_id'),('StudentBookings','booking_id','Bookings','booking_id'),('Conflicts','booking_id','Bookings','booking_id'),('Conflicts','conflicting_booking_id','Bookings','booking_id'),('CascadeActions','trigger_booking_id','Bookings','booking_id'),('CascadeActions','affected_booking_id','Bookings','booking_id'),('CascadeActions','old_room_id','Rooms','room_id'),('CascadeActions','new_room_id','Rooms','room_id')]
for t,c,p,pk in refs:
 ids={r[pk].strip() for r in data[p]}; bad=[r for r in data[t] if r.get(c,'').strip() and r[c].strip() not in ids]
 print(f'{t}.{c} -> {p}: {len(bad)} orphan references'); failed |= bool(bad)
print('TOTAL:',total)
if total!=52250: failed=True
print('FAILED' if failed else 'PASSED'); sys.exit(1 if failed else 0)
