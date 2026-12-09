import React, { useCallback, useEffect, useState } from 'react';
import toast, { Toaster } from 'react-hot-toast';
import {
  AlertTriangle, BellRing, BriefcaseBusiness, Building2, CalendarDays, DoorOpen, Eye, EyeOff, FileText, GitBranch,
  KeyRound, LayoutDashboard, LogOut, Menu, ShieldCheck, UserRound, Users,
} from 'lucide-react';
import { api, errMsg } from './api.js';
import { Field, Modal, useFetch } from './ui.jsx';
import { roleLabel } from './format.js';
import { AdminDashboard, OfficerDashboard, RecruiterDashboard, StudentDashboard } from './pages/Dashboards.jsx';
import Bookings, { BookingForm } from './pages/Bookings.jsx';
import Cascades from './pages/Cascades.jsx';
import { Companies, Conflicts, Drives, MyCompany, Reports, Rooms, Students } from './pages/Master.jsx';
import { MyDrives, MySchedule, Notifications, Profile, UsersPage } from './pages/People.jsx';

// What each role can open. The server enforces the same rules; this only decides what to show.
const NAV = {
  admin: [['overview', 'Overview', LayoutDashboard], ['users', 'User accounts', ShieldCheck]],
  placement_officer: [
    ['overview', 'Overview', LayoutDashboard], ['bookings', 'Bookings', CalendarDays], ['rooms', 'Rooms', DoorOpen], ['drives', 'Placement drives', BriefcaseBusiness],
    ['companies', 'Companies', Building2], ['students', 'Students', Users], ['conflicts', 'Conflicts', AlertTriangle], ['cascades', 'Cascade proposals', GitBranch], ['reports', 'Reports', FileText],
  ],
  recruiter: [
    ['overview', 'Overview', LayoutDashboard], ['bookings', 'My room requests', CalendarDays], ['rooms', 'Room availability', DoorOpen], ['drives', 'My drives', BriefcaseBusiness],
    ['company', 'My company', Building2], ['notifications', 'Notifications', BellRing],
  ],
  student: [
    ['overview', 'Overview', LayoutDashboard], ['my-schedule', 'My interviews', CalendarDays], ['my-drives', 'Placement drives', BriefcaseBusiness],
    ['notifications', 'Notifications', BellRing], ['profile', 'My profile', UserRound],
  ],
};

function Login({ onLogin }) {
  const [id, setId] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault(); setBusy(true);
    try {
      const { data } = await api.post('/auth/login', { email: id, password });
      try { localStorage.setItem('sps_token', data.token); localStorage.setItem('sps_user', JSON.stringify(data.user)); } catch { /* private mode */ }
      onLogin(data.user);
    } catch (err) { toast.error(errMsg(err, 'Unable to sign in')); } finally { setBusy(false); }
  }
  return (
    <main className="login-screen">
      <Toaster />
      <form className="login-card" onSubmit={submit}>
        <div className="brand-mark"><CalendarDays size={26} /></div>
        <p className="eyebrow">CAMPUS PLACEMENT OFFICE</p>
        <h1>Smart Placement Scheduler</h1>
        <p className="muted">Sign in to manage interview rooms and schedules.</p>
        <label>Email or User ID<input type="text" autoComplete="username" placeholder="you@college.edu or U00001" value={id} onChange={(e) => setId(e.target.value)} required autoFocus /></label>
        <label>Password
          <span className="pw-wrap">
            <input type={show ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            <button type="button" className="icon-btn" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'}>{show ? <EyeOff size={17} /> : <Eye size={17} />}</button>
          </span>
        </label>
        <button className="btn primary full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="login-help">Forgot your password? Contact the administrator.</p>
        {import.meta.env.DEV && <div className="demo-note">Developer note: run <b>npm run setup-demo</b> in the backend folder to create demo passwords.</div>}
      </form>
    </main>
  );
}

function ChangePassword({ onClose }) {
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault(); setBusy(true);
    const f = new FormData(e.currentTarget);
    if (f.get('new_password') !== f.get('confirm')) { setBusy(false); return toast.error('The new passwords do not match'); }
    try { await api.post('/auth/password', { current_password: f.get('current_password'), new_password: f.get('new_password') }); toast.success('Password changed'); onClose(); }
    catch (err) { toast.error(errMsg(err)); } finally { setBusy(false); }
  }
  return (
    <Modal title="Change password" onClose={onClose}>
      <form className="form-grid" onSubmit={submit}>
        <Field label="Current password"><input name="current_password" type="password" autoComplete="current-password" required /></Field>
        <Field label="New password" hint="At least 8 characters"><input name="new_password" type="password" minLength="8" autoComplete="new-password" required /></Field>
        <Field label="Repeat new password"><input name="confirm" type="password" minLength="8" autoComplete="new-password" required /></Field>
        <div className="modal-actions"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>Update password</button></div>
      </form>
    </Modal>
  );
}

