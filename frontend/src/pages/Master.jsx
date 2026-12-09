import React, { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { AlertTriangle, DoorOpen, FileDown, FileText, Plus, ScanSearch } from 'lucide-react';
import { api, errMsg } from '../api.js';
import { ConfirmModal, Empty, Field, Modal, PanelTitle, Pager, SearchBar, Status, Table, Tabs, useFetch, useList } from '../ui.jsx';
import { fmtClock, fmtDate, fmtDateTime, roomLabel, timeOf, today } from '../format.js';

function useSave(onDone) {
  const [busy, setBusy] = useState(false);
  return [busy, async (fn, ok) => {
    setBusy(true);
    try { await fn(); toast.success(ok); onDone(); } catch (e) { toast.error(errMsg(e, 'Could not save')); } finally { setBusy(false); }
  }];
}
const formValues = (e) => Object.fromEntries(new FormData(e.currentTarget).entries());

// ---------------------------------------------------------------- Rooms
export function Rooms({ user }) {
  const officer = user.role === 'placement_officer';
  const [date, setDate] = useState(today());
  const { data, loading, reload } = useFetch('/rooms', { date });
  const [q, setQ] = useState('');
  const [modal, setModal] = useState(null);
  const rooms = useMemo(() => (data || []).filter((r) => !q || Object.values(r).some((v) => typeof v !== 'object' && String(v ?? '').toLowerCase().includes(q.toLowerCase()))), [data, q]);
  const [busy, save] = useSave(() => { setModal(null); reload(); });
  const call = (fn, ok) => async () => { try { const { data: d } = await fn(); toast.success(ok || d.message); reload(); } catch (e) { toast.error(errMsg(e)); } setModal(null); };

  return (
    <section className="panel">
      <PanelTitle eyebrow={officer ? 'ROOM MANAGEMENT' : 'AVAILABILITY'} title={`Rooms (${data?.length ?? 0})`}
        subtitle="See which interview rooms are free on a given day."
        action={officer && <button className="btn primary" onClick={() => setModal({ type: 'add' })}><Plus size={16} /> Add room</button>} />
      <div className="filters">
        <SearchBar value={q} onChange={setQ} placeholder="Search building, room, type…" />
        <Field label="Day"><input type="date" value={date} onChange={(e) => setDate(e.target.value || today())} /></Field>
      </div>
      {loading && !data ? <p className="muted">Loading rooms…</p> : !rooms.length ? <Empty icon={DoorOpen} title="No rooms match" /> : (
        <div className="room-grid">
          {rooms.map((r) => (
            <div className="room-card" key={r.room_id}>
              <div className="room-card-top"><div className="stat-icon blue"><DoorOpen /></div><Status value={r.status} /></div>
              <h3>Room {roomLabel(r)}</h3>
              <p>{r.building ? `Building ${r.building}` : 'Building not set'} · Floor {r.floor ?? '—'}</p>
              <div className="room-meta"><span>Capacity</span><b>{r.capacity} seats</b></div>
              <div className="room-meta"><span>Type</span><b>{r.room_type?.replaceAll('_', ' ') || '—'}</b></div>
              <div className="slots">
                {r.status !== 'active' ? <small>Not bookable</small> : r.slots?.length ? r.slots.map((s, i) => <span key={i} className="slot">{timeOf(s.start_time)}–{timeOf(s.end_time)}</span>) : <small className="free">Free all day</small>}
              </div>
              {officer && (
                <div className="row-actions">
                  <button className="btn tiny ghost" onClick={() => setModal({ type: 'edit', room: r })}>Edit</button>
                  {r.status === 'active' && <button className="btn tiny reject" onClick={() => setModal({ type: 'maint', room: r })}>Take out of service</button>}
                  {r.status === 'maintenance' && <button className="btn tiny" onClick={() => setModal({ type: 'activate', room: r })}>Return to service</button>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {(modal?.type === 'add' || modal?.type === 'edit') && (
        <Modal title={modal.type === 'add' ? 'Add room' : `Edit room ${roomLabel(modal.room)}`} onClose={() => setModal(null)}>
          <form className="form-grid" onSubmit={(e) => { e.preventDefault(); const v = formValues(e); save(() => (modal.type === 'add' ? api.post('/rooms', v) : api.put(`/rooms/${modal.room.room_id}`, { ...v, status: modal.room.status })), 'Room saved'); }}>
            <Field label="Building"><input name="building" defaultValue={modal.room?.building} required /></Field>
            <Field label="Floor"><input name="floor" type="number" defaultValue={modal.room?.floor ?? ''} /></Field>
            <Field label="Room number"><input name="room_number" defaultValue={modal.room?.room_number} required /></Field>
            <Field label="Capacity"><input name="capacity" type="number" min="1" defaultValue={modal.room?.capacity} required /></Field>
            <Field label="Room type"><input name="room_type" defaultValue={modal.room?.room_type || 'interview_room'} /></Field>
            <div className="modal-actions"><button type="button" className="btn ghost" onClick={() => setModal(null)}>Cancel</button><button className="btn primary" disabled={busy}>Save</button></div>
          </form>
        </Modal>
      )}
      {modal?.type === 'maint' && (
        <ConfirmModal danger title={`Take room ${roomLabel(modal.room)} out of service`} confirmLabel="Continue"
          message="If the room has future bookings, a relocation proposal is prepared for your approval first (see Cascade proposals). If it has none, it is taken out of service immediately."
          onClose={() => setModal(null)}
          onConfirm={async () => {
            try {
              const { data: p } = await api.post(`/rooms/${modal.room.room_id}/maintenance/propose`);
              if (p.proposal_count === 0) { await api.patch(`/rooms/${modal.room.room_id}/status`, { status: 'maintenance' }); toast.success('Room is now out of service'); }
              else toast.success(p.message, { duration: 6000 });
              reload();
            } catch (e) { toast.error(errMsg(e)); }
            setModal(null);
          }} />
      )}
      {modal?.type === 'activate' && <ConfirmModal title="Return room to service" message={`Make room ${roomLabel(modal.room)} bookable again?`} onClose={() => setModal(null)} onConfirm={call(() => api.patch(`/rooms/${modal.room.room_id}/status`, { status: 'active' }), 'Room is bookable again')} />}
    </section>
  );
}

// ---------------------------------------------------------------- Drives
export function Drives({ user }) {
  const officer = user.role === 'placement_officer';
  const [status, setStatus] = useState('scheduled');
  const params = useMemo(() => (status ? { status } : {}), [status]);
  const list = useList('/drives', params);
  const companies = useFetch('/companies', { all: 1 });
  const [modal, setModal] = useState(null);
  const [busy, save] = useSave(() => { setModal(null); list.reload(); });
  const d = modal?.drive;
  return (
    <section className="panel">
      <PanelTitle eyebrow={officer ? 'RECRUITMENT EVENTS' : 'MY COMPANY'} title={officer ? 'Placement drives' : 'My drives'}
        subtitle={officer ? 'Create and manage campus drives. Rooms are booked against a drive.' : 'Drives held for your company.'}
        action={officer && <button className="btn primary" onClick={() => setModal({ type: 'form' })}><Plus size={16} /> Add drive</button>} />
      <Tabs value={status} onChange={setStatus} items={[['scheduled', 'Scheduled'], ['completed', 'Completed'], ['cancelled', 'Cancelled'], ['', 'All']]} />
      <SearchBar value={list.q} onChange={list.setQ} placeholder="Search company, role or drive ID" />
      <Table rows={list.rows} loading={list.loading} rowKey={(r) => r.drive_id} empty="No drives found"
        columns={[
          ...(officer ? [{ label: 'Company', key: 'company_name' }] : []),
          { label: 'Job role', key: 'job_role' }, { label: 'Date', render: (r) => fmtDate(r.drive_date) },
          { label: 'Time', render: (r) => `${fmtClock(r.start_time)} – ${fmtClock(r.end_time)}` },
          { label: 'Min. CGPA', render: (r) => r.min_cgpa ?? 'None' }, { label: 'Departments', render: (r) => r.allowed_departments?.replaceAll(',', ', ') || 'All' },
          { label: 'Status', render: (r) => <Status value={r.status} /> },
          ...(officer ? [{ label: '', render: (r) => <button className="btn tiny ghost" onClick={() => setModal({ type: 'form', drive: r })}>Edit</button> }] : []),
        ]} />
      <Pager {...list} />
      {modal?.type === 'form' && (
        <Modal title={d ? 'Edit placement drive' : 'Create placement drive'} onClose={() => setModal(null)} wide>
          <form className="form-grid" onSubmit={(e) => { e.preventDefault(); const v = formValues(e); save(() => (d ? api.put(`/drives/${d.drive_id}`, v) : api.post('/drives', v)), 'Drive saved'); }}>
            <Field label="Company"><select name="company_id" defaultValue={d?.company_id || ''} required><option value="">Select company</option>{(companies.data?.rows || []).map((c) => <option key={c.company_id} value={c.company_id}>{c.company_name}</option>)}</select></Field>
            <Field label="Job role"><input name="job_role" defaultValue={d?.job_role} required /></Field>
            <Field label="Drive date"><input name="drive_date" type="date" defaultValue={String(d?.drive_date || '').slice(0, 10)} required /></Field>
            <Field label="Start time"><input name="start_time" type="time" defaultValue={fmtClock(d?.start_time) === '—' ? '' : fmtClock(d?.start_time)} /></Field>
            <Field label="End time"><input name="end_time" type="time" defaultValue={fmtClock(d?.end_time) === '—' ? '' : fmtClock(d?.end_time)} /></Field>
            <Field label="Minimum CGPA" hint="Leave blank for no minimum"><input name="min_cgpa" type="number" step="0.1" min="0" max="10" defaultValue={d?.min_cgpa ?? ''} /></Field>
            <Field label="Allowed departments" hint="Comma separated, e.g. CS, IT, ECE. Blank = all"><input name="allowed_departments" defaultValue={d?.allowed_departments || ''} /></Field>
            <Field label="Status"><select name="status" defaultValue={d?.status || 'scheduled'}><option value="scheduled">Scheduled</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option></select></Field>
            <div className="modal-actions"><button type="button" className="btn ghost" onClick={() => setModal(null)}>Cancel</button><button className="btn primary" disabled={busy}>Save drive</button></div>
          </form>
        </Modal>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- Companies
export function Companies() {
  const list = useList('/companies');
  const [modal, setModal] = useState(null);
  const [busy, save] = useSave(() => { setModal(null); list.reload(); });
  const c = modal?.company;
  return (
    <section className="panel">
      <PanelTitle eyebrow="COMPANY DIRECTORY" title="Companies" action={<button className="btn primary" onClick={() => setModal({})}><Plus size={16} /> Add company</button>} />
      <SearchBar value={list.q} onChange={list.setQ} placeholder="Search company or industry" />
      <Table rows={list.rows} loading={list.loading} rowKey={(r) => r.company_id} empty="No companies found"
        columns={[{ label: 'Company', key: 'company_name' }, { label: 'Contact', key: 'contact_person' }, { label: 'Email', key: 'email' }, { label: 'Phone', key: 'phone' }, { label: 'Industry', key: 'industry' },
          { label: '', render: (r) => <button className="btn tiny ghost" onClick={() => setModal({ company: r })}>Edit</button> }]} />
      <Pager {...list} />
      {modal && (
        <Modal title={c ? 'Edit company' : 'Add company'} onClose={() => setModal(null)}>
          <form className="form-grid" onSubmit={(e) => { e.preventDefault(); const v = formValues(e); save(() => (c ? api.put(`/companies/${c.company_id}`, v) : api.post('/companies', v)), 'Company saved'); }}>
            <Field label="Company name"><input name="company_name" defaultValue={c?.company_name} required /></Field>
            <Field label="Contact person"><input name="contact_person" defaultValue={c?.contact_person || ''} /></Field>
            <Field label="Email"><input name="email" type="email" defaultValue={c?.email || ''} /></Field>
            <Field label="Phone"><input name="phone" defaultValue={c?.phone || ''} /></Field>
            <Field label="Industry"><input name="industry" defaultValue={c?.industry || ''} /></Field>
            <div className="modal-actions"><button type="button" className="btn ghost" onClick={() => setModal(null)}>Cancel</button><button className="btn primary" disabled={busy}>Save</button></div>
          </form>
        </Modal>
      )}
    </section>
  );
}

export function MyCompany() {
  const { data, loading } = useFetch('/companies');
  return (
    <section className="panel">
      <PanelTitle eyebrow="MY COMPANY" title="Company details" />
      <Table rows={data || []} loading={loading} rowKey={(r) => r.company_id} empty="No company is linked to your account yet. Ask the administrator."
        columns={[{ label: 'Company', key: 'company_name' }, { label: 'Contact', key: 'contact_person' }, { label: 'Email', key: 'email' }, { label: 'Phone', key: 'phone' }, { label: 'Industry', key: 'industry' }]} />
    </section>
  );
}

// ---------------------------------------------------------------- Students
export function Students() {
  const list = useList('/students');
  return (
    <section className="panel">
      <PanelTitle eyebrow="STUDENT DIRECTORY" title="Students" />
      <SearchBar value={list.q} onChange={list.setQ} placeholder="Search name, roll number or student ID" />
      <Table rows={list.rows} loading={list.loading} rowKey={(r) => r.student_id}
        columns={[{ label: 'Student ID', key: 'student_id' }, { label: 'Name', render: (r) => r.name || '—' }, { label: 'Roll no.', key: 'roll_no' }, { label: 'Department', key: 'department' }, { label: 'Year', key: 'year' }, { label: 'CGPA', key: 'cgpa' }]} />
      <Pager {...list} />
    </section>
  );
}

// ---------------------------------------------------------------- Conflicts
export function Conflicts({ onChanged, go }) {
  const [view, setView] = useState('open');
  const [type, setType] = useState('');
  const params = useMemo(() => ({ view: view === 'open' ? undefined : 'resolved', type: type || undefined }), [view, type]);
  const list = useList('/conflicts', params);
  const [scanning, setScanning] = useState(false);
  async function scan() {
    setScanning(true);
    try { const { data } = await api.post('/conflicts/scan'); toast.success(data.message); list.reload(); onChanged?.(); } catch (e) { toast.error(errMsg(e)); } finally { setScanning(false); }
  }
  async function analyze(id) {
    try { const { data } = await api.post(`/bookings/${id}/analyze`); toast.success(data.message); onChanged?.(); if (data.proposal_count) go('cascades'); } catch (e) { toast.error(errMsg(e)); }
  }
  return (
    <section className="panel">
      <PanelTitle eyebrow="SCHEDULING" title="Conflicts" subtitle="Bookings that overlap in the same room, and other scheduling problems."
        action={<button className="btn ghost" onClick={scan} disabled={scanning}><ScanSearch size={16} /> {scanning ? 'Scanning…' : 'Scan for clashes'}</button>} />
      <Tabs value={view} onChange={setView} items={[['open', 'Open', view === 'open' ? list.total : undefined], ['resolved', 'Resolved']]} />
      <div className="filters">
        <Field label="Type">
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All types</option>
            {['room_clash', 'time_overlap', 'panel_unavailable', 'capacity_conflict', 'room_unavailable'].map((x) => <option key={x} value={x}>{x.replaceAll('_', ' ')}</option>)}
          </select>
        </Field>
      </div>
      {list.error && <p className="muted">Could not load conflicts. Please refresh.</p>}
      <Table rows={list.rows} loading={list.loading} rowKey={(r) => r.conflict_id} empty={view === 'open' ? 'No open conflicts. Use “Scan for clashes” to re-check.' : 'Nothing resolved yet'}
        columns={[
          { label: 'Type', render: (r) => <Status value={r.conflict_type} /> },
          { label: 'Booking', render: (r) => <><b>{r.company_name || r.booking_id || '—'}</b><small>{r.booking_id}</small></> },
          { label: 'Clashes with', render: (r) => <><b>{r.other_company_name || r.conflicting_booking_id || '—'}</b><small>{r.conflicting_booking_id}</small></> },
          { label: 'Detected', render: (r) => fmtDateTime(r.detected_at) },
          view === 'open'
            ? { label: '', render: (r) => r.conflict_type === 'room_clash' && r.booking_id && ['pending', 'confirmed'].includes(r.booking_status) && ['pending', 'confirmed'].includes(r.other_status)
              ? <button className="btn tiny" onClick={() => analyze(r.booking_id)}>Propose fix</button> : null }
            : { label: 'Resolution', render: (r) => r.resolution || '—' },
        ]} />
      <Pager {...list} />
    </section>
  );
}

// ---------------------------------------------------------------- Reports
export function Reports() {
  const { data, error } = useFetch('/reports/summary');
  const [exporting, setExporting] = useState('');
  const dl = (kind) => { setExporting(kind); return api.get(`/reports/export/${kind}`, { responseType: 'blob' }).then((r) => {
    const url = URL.createObjectURL(r.data); const a = document.createElement('a'); a.href = url; a.download = `${kind}-report.csv`; a.click(); URL.revokeObjectURL(url);
  }).catch(() => toast.error('Export failed')).finally(() => setExporting('')); };
  return (
    <section className="panel">
      <PanelTitle eyebrow="REPORTING" title="Reports and exports" subtitle="Download registers as CSV, or print this page to save a PDF."
        action={<button className="btn ghost" onClick={() => window.print()}><FileText size={16} /> Print / Save PDF</button>} />
      <div className="role-action-grid no-print">
        {['bookings', 'conflicts', 'cascades'].map((k) => (
          <button className="action-card" key={k} disabled={!!exporting} onClick={() => dl(k)}><FileDown size={18} /><b>Export {k}</b><small>{exporting === k ? 'Preparing file…' : 'Download CSV'}</small></button>
        ))}
      </div>
      {error && <p className="muted">Could not load the summary. Please refresh.</p>}
      <div className="role-columns">
        {[['Bookings by status', data?.bookingStatuses, 'status'], ['Conflicts by type', data?.conflictTypes, 'conflict_type'], ['Cascade proposals', data?.cascadeStatuses, 'status']].map(([title, rows, key]) => (
          <section key={title}><h3>{title}</h3>
            <Table rows={rows || []} loading={!data} rowKey={(r) => r[key]} columns={[{ label: 'Type', render: (r) => <Status value={r[key]} /> }, { label: 'Count', key: 'count' }]} /></section>
        ))}
      </div>
    </section>
  );
}
