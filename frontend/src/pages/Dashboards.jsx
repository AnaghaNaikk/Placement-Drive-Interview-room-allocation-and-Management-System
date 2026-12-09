import React from 'react';
import { AlertTriangle, BriefcaseBusiness, Building2, CalendarDays, CheckCircle2, ChevronRight, Clock, DoorOpen, GitBranch, Plus, ShieldCheck, Users } from 'lucide-react';
import { Empty, PanelTitle, Stat, Status, Table, useFetch } from '../ui.jsx';
import { fmtDate, fmtDateTime, fmtRange, roleLabel, roomLabel } from '../format.js';

const Action = ({ label, desc, icon: Icon, onClick }) => (
  <button className="role-action blue" onClick={onClick}>
    <span className="role-action-icon"><Icon size={19} /></span>
    <span><b>{label}</b><small>{desc}</small></span>
    <ChevronRight size={16} />
  </button>
);
const Welcome = ({ kind, eyebrow, title, text, action }) => (
  <div className={`role-welcome ${kind}`}>
    <div><p className="eyebrow">{eyebrow}</p><h2>{title}</h2><p>{text}</p></div>
    {action}
  </div>
);
const Loading = () => <div className="panel"><p className="muted">Loading your dashboard…</p></div>;
const Failed = () => <div className="panel"><Empty icon={AlertTriangle} title="Dashboard unavailable">Please refresh. If this keeps happening, contact the administrator.</Empty></div>;

export function AdminDashboard({ user, go }) {
  const { data: d, loading, error } = useFetch('/dashboard');
  if (loading) return <Loading />;
  if (error || !d) return <Failed />;
  const n = (r) => d.byRole.find((x) => x.role === r)?.count ?? 0;
  return (
    <div className="role-dashboard admin-dashboard">
      <Welcome kind="admin" eyebrow="ADMINISTRATION" title={`Welcome, ${user.name}`} text="Manage who can use the system and which role they hold."
        action={<button className="btn primary" onClick={() => go('users')}><Users size={16} /> Manage users</button>} />
      <div className="stat-grid">
        <Stat icon={Users} label="Registered users" value={d.users} tone="blue" />
        <Stat icon={ShieldCheck} label="Admins" value={n('admin')} tone="purple" />
        <Stat icon={CheckCircle2} label="Placement officers" value={n('placement_officer')} tone="green" />
        <Stat icon={BriefcaseBusiness} label="Recruiters" value={n('recruiter')} tone="orange" />
        <Stat icon={Users} label="Students" value={n('student')} tone="teal" />
      </div>
      <div className="panel">
        <PanelTitle eyebrow="SYSTEM OVERVIEW" title="Records in the system" subtitle="Totals only — booking and drive details are handled by the placement team." />
        <div className="overview-pills">
          <span><b>{d.companies}</b> companies</span><span><b>{d.drives}</b> placement drives</span>
          <span><b>{d.rooms}</b> rooms</span><span><b>{d.bookings}</b> bookings</span><span><b>{d.students}</b> student records</span>
        </div>
      </div>
      <div className="panel">
        <PanelTitle eyebrow="QUICK ACCESS" title="Account tasks" />
        <div className="role-action-grid">
          <Action label="Create a recruiter account" desc="Link a recruiter to their company" icon={Plus} onClick={() => go('users')} />
          <Action label="Review user roles" desc="Search users and change roles" icon={ShieldCheck} onClick={() => go('users')} />
        </div>
      </div>
    </div>
  );
}