export default function App() {
  const [user, setUser] = useState(() => { try { return JSON.parse(localStorage.getItem('sps_user')); } catch { return null; } });
  const [tab, setTab] = useState('overview');
  const [menu, setMenu] = useState(false);
  const [modal, setModal] = useState('');
  const [tick, setTick] = useState(0); // bump to refresh pages after a cross-page change

  const logout = useCallback(() => { try { localStorage.removeItem('sps_token'); localStorage.removeItem('sps_user'); } catch { /* ignore */ } setUser(null); setTab('overview'); }, []);
  useEffect(() => { window.addEventListener('sps-logout', logout); return () => window.removeEventListener('sps-logout', logout); }, [logout]);
  // Re-verify the stored session with the server (role may have changed since last visit).
  useEffect(() => {
    if (!user) return;
    api.get('/auth/me').then((r) => { if (r.data.user.role !== user.role) { setUser(r.data.user); setTab('overview'); } }).catch(() => {});
  }, []); // eslint-disable-line

  if (!user) return <Login onLogin={(u) => { setUser(u); setTab('overview'); }} />;
  const nav = NAV[user.role] || NAV.student;
  const current = nav.some((n) => n[0] === tab) ? tab : 'overview'; // a role can never land on another role's page
  const title = nav.find((n) => n[0] === current)[1];
  const go = (id) => { setTab(id); setMenu(false); };
  const changed = () => setTick((t) => t + 1);

  const page = (() => {
    switch (current) {
      case 'overview': return {
        admin: <AdminDashboard user={user} go={go} />, placement_officer: <OfficerDashboard key={tick} user={user} go={go} />,
        recruiter: <RecruiterDashboard key={tick} user={user} go={go} requestRoom={() => setModal('booking')} />, student: <StudentDashboard user={user} go={go} />,
      }[user.role];
      case 'users': return <UsersPage user={user} />;
      case 'bookings': return <Bookings user={user} refreshKey={tick} onChanged={changed} />;
      case 'rooms': return <Rooms user={user} />;
      case 'drives': return <Drives user={user} />;
      case 'companies': return <Companies />;
      case 'company': return <MyCompany />;
      case 'students': return <Students />;
      case 'conflicts': return <Conflicts onChanged={changed} go={go} />;
      case 'cascades': return <Cascades onChanged={changed} />;
      case 'reports': return <Reports />;
      case 'my-schedule': return <MySchedule />;
      case 'my-drives': return <MyDrives />;
      case 'notifications': return <Notifications />;
      case 'profile': return <Profile />;
      default: return null;
    }
  })();

  return (
    <div className="shell">
      <Toaster position="top-right" />
      <aside className={`sidebar ${menu ? 'open' : ''}`} aria-label="Main navigation">
        <div className="brand"><div className="brand-mark"><CalendarDays /></div><span>Smart Placement<small>Scheduler</small></span></div>
        <div className="nav-caption">{roleLabel(user.role).toUpperCase()}</div>
        {nav.map(([id, label, Icon]) => (
          <button key={id} onClick={() => go(id)} className={`nav-item ${current === id ? 'selected' : ''}`} aria-current={current === id ? 'page' : undefined}><Icon size={18} />{label}</button>
        ))}
        <div className="sidebar-bottom">
          <div className="avatar">{user.name?.[0]?.toUpperCase()}</div>
          <div className="user-meta"><b>{user.name}</b><small>{roleLabel(user.role)}</small></div>
          <button className="icon-btn" onClick={() => setModal('password')} title="Change password" aria-label="Change password"><KeyRound size={17} /></button>
          <button className="icon-btn" onClick={logout} title="Sign out" aria-label="Sign out"><LogOut size={18} /></button>
        </div>
      </aside>
      {menu && <div className="scrim" onClick={() => setMenu(false)} />}
      <main className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setMenu(!menu)} aria-label="Open menu"><Menu size={22} /></button>
          <div><p className="eyebrow">{roleLabel(user.role).toUpperCase()}</p><h1>{title}</h1></div>
          {user.role === 'admin' && <SystemStatus />}
        </header>
        <div key={`${current}`}>{page}</div>
        
      </main>
      {modal === 'booking' && <BookingForm role={user.role} onClose={() => setModal('')} onDone={() => { setModal(''); changed(); setTab('bookings'); }} />}
      {modal === 'password' && <ChangePassword onClose={() => setModal('')} />}
    </div>
  );
}

function SystemStatus() {
  const { data, error, loading } = useFetch('/health');
  const ok = data?.ok && !error;
  return <span className={`connection ${loading ? 'checking' : ok ? 'online' : 'offline'}`}><i /> {loading ? 'Checking…' : ok ? 'System online' : 'System unavailable'}</span>;
}
