import React, { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { AlertTriangle, BriefcaseBusiness, CalendarDays, CheckCircle2, KeyRound, Plus, Users } from 'lucide-react';
import { api, errMsg } from '../api.js';
import { Empty, Field, Modal, PanelTitle, Pager, SearchBar, Status, Table, Tabs, useFetch, useList } from '../ui.jsx';
import { fmtClock, fmtDate, fmtDateTime, fmtRange, roleLabel, roomLabel } from '../format.js';

// ---------------------------------------------------------------- Admin: user accounts
export function UsersPage({ user }) {
  const [role, setRole] = useState('');
  const params = useMemo(() => (role ? { role } : {}), [role]);
  const list = useList('/users', params, 20);
  const companies = useFetch('/companies');
  const [modal, setModal] = useState(null);
  const [kind, setKind] = useState('recruiter');
  const [companyId, setCompanyId] = useState('');
  const [busy, setBusy] = useState(false);
  const company = (companies.data || []).find((c) => c.company_id === companyId);

  async function create(e) {
    e.preventDefault(); setBusy(true);
    const v = Object.fromEntries(new FormData(e.currentTarget).entries());
    try {
      const { data } = await api.post('/users', { ...v, role: kind, company_id: kind === 'recruiter' ? companyId : undefined });
      toast.success(`Account created${data.company ? ` for ${data.company}` : ''}. User ID: ${data.user_id}`, { duration: 8000 });
      setModal(null); list.reload();
    } catch (err) { toast.error(errMsg(err)); } finally { setBusy(false); }
  }
  async function changeRole(u, newRole) {
    try { await api.patch(`/users/${u.user_id}/role`, { role: newRole }); toast.success(`${u.name} is now ${roleLabel(newRole)}`); list.reload(); } catch (e) { toast.error(errMsg(e)); list.reload(); }
  }
  async function reset(e) {
    e.preventDefault(); setBusy(true);
    try { await api.post(`/users/${modal.user.user_id}/reset-password`, { password: new FormData(e.currentTarget).get('password') }); toast.success('Password reset'); setModal(null); } catch (err) { toast.error(errMsg(err)); } finally { setBusy(false); }
  }

  return (
    <section className="panel">
      <PanelTitle eyebrow="ACCESS CONTROL" title="User accounts" subtitle="Create recruiter and staff accounts and manage roles."
        action={<button className="btn primary" onClick={() => { setModal({ type: 'create' }); setKind('recruiter'); setCompanyId(''); }}><Plus size={16} /> Create account</button>} />
      <Tabs value={role} onChange={setRole} items={[['', 'All'], ['student', 'Students'], ['recruiter', 'Recruiters'], ['placement_officer', 'Placement officers'], ['admin', 'Admins']]} />
      <SearchBar value={list.q} onChange={list.setQ} placeholder="Search name, email or user ID" />
      <Table rows={list.rows} loading={list.loading} rowKey={(r) => r.user_id}
        columns={[
          { label: 'User ID', key: 'user_id' }, { label: 'Name', key: 'name' }, { label: 'Email', key: 'email' },
          { label: 'Role', render: (r) => (r.role === 'student' || r.user_id === user.user_id
            ? <Status value={r.role} />
            : <select className="inline-select" value={r.role} aria-label={`Role for ${r.name}`} onChange={(e) => changeRole(r, e.target.value)}>
              {['admin', 'placement_officer', 'recruiter'].map((x) => <option key={x} value={x}>{roleLabel(x)}</option>)}</select>) },
          { label: '', render: (r) => <button className="btn tiny ghost" onClick={() => setModal({ type: 'reset', user: r })}><KeyRound size={13} /> Reset password</button> },
        ]} />
      <Pager {...list} />
      {modal?.type === 'create' && (
        <Modal title="Create account" onClose={() => setModal(null)}>
          <form className="form-grid" onSubmit={create}>
            <Field label="Role"><select value={kind} onChange={(e) => setKind(e.target.value)}><option value="recruiter">Recruiter</option><option value="placement_officer">Placement Officer</option><option value="admin">Admin</option></select></Field>
            {kind === 'recruiter' && (
              <Field label="Company" hint={company ? `Email must end with @${company.email_domain}` : 'The recruiter only ever sees this company\'s drives and bookings'}>
                <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} required><option value="">Select company</option>{(companies.data || []).map((c) => <option key={c.company_id} value={c.company_id}>{c.company_name}</option>)}</select>
              </Field>
            )}
            <Field label="Full name"><input name="name" required /></Field>
            <Field label="Email"><input name="email" type="email" required placeholder={company ? `name@${company.email_domain}` : ''} /></Field>
            <Field label="Phone"><input name="phone" /></Field>
            <Field label="Initial password" hint="At least 8 characters. Ask them to change it after first sign-in."><input name="password" type="password" minLength="8" required autoComplete="new-password" /></Field>
            <div className="modal-actions"><button type="button" className="btn ghost" onClick={() => setModal(null)}>Cancel</button><button className="btn primary" disabled={busy}>Create account</button></div>
          </form>
        </Modal>
      )}
      {modal?.type === 'reset' && (
        <Modal title={`Reset password · ${modal.user.name}`} onClose={() => setModal(null)}>
          <form className="form-grid" onSubmit={reset}>
            <Field label="New password" hint="At least 8 characters"><input name="password" type="password" minLength="8" required autoComplete="new-password" /></Field>
            <div className="modal-actions"><button type="button" className="btn ghost" onClick={() => setModal(null)}>Cancel</button><button className="btn primary" disabled={busy}>Reset password</button></div>
          </form>
        </Modal>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- Student pages
export function MySchedule() {
  const { data, loading, error } = useFetch('/my/schedule');
  const [tab, setTab] = useState('upcoming');
  const [page, setPage] = useState(1);
  const SIZE = 15;
  const now = String(data?.now || '');
  const all = data?.bookings || [];
  const rows = useMemo(() => {
    const isOn = (b) => b.status !== 'cancelled';
    const upcoming = all.filter((b) => isOn(b) && String(b.start_time) >= now);
    const past = all.filter((b) => isOn(b) && String(b.start_time) < now).reverse(); // most recent first
    const cancelled = all.filter((b) => b.status === 'cancelled');
    return { upcoming, past, cancelled };
  }, [all, now]);
  const shown = rows[tab] || [];
  useEffect(() => setPage(1), [tab]);
  return (
    <section className="panel">
      <PanelTitle eyebrow="MY INTERVIEWS" title="My interview schedule" subtitle="Date, time and room for each interview you are assigned to." />
      <Tabs value={tab} onChange={setTab} items={[['upcoming', 'Upcoming', rows.upcoming.length], ['past', 'Past', rows.past.length], ['cancelled', 'Cancelled', rows.cancelled.length]]} />
      {error ? <Empty title="Could not load your schedule">Please refresh the page.</Empty> : (
        <>
          <Table loading={loading} rows={shown.slice((page - 1) * SIZE, page * SIZE)} rowKey={(r) => r.booking_id} empty={tab === 'upcoming' ? 'No upcoming interviews. Check Eligible drives for opportunities.' : 'Nothing to show'}
            columns={[
              { label: 'Company', render: (r) => <><b>{r.company_name}</b><small>{r.job_role}</small></> },
              { label: 'Date', render: (r) => fmtDate(r.start_time) }, { label: 'Time', render: (r) => `${String(r.start_time).slice(11, 16)}–${String(r.end_time).slice(11, 16)}` },
              { label: 'Room', render: (r) => (r.status === 'pending' ? <small>To be confirmed</small> : <>{roomLabel(r)}<small>{r.building ? `Building ${r.building}` : ''}{r.floor != null ? ` · Floor ${r.floor}` : ''}</small></>) },
              { label: 'Status', render: (r) => <Status value={r.status} /> },
            ]} />
          <Pager page={page} setPage={setPage} total={shown.length} pageSize={SIZE} />
        </>
      )}
    </section>
  );
}

export function MyDrives() {
  const { data, loading } = useFetch('/my/drives');
  const [tab, setTab] = useState('eligible');
  const rows = tab === 'eligible' ? data?.eligible : data?.other;
  return (
    <section className="panel">
      <PanelTitle eyebrow="OPPORTUNITIES" title="Placement drives" subtitle="Upcoming drives, matched to your CGPA and department." />
      <Tabs value={tab} onChange={setTab} items={[['eligible', 'Eligible for me', data?.eligible.length], ['other', 'Not eligible', data?.other.length]]} />
      <Table loading={loading} rows={rows || []} rowKey={(r) => r.drive_id} empty="No drives in this list"
        columns={[
          { label: 'Company', render: (r) => <><b>{r.company_name}</b><small>{r.industry}</small></> }, { label: 'Role', key: 'job_role' },
          { label: 'Date', render: (r) => fmtDate(r.drive_date) }, { label: 'Time', render: (r) => `${fmtClock(r.start_time)} – ${fmtClock(r.end_time)}` },
          tab === 'eligible' ? { label: 'Requirements', render: (r) => `${r.min_cgpa ? `CGPA ≥ ${r.min_cgpa}` : 'No CGPA cut-off'} · ${r.allowed_departments?.replaceAll(',', ', ') || 'All departments'}` }
            : { label: 'Why not', render: (r) => r.reasons.join('; ') },
        ]} />
    </section>
  );
}

export function Notifications() {
  const { data, loading } = useFetch('/notifications');
  return (
    <section className="panel">
      <PanelTitle eyebrow="UPDATES" title="Notifications" subtitle="Changes that affect your interviews or bookings." />
      {loading ? <p className="muted">Loading…</p> : !(data || []).length ? <Empty icon={CheckCircle2} title="You're all caught up">Schedule changes will appear here.</Empty> : (
        <div className="note-list">{data.map((n, i) => (
          <div className="mini-record" key={i}><span className="mini-icon orange"><AlertTriangle size={17} /></span><div><b>{n.message}</b><small>{fmtDateTime(n.at)}</small></div></div>
        ))}</div>
      )}
    </section>
  );
}

export function Profile() {
  const { data: p, loading } = useFetch('/my/profile');
  if (loading) return <section className="panel"><p className="muted">Loading…</p></section>;
  if (!p) return <section className="panel"><Empty icon={Users} title="No student profile linked" /></section>;
  const row = (k, v) => <div className="room-meta" key={k}><span>{k}</span><b>{v ?? '—'}</b></div>;
  return (
    <section className="panel profile-card">
      <PanelTitle eyebrow="MY DETAILS" title={p.name} />
      {row('Student ID', p.student_id)}{row('Roll number', p.roll_no)}{row('Department', p.department)}{row('Year', p.year)}{row('CGPA', p.cgpa)}{row('Email', p.email)}{row('Phone', p.phone)}
    </section>
  );
}
