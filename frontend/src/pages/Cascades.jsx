import React, { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { AlertTriangle, ArrowRight, Ban, CheckCircle2, Clock, GitBranch, Loader2, Pencil, Users, XCircle } from 'lucide-react';
import { api, errMsg } from '../api.js';
import { ConfirmModal, Empty, PanelTitle, Pager, Status, Table, Tabs, useFetch } from '../ui.jsx';
import { fmtDateTime, fmtRange, roomLabel, timeOf } from '../format.js';

const KIND = {
  room_changed: ['Room change', GitBranch], room_reassigned: ['Room change', GitBranch],
  time_shifted: ['Time shift', Clock], capacity_adjusted: ['Capacity adjustment', Users], booking_cancelled: ['Cancellation', Ban],
};
const kindOf = (t) => KIND[t] || [String(t || 'change').replaceAll('_', ' '), GitBranch];
const hhmm = (t) => (t ? String(t).slice(0, 5) : '');
const PAGE = 10;

/** What this row would do, in words an officer can scan. */
function Change({ r }) {
  const room = (num, id) => num || id || '—';
  const to = hhmm(r.new_start_time), was = hhmm(r.old_start_time) || timeOf(r.start_time);
  if (r.action_type === 'booking_cancelled') return <span className="move-rooms bad">Booking will be cancelled</span>;
  return (
    <div className="move-rooms">
      <span>{room(r.old_room_number, r.old_room_id)}</span><ArrowRight size={15} />
      <span className="to">{room(r.new_room_number, r.new_room_id)}{r.new_capacity ? <small>{r.new_capacity} seats</small> : null}</span>
      {to && was && to !== was && <span className="time-change"><Clock size={14} /> {was} → {to}</span>}
      {r.action_type === 'capacity_adjusted' && <span className="time-change"><Users size={14} /> fewer seats</span>}
    </div>
  );
}

function Group({ trigger, rows, issues, rooms, onDone }) {
  const t = rows[0];
  const own = rows.some((r) => r.affected_booking_id === trigger);
  const rowIssues = (r) => issues[r.cascade_id] || [];
  const groupIssues = issues[`group:${trigger}`] || [];
  const blocked = rows.some((r) => rowIssues(r).length) || groupIssues.length;
  const obsolete = rows.some((r) => rowIssues(r).some((i) => i.obsolete));

  const [editing, setEditing] = useState(false);
  const [vals, setVals] = useState({});
  const [ask, setAsk] = useState(null);
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState(null);

  const startEdit = () => {
    const v = {};
    for (const r of rows) if (r.action_type !== 'booking_cancelled') v[r.cascade_id] = { room: r.new_room_id || r.current_room_id, time: hhmm(r.new_start_time || r.old_start_time) || timeOf(r.start_time) };
    setVals(v); setCheck(null); setEditing(true);
  };
  const overrides = useMemo(() => {
    const o = {};
    for (const r of rows) {
      const v = vals[r.cascade_id]; if (!v) continue;
      const baseRoom = r.new_room_id || r.current_room_id, baseTime = hhmm(r.new_start_time || r.old_start_time) || timeOf(r.start_time);
      const must = rowIssues(r).some((i) => i.needs_override); // stale rows need an explicit decision
      const x = {};
      if (must || v.room !== baseRoom) x.new_room_id = v.room;
      if (must || v.time !== baseTime) x.new_start_time = v.time;
      if (Object.keys(x).length) o[r.cascade_id] = x;
    }
    return o;
  }, [vals, rows, issues]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setCheck(null); }, [vals]);

  const call = async (path, body, okMsg) => {
    setBusy(true);
    try { const { data } = await api.post(`/cascades/${t.cascade_id}/${path}`, body); if (okMsg) toast.success(data.message); return data; }
    catch (e) { toast.error(errMsg(e)); return null; }
    finally { setBusy(false); }
  };
  const approve = async (withOverrides) => {
    const d = await call('approve', withOverrides ? { overrides } : {}, true);
    setAsk(null); if (d) onDone(); else onDone(true);
  };
  const dryRun = async () => { const d = await call('check', { overrides }); if (d) setCheck(d); };

  return (
    <article className="cascade-card">
      <header>
        <span className="mini-icon purple"><GitBranch size={17} /></span>
        <div>
          <b>{own ? 'Room relocation (maintenance)' : `${t.trigger_company || 'Request'} · ${t.trigger_role || ''}`}</b>
          <small>{own ? 'Bookings must leave a room that is going out of service.'
            : <>Wants room {roomLabel({ room_number: t.trigger_room_number })} · {fmtRange(t.trigger_start, t.trigger_end)} · <Status value={t.trigger_status} /></>}</small>
        </div>
      </header>
      <p className="cascade-why">{rows.length} existing booking{rows.length > 1 ? 's' : ''} would change to make this possible:</p>
      {groupIssues.map((i, k) => <div key={k} className="issue-note"><AlertTriangle size={15} />{i.message}</div>)}
      <ul className="move-list">
        {rows.map((r) => {
          const [label, Icon] = kindOf(r.action_type);
          const v = vals[r.cascade_id];
          return (
            <li key={r.cascade_id} className={rowIssues(r).length ? 'has-issue' : ''}>
              <div className="move-main">
                <div className="move-top"><span className={`kind kind-${r.action_type}`}><Icon size={13} /> {label}</span> {r.status === 'pending' && <span className="tag-legacy">imported</span>}</div>
                <b>{r.company_name}</b><small>{r.job_role} · {fmtRange(r.start_time, r.end_time)} · {r.expected_students} students</small>
                {rowIssues(r).map((i, k) => <div key={k} className="issue-note"><AlertTriangle size={15} />{i.message}</div>)}
              </div>
              {editing && v ? (
                <div className="move-edit">
                  <label>Room
                    <select value={v.room || ''} onChange={(e) => setVals({ ...vals, [r.cascade_id]: { ...v, room: e.target.value } })}>
                      {rooms.map((x) => <option key={x.room_id} value={x.room_id} disabled={x.status !== 'active'}>{x.room_number} · {x.capacity} seats{x.status !== 'active' ? ` (${x.status})` : ''}</option>)}
                    </select>
                  </label>
                  <label>Start time
                    <input type="time" min="08:00" max="19:45" step="900" value={v.time || ''} onChange={(e) => setVals({ ...vals, [r.cascade_id]: { ...v, time: e.target.value } })} />
                  </label>
                </div>
              ) : <Change r={r} />}
            </li>
          );
        })}
      </ul>
      {editing && check && (check.ok
        ? <div className="ok-note"><CheckCircle2 size={15} /> These changes pass every check. Approve to apply them.</div>
        : check.issues.map((i, k) => <div key={k} className="issue-note"><AlertTriangle size={15} />{i.message}</div>))}
      <footer>
        {!editing ? (
          <>
            <button className="btn approve" disabled={busy || blocked} title={blocked ? 'This proposal needs changes first' : undefined} onClick={() => setAsk('approve')}><CheckCircle2 size={16} /> Approve all</button>
            {!obsolete && <button className="btn ghost" disabled={busy} onClick={startEdit}><Pencil size={16} /> Modify &amp; approve</button>}
            <button className="btn reject" disabled={busy} onClick={() => setAsk('reject')}><XCircle size={16} /> Reject</button>
          </>
        ) : (
          <>
            <button className="btn ghost" disabled={busy} onClick={dryRun}>{busy ? <Loader2 size={16} className="spin" /> : <CheckCircle2 size={16} />} Check</button>
            <button className="btn approve" disabled={busy} onClick={() => setAsk('modify')}><CheckCircle2 size={16} /> Approve with changes</button>
            <button className="btn ghost" disabled={busy} onClick={() => setEditing(false)}>Cancel</button>
          </>
        )}
      </footer>
      {ask && (
        <ConfirmModal danger={ask === 'reject'}
          title={ask === 'reject' ? 'Reject proposal' : ask === 'modify' ? 'Approve with your changes' : 'Approve proposal'}
          confirmLabel={ask === 'reject' ? 'Reject proposal' : 'Apply now'}
          message={ask === 'reject'
            ? (t.status === 'pending' ? 'This imported proposal will be closed. No booking is changed.' : 'The new request will be declined and every existing booking stays exactly where it is.')
            : `This updates ${rows.length} booking${rows.length > 1 ? 's' : ''}${ask === 'modify' ? ' using the values you chose' : ''}, closes the related clashes and confirms the new request — all at once, after one more clash check.`}
          onClose={() => setAsk(null)}
          onConfirm={async () => { if (ask === 'reject') { const d = await call('reject', {}, true); setAsk(null); onDone(!d); } else await approve(ask === 'modify'); }} />
      )}
    </article>
  );
}

