import React, { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { AlertTriangle, CheckCircle2, GitBranch, Loader2, Plus, Users } from 'lucide-react';
import { api, errMsg } from '../api.js';
import { ConfirmModal, Field, Modal, PanelTitle, Pager, SearchBar, Status, Table, Tabs, useFetch, useList } from '../ui.jsx';
import { dateOf, fmtDate, fmtRange, roomLabel, timeOf } from '../format.js';

const CONFLICT_TEXT = {
  room_clash: 'Room already booked at this time',
  time_overlap: 'A student already has an interview at this time',
  capacity_conflict: 'Room is too small',
  room_unavailable: 'Room cannot be booked',
  panel_unavailable: 'This drive\'s panel is already in another room at this time',
};

/** Create a booking request. Explains conflicts and offers alternatives / a cascade request. */
export function BookingForm({ role, onClose, onDone, preset }) {
  const isOfficer = role === 'placement_officer';
  const drives = useFetch('/drives', { all: 1, status: 'scheduled' });
  const [driveId, setDriveId] = useState(preset?.drive_id || '');
  const drive = (drives.data?.rows || []).find((d) => d.drive_id === driveId);
  const date = dateOf(drive?.drive_date);
  const rooms = useFetch('/rooms', date ? { date } : {});
  const [form, setForm] = useState({ room_id: '', start: '09:00', end: '10:00', expected_students: 20, panel_size: 2, priority: 'medium' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setProblem(null); };
  const room = (rooms.data || []).find((r) => r.room_id === form.room_id);

  const busyIn = (r) => (r.slots || []).filter((s) => timeOf(s.start_time) < form.end && form.start < timeOf(s.end_time));

  async function submit(allowCascade = false) {
    setBusy(true);
    try {
      const { data } = await api.post('/bookings', {
        drive_id: driveId, room_id: form.room_id, booking_date: date, start_time: form.start, end_time: form.end,
        expected_students: Number(form.expected_students), panel_size: Number(form.panel_size),
        ...(isOfficer ? { priority: form.priority } : {}), allow_cascade: allowCascade,
      });
      if (data.cascade) toast.success('Request saved. It stays pending until a Placement Officer approves the room changes.', { duration: 6000 });
      else toast.success(data.status === 'confirmed' ? 'Room booked and confirmed.' : 'Request submitted. A Placement Officer will confirm it.');
      onDone();
    } catch (e) {
      const d = e.response?.data;
      if (e.response?.status === 409 && d?.conflicts) setProblem(d);
      else toast.error(errMsg(e, 'Could not save the booking'));
    } finally { setBusy(false); }
  }

  const valid = driveId && form.room_id && form.start < form.end && Number(form.expected_students) >= 1;
  return (
    <Modal title={isOfficer ? 'New room booking' : 'Request an interview room'} onClose={onClose} wide>
      <form className="form-grid" onSubmit={(e) => { e.preventDefault(); submit(false); }}>
        <Field label="Placement drive" hint={drive ? `Interviews take place on ${fmtDate(drive.drive_date)}` : 'The booking date follows the drive date'}>
          <select value={driveId} onChange={(e) => { setDriveId(e.target.value); setProblem(null); }} required>
            <option value="">{drives.loading ? 'Loading drives…' : 'Select a drive'}</option>
            {(drives.data?.rows || []).map((d) => <option key={d.drive_id} value={d.drive_id}>{d.company_name} · {d.job_role} · {fmtDate(d.drive_date)}</option>)}
          </select>
        </Field>
        <Field label="Room" hint={room ? `${room.capacity} seats · ${room.room_type?.replaceAll('_', ' ') || 'room'}` : undefined}>
          <select value={form.room_id} onChange={(e) => set('room_id', e.target.value)} required disabled={!driveId}>
            <option value="">{driveId ? 'Select a room' : 'Choose a drive first'}</option>
            {(rooms.data || []).map((r) => {
              const b = busyIn(r);
              return <option key={r.room_id} value={r.room_id} disabled={r.status !== 'active'}>
                {roomLabel(r)} · {r.capacity} seats{r.status !== 'active' ? ' · maintenance' : b.length ? ` · busy ${timeOf(b[0].start_time)}–${timeOf(b[0].end_time)}` : ' · free'}
              </option>;
            })}
          </select>
        </Field>
        <Field label="Start time" hint="Campus hours 08:00–20:00; rooms need a 15-minute gap between bookings."><input type="time" min="08:00" max="19:45" value={form.start} onChange={(e) => set('start', e.target.value)} required /></Field>
        <Field label="End time"><input type="time" min="08:15" max="20:00" value={form.end} onChange={(e) => set('end', e.target.value)} required /></Field>
        <Field label="Expected students"><input type="number" min="1" value={form.expected_students} onChange={(e) => set('expected_students', e.target.value)} required /></Field>
        <Field label="Interview panel size"><input type="number" min="1" max="50" value={form.panel_size} onChange={(e) => set('panel_size', e.target.value)} required /></Field>
        {isOfficer && (
          <Field label="Priority" hint="Higher-priority bookings are never displaced by lower-priority ones">
            <select value={form.priority} onChange={(e) => set('priority', e.target.value)}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select>
          </Field>
        )}
        {form.start >= form.end && <p className="form-error">End time must be after the start time.</p>}
        {room && Number(form.expected_students) > room.capacity && <p className="form-error">This room seats {room.capacity}; you expect {form.expected_students}.</p>}

        {problem && (
          <div className="conflict-box" role="alert">
            <b><AlertTriangle size={16} /> This request can't be saved as it is</b>
            <ul>{Object.entries(problem.conflicts.reduce((m, c) => ({ ...m, [c.type]: (m[c.type] || 0) + 1 }), {})).map(([type, n]) => <li key={type}><Status value={type} /> {CONFLICT_TEXT[type] || type}{n > 1 ? ` (${n} bookings)` : ''}</li>)}</ul>
            {problem.alternatives?.length > 0 && (
              <div><small>Free rooms at this time that fit:</small>
                <div className="chips">{problem.alternatives.map((a) => (
                  <button type="button" key={a.room_id} className="chip" onClick={() => set('room_id', a.room_id)}>{roomLabel(a)} · {a.capacity} seats</button>
                ))}</div>
              </div>
            )}
            {problem.cascade_preview?.feasible && (
              <div className="cascade-offer">
                <GitBranch size={16} />
                <div>
                  <b>Or keep this room and move the existing booking{problem.cascade_preview.moves > 1 ? 's' : ''}</b>
                  <p>{problem.cascade_preview.moves} booking{problem.cascade_preview.moves > 1 ? 's' : ''} would be relocated to other rooms. Nothing changes until a Placement Officer approves.</p>
                  <button type="button" className="btn tiny" disabled={busy} onClick={() => submit(true)}><GitBranch size={14} /> Request room change</button>
                </div>
              </div>
            )}
            {problem.cascade_preview && !problem.cascade_preview.feasible && <p className="muted">Moving existing bookings isn't possible: {problem.cascade_preview.reason}.</p>}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !valid}>{busy ? <Loader2 size={16} className="spin" /> : <CheckCircle2 size={16} />} {isOfficer ? 'Book room' : 'Submit request'}</button>
        </div>
      </form>
    </Modal>
  );
}

function AssignStudents({ booking, onClose, onDone }) {
  const [ids, setIds] = useState('');
  const roster = useFetch(`/bookings/${booking.booking_id}/students`);
  const [busy, setBusy] = useState(false);
  async function save(e) {
    e.preventDefault(); setBusy(true);
    try {
      const { data } = await api.post(`/bookings/${booking.booking_id}/students`, { student_ids: ids.split(/[\s,]+/).filter(Boolean) });
      toast.success(`${data.assigned} student(s) assigned (${data.total_assigned}/${data.capacity})`);
      setIds(''); roster.reload(); onDone();
    } catch (err) { toast.error(errMsg(err)); } finally { setBusy(false); }
  }
  return (
    <Modal title={`Students · ${booking.company_name}`} onClose={onClose}>
      <p className="muted">{fmtRange(booking.start_time, booking.end_time)} · {roomLabel(booking)} · {roster.data?.length ?? 0}/{booking.expected_students} assigned</p>
      <form className="form-grid" onSubmit={save}>
        <Field label="Add students by ID" hint="Separate several IDs with commas, e.g. S00012, S00044. Overlapping interviews are rejected.">
          <input value={ids} onChange={(e) => setIds(e.target.value)} placeholder="S00012, S00044" required />
        </Field>
        <div className="modal-actions"><button className="btn primary" disabled={busy}>Assign</button></div>
      </form>
      <Table loading={roster.loading} rows={roster.data || []} empty="No students assigned yet" columns={[{ label: 'ID', key: 'student_id' }, { label: 'Name', key: 'name' }, { label: 'Roll no.', key: 'roll_no' }, { label: 'Dept', key: 'department' }]} />
    </Modal>
  );
}

export default function Bookings({ user, refreshKey, onChanged }) {
  const isOfficer = user.role === 'placement_officer';
  const [status, setStatus] = useState(isOfficer ? 'pending' : '');
  const params = useMemo(() => (status ? { status } : {}), [status]);
  const list = useList('/bookings', params);
  const [modal, setModal] = useState(null); // {type, booking}
  useEffect(() => { if (refreshKey) list.reload(); }, [refreshKey]); // eslint-disable-line

  const done = () => { setModal(null); list.reload(); onChanged?.(); };
  const act = (fn, okMsg) => async () => {
    try { const { data } = await fn(); toast.success(okMsg || data?.message || 'Done'); done(); } catch (e) { toast.error(errMsg(e)); setModal(null); list.reload(); }
  };

  const cols = [
    { label: 'Company / role', render: (r) => <><b>{r.company_name}</b><small>{r.job_role}</small></> },
    { label: 'When', render: (r) => fmtRange(r.start_time, r.end_time) },
    { label: 'Room', render: (r) => <>{roomLabel(r)}<small>{r.capacity} seats</small></> },
    { label: 'Students', key: 'expected_students' },
    { label: 'Status', render: (r) => <Status value={r.status} /> },
    { label: 'Actions', render: (r) => {
      const live = ['pending', 'confirmed'].includes(r.status);
      return (
        <div className="row-actions">
          {isOfficer && r.status === 'pending' && <button className="btn tiny approve" onClick={() => setModal({ type: 'confirm', booking: r })}>Confirm</button>}
          {isOfficer && r.status === 'pending' && <button className="btn tiny reject" onClick={() => setModal({ type: 'decline', booking: r })}>Decline</button>}
          {isOfficer && live && <button className="btn tiny ghost" title="Look for a room clash and propose a fix" onClick={() => setModal({ type: 'analyze', booking: r })}>Check clash</button>}
          {isOfficer && live && <button className="btn tiny ghost" onClick={() => setModal({ type: 'students', booking: r })}><Users size={13} /> Students</button>}
          {live && (isOfficer ? r.status === 'confirmed' : true) && <button className="btn tiny reject" onClick={() => setModal({ type: 'cancel', booking: r })}>Cancel</button>}
        </div>
      );
    } },
  ];

  const tabs = isOfficer ? [['pending', 'Needs review'], ['confirmed', 'Confirmed'], ['', 'All'], ['completed', 'Completed'], ['cancelled', 'Cancelled']]
    : [['', 'All'], ['pending', 'Awaiting confirmation'], ['confirmed', 'Confirmed'], ['cancelled', 'Cancelled']];
  const b = modal?.booking;
  return (
    <section className="panel">
      <PanelTitle eyebrow={isOfficer ? 'ROOM ALLOCATION' : 'MY REQUESTS'} title={isOfficer ? 'Bookings' : 'My room requests'}
        subtitle={isOfficer ? 'Confirm recruiter requests, check clashes and manage interview rooms.' : 'Track your requests. Your room is shown once the Placement Officer confirms it.'}
        action={<button className="btn primary" onClick={() => setModal({ type: 'new' })}><Plus size={16} /> {isOfficer ? 'New booking' : 'Request a room'}</button>} />
      <Tabs value={status} onChange={setStatus} items={tabs} />
      <SearchBar value={list.q} onChange={list.setQ} placeholder="Search company, role, room or booking ID" />
      <Table rows={list.rows} loading={list.loading} columns={cols} rowKey={(r) => r.booking_id} empty={status === 'pending' && isOfficer ? 'No requests need review 🎉' : 'No bookings found'} />
      <Pager {...list} />

      {modal?.type === 'new' && <BookingForm role={user.role} onClose={() => setModal(null)} onDone={done} />}
      {modal?.type === 'students' && <AssignStudents booking={b} onClose={() => setModal(null)} onDone={() => list.reload()} />}
      {modal?.type === 'confirm' && <ConfirmModal title="Confirm booking" confirmLabel="Confirm booking" message={`Confirm ${b.company_name}'s interview in room ${roomLabel(b)} on ${fmtDate(b.start_time)}? The recruiter will see the room immediately.`} onClose={() => setModal(null)} onConfirm={act(() => api.post(`/bookings/${b.booking_id}/confirm`), 'Booking confirmed')} />}
      {modal?.type === 'decline' && <ConfirmModal danger title="Decline request" confirmLabel="Decline" message={`Decline ${b.company_name}'s request? The slot will be freed.`} onClose={() => setModal(null)} onConfirm={act(() => api.post(`/bookings/${b.booking_id}/decline`), 'Request declined')} />}
      {modal?.type === 'cancel' && <ConfirmModal danger title="Cancel booking" confirmLabel="Cancel booking" message={`Cancel the ${b.company_name} booking on ${fmtDate(b.start_time)}? This cannot be undone.`} onClose={() => setModal(null)} onConfirm={act(() => api.post(`/bookings/${b.booking_id}/cancel`), 'Booking cancelled')} />}
      {modal?.type === 'analyze' && <ConfirmModal title="Check for a room clash" confirmLabel="Check now" message="Looks for other bookings overlapping this one and, if any, prepares a proposal to move them. Nothing is changed until you approve it under Cascade proposals." onClose={() => setModal(null)} onConfirm={act(() => api.post(`/bookings/${b.booking_id}/analyze`))} />}
    </section>
  );
}