export function OfficerDashboard({ user, go }) {
  const { data: d, loading, error } = useFetch('/dashboard');
  const props = useFetch('/cascades', { pageSize: 5 });
  const bookings = useFetch('/bookings', { status: 'pending', pageSize: 5 });
  if (loading) return <Loading />;
  if (error || !d) return <Failed />;
  const propRows = props.data?.rows || [];
  const groups = [...new Set(propRows.map((p) => p.trigger_booking_id))];
  return (
    <div className="role-dashboard officer-dashboard">
      <Welcome kind="officer" eyebrow="PLACEMENT OFFICE" title={`Welcome, ${user.name}`} text="Review booking requests, resolve clashes and decide on room changes."
        action={<button className="btn primary" onClick={() => go('cascades')}>Review proposals <ChevronRight size={16} /></button>} />
      <div className="stat-grid">
        <Stat icon={BriefcaseBusiness} label="Placement drives" value={d.drives} tone="purple" hint={`${d.upcomingDrives} upcoming`} />
        <Stat icon={Building2} label="Companies" value={d.companies} tone="teal" />
        <Stat icon={DoorOpen} label="Rooms" value={d.rooms} tone="blue" hint={`${d.roomsInMaintenance} in maintenance`} />
        <Stat icon={CalendarDays} label="Confirmed bookings" value={d.confirmedBookings} tone="green" />
        <Stat icon={Clock} label="Pending requests" value={d.pendingBookings} tone="orange" />
        <Stat icon={AlertTriangle} label="Open conflicts" value={d.openConflicts} tone="pink" />
      </div>
      <div className="role-columns">
        <section className="panel">
          <PanelTitle eyebrow="ACTION REQUIRED" title={`Cascade proposals awaiting you${props.data?.total ? ` (${props.data.total})` : ''}`}
            action={<button className="btn ghost" onClick={() => go('cascades')}>Review all</button>} />
          {groups.length ? (
            <div>{groups.slice(0, 5).map((g) => {
              const rows = propRows.filter((p) => p.trigger_booking_id === g);
              return (
                <div className="mini-record" key={g}>
                  <span className="mini-icon purple"><GitBranch size={17} /></span>
                  <div><b>{rows[0].trigger_company || 'Room change'}</b><small>{rows.length} booking{rows.length > 1 ? 's' : ''} would change</small></div>
                  <Status value={rows[0].status} />
                </div>
              );
            })}</div>
          ) : <Empty icon={CheckCircle2} title="All clear">No proposals are waiting for a decision.</Empty>}
        </section>
        <section className="panel">
          <PanelTitle eyebrow="REQUESTS" title="Pending booking requests" action={<button className="btn ghost" onClick={() => go('bookings')}>Open bookings</button>} />
          <Table loading={bookings.loading} rows={(bookings.data?.rows || []).slice(0, 5)} empty="No pending requests"
            columns={[{ label: 'Company', key: 'company_name' }, { label: 'When', render: (r) => fmtRange(r.start_time, r.end_time) }, { label: 'Room', render: (r) => roomLabel(r) }]} />
        </section>
      </div>
      <div className="panel">
        <PanelTitle eyebrow="SHORTCUTS" title="Work areas" />
        <div className="role-action-grid">
          <Action label="Bookings" desc="Confirm requests, check clashes" icon={CalendarDays} onClick={() => go('bookings')} />
          <Action label="Rooms" desc="Availability and maintenance" icon={DoorOpen} onClick={() => go('rooms')} />
          <Action label="Conflicts" desc="Scan and resolve clashes" icon={AlertTriangle} onClick={() => go('conflicts')} />
          <Action label="Placement drives" desc="Create and manage drives" icon={BriefcaseBusiness} onClick={() => go('drives')} />
        </div>
      </div>
    </div>
  );
}

export function RecruiterDashboard({ user, go, requestRoom }) {
  const { data: d, loading, error } = useFetch('/dashboard');
  const bookings = useFetch('/bookings', { pageSize: 6 });
  const notes = useFetch('/notifications');
  if (loading) return <Loading />;
  if (error || !d) return <Failed />;
  if (!d.companies.length) {
    return (
      <div className="role-dashboard">
        <Welcome kind="recruiter" eyebrow="RECRUITER WORKSPACE" title={`Welcome, ${user.name}`} text="Your account is not linked to a company yet." />
        <div className="panel"><Empty icon={Building2} title="No company linked">Ask the administrator to create your account with your company's email domain.</Empty></div>
      </div>
    );
  }
  const n = (s) => d.bookings.find((b) => b.status === s)?.count ?? 0;
  return (
    <div className="role-dashboard recruiter-dashboard">
      <Welcome kind="recruiter" eyebrow={d.companies.join(' · ').toUpperCase()} title={`Welcome, ${user.name}`} text="Request interview rooms for your drives and track their status."
        action={<button className="btn primary" onClick={requestRoom}><Plus size={16} /> Request a room</button>} />
      <div className="stat-grid">
        <Stat icon={BriefcaseBusiness} label="My drives" value={d.drives} tone="purple" />
        <Stat icon={CheckCircle2} label="Confirmed" value={n('confirmed')} tone="green" />
        <Stat icon={Clock} label="Awaiting confirmation" value={n('pending')} tone="orange" />
        <Stat icon={CalendarDays} label="Upcoming interviews" value={d.upcomingInterviews} tone="blue" />
      </div>
      <div className="role-columns">
        <section className="panel">
          <PanelTitle eyebrow="MY REQUESTS" title="Recent bookings" action={<button className="btn ghost" onClick={() => go('bookings')}>View all</button>} />
          <Table loading={bookings.loading} rows={bookings.data?.rows || []} empty="No bookings yet — request a room to get started."
            columns={[
              { label: 'Role', key: 'job_role' }, { label: 'When', render: (r) => fmtRange(r.start_time, r.end_time) },
              { label: 'Room', render: (r) => (r.status === 'confirmed' ? roomLabel(r) : '—') }, { label: 'Status', render: (r) => <Status value={r.status} /> },
            ]} />
        </section>
        <section className="panel">
          <PanelTitle eyebrow="UPDATES" title="Notifications" action={<button className="btn ghost" onClick={() => go('notifications')}>View all</button>} />
          {(notes.data || []).length ? (notes.data.slice(0, 4).map((x, i) => (
            <div className="mini-record" key={i}><span className="mini-icon orange"><AlertTriangle size={17} /></span><div><small>{x.message}</small></div></div>
          ))) : <Empty icon={CheckCircle2} title="No updates">Nothing needs your attention.</Empty>}
        </section>
      </div>
    </div>
  );
}