export default function Cascades({ onChanged }) {
  const [view, setView] = useState('pending');
  const [page, setPage] = useState(1);
  const { data, loading, reload } = useFetch('/cascades', { view, page, pageSize: PAGE });
  const rooms = useFetch('/rooms');
  useEffect(() => setPage(1), [view]);

  const rows = data?.rows || [];
  const groups = useMemo(() => {
    const m = new Map();
    for (const r of rows) { if (!m.has(r.trigger_booking_id)) m.set(r.trigger_booking_id, []); m.get(r.trigger_booking_id).push(r); }
    return [...m.entries()];
  }, [rows]);
  const total = data?.total ?? 0;
  const done = (failed) => { reload(); if (!failed) onChanged?.(); };

  return (
    <section className="panel">
      <PanelTitle eyebrow="BOOKING CHANGES" title="Cascade proposals"
        subtitle="When a request can only be seated by changing other bookings (a different room, a later time, a smaller room, or a cancellation), it appears here. Nothing changes until you approve." />
      <Tabs value={view} onChange={setView} items={[['pending', 'Awaiting decision', view === 'pending' && data ? total : undefined], ['history', 'History']]} />
      {view === 'pending' ? (
        loading && !data ? <p className="muted">Loading…</p>
          : !groups.length ? <Empty icon={CheckCircle2} title="No proposals waiting">New proposals appear here when a booking request clashes with existing ones.</Empty> : (
            <>
              <div className="cascade-list">
                {groups.map(([trigger, rs]) => <Group key={trigger} trigger={trigger} rows={rs} issues={data.issues || {}} rooms={rooms.data || []} onDone={done} />)}
              </div>
              <Pager page={page} setPage={setPage} total={total} pageSize={PAGE} />
            </>
          )
      ) : (
        <>
          <Table loading={loading} rows={rows} rowKey={(r) => r.cascade_id} empty="No past proposals"
            columns={[
              { label: 'Company', render: (r) => <><b>{r.company_name}</b><small>{r.job_role}</small></> },
              { label: 'Type', render: (r) => kindOf(r.action_type)[0] },
              { label: 'Change', render: (r) => (r.action_type === 'booking_cancelled' ? 'Cancelled' : `${r.old_room_number || r.old_room_id || '—'} → ${r.new_room_number || r.new_room_id || '—'}${r.new_start_time && r.old_start_time && r.new_start_time !== r.old_start_time ? ` · ${hhmm(r.old_start_time)} → ${hhmm(r.new_start_time)}` : ''}`) },
              { label: 'Proposed', render: (r) => fmtDateTime(r.created_at) },
              { label: 'Outcome', render: (r) => <Status value={r.status} /> },
            ]} />
          <Pager page={page} setPage={setPage} total={total} pageSize={PAGE} />
        </>
      )}
    </section>
  );
}