export function StudentDashboard({ user, go }) {
  const { data: d, loading, error } = useFetch('/dashboard');
  const sched = useFetch('/my/schedule');
  const drives = useFetch('/my/drives');
  const notes = useFetch('/notifications');
  if (loading) return <Loading />;
  if (error || !d) return <Failed />;
  if (!d.profile) return <div className="role-dashboard"><div className="panel"><Empty icon={Users} title="No student profile">Your account is not linked to a student record. Please contact the placement office.</Empty></div></div>;
  const upcoming = (sched.data?.bookings || []).filter((b) => b.status !== 'cancelled' && String(b.start_time) >= String(sched.data.now)).slice(0, 4);
  return (
    <div className="role-dashboard student-dashboard">
      <Welcome kind="student" eyebrow="STUDENT PORTAL" title={`Welcome, ${user.name}`} text="Your interviews, eligible opportunities and schedule updates."
        action={<button className="btn primary" onClick={() => go('my-schedule')}>My interviews <ChevronRight size={16} /></button>} />
      <div className="stat-grid">
        <Stat icon={CalendarDays} label="My interviews" value={d.interviews} tone="teal" />
        <Stat icon={Clock} label="Next interview" value={d.nextInterview ? fmtDate(d.nextInterview) : 'None scheduled'} tone="blue" hint={d.nextInterview ? fmtDateTime(d.nextInterview) : undefined} />
        <Stat icon={BriefcaseBusiness} label="Drives I'm eligible for" value={d.eligibleDrives} tone="purple" />
      </div>
      <div className="role-columns">
        <section className="panel">
          <PanelTitle eyebrow="SCHEDULE" title="Upcoming interviews" action={<button className="btn ghost" onClick={() => go('my-schedule')}>Full schedule</button>} />
          <Table loading={sched.loading} rows={upcoming} empty="No upcoming interviews."
            columns={[{ label: 'Company', key: 'company_name' }, { label: 'When', render: (r) => fmtRange(r.start_time, r.end_time) }, { label: 'Room', render: (r) => roomLabel(r) }, { label: 'Status', render: (r) => <Status value={r.status} /> }]} />
        </section>
        <section className="panel">
          <PanelTitle eyebrow="OPPORTUNITIES" title="Eligible drives" action={<button className="btn ghost" onClick={() => go('my-drives')}>See all</button>} />
          {(drives.data?.eligible || []).slice(0, 4).map((x) => (
            <div className="mini-record" key={x.drive_id}>
              <span className="mini-icon purple"><BriefcaseBusiness size={17} /></span>
              <div><b>{x.company_name}</b><small>{x.job_role} · {fmtDate(x.drive_date)}</small></div>
            </div>
          ))}
          {!drives.loading && !(drives.data?.eligible || []).length && <Empty title="No eligible drives right now" />}
        </section>
      </div>
      {(notes.data || []).length > 0 && (
        <div className="panel">
          <PanelTitle eyebrow="UPDATES" title="Schedule changes" action={<button className="btn ghost" onClick={() => go('notifications')}>View all</button>} />
          {notes.data.slice(0, 3).map((x, i) => <div className="mini-record" key={i}><span className="mini-icon orange"><AlertTriangle size={17} /></span><div><small>{x.message}</small></div></div>)}
        </div>
      )}
    </div>
  );
}
