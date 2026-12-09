import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronLeft, ChevronRight, Inbox, Loader2, Search, XCircle } from 'lucide-react';
import { api } from './api.js';

export const Field = ({ label, hint, children }) => (
  <label className="field">
    {label}
    {children}
    {hint && <small className="field-hint">{hint}</small>}
  </label>
);

export function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <section className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><XCircle /></button>
        </div>
        {children}
      </section>
    </div>
  );
}

/** In-app replacement for window.confirm. */
export function ConfirmModal({ title, message, confirmLabel = 'Confirm', danger, onConfirm, onClose }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <p className="confirm-text">{message}</p>
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
        <button type="button" className={`btn ${danger ? 'reject' : 'primary'}`} disabled={busy}
          onClick={async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); } }}>
          {busy ? <Loader2 size={16} className="spin" /> : <CheckCircle2 size={16} />} {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

const GOOD = ['confirmed', 'active', 'applied', 'scheduled', 'admin', 'registered', 'attended'];
const WARN = ['proposed', 'requested', 'pending', 'placement_officer', 'open', 'recruiter'];
const BAD = ['rejected', 'cancelled', 'maintenance', 'failed', 'declined', 'room_clash', 'time_overlap', 'capacity_conflict', 'room_unavailable', 'panel_unavailable'];
export function Status({ value }) {
  const v = String(value || 'unknown').toLowerCase();
  const cls = GOOD.includes(v) ? 'success' : WARN.includes(v) ? 'warning' : BAD.includes(v) ? 'danger' : 'neutral';
  return <span className={`status ${cls}`}>{v.replaceAll('_', ' ')}</span>;
}

export const Empty = ({ icon: Icon = Inbox, title = 'Nothing here yet', children }) => (
  <div className="empty-state"><Icon size={28} /><b>{title}</b>{children && <p>{children}</p>}</div>
);

export function Table({ columns, rows, loading, empty = 'No records found', rowKey }) {
  return (
    <div className="table-wrap" aria-busy={loading}>
      <table>
        <thead><tr>{columns.map((c) => <th key={c.label}>{c.label}</th>)}</tr></thead>
        <tbody>
          {loading && !rows.length ? (
            <tr><td colSpan={columns.length} className="empty"><Loader2 size={18} className="spin" /> Loading…</td></tr>
          ) : rows.length ? rows.map((r, i) => (
            <tr key={rowKey ? rowKey(r) : i}>{columns.map((c) => <td key={c.label}>{c.render ? c.render(r) : (r[c.key] ?? '—')}</td>)}</tr>
          )) : (
            <tr><td colSpan={columns.length} className="empty">{empty}</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export function Pager({ page, setPage, total, pageSize }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return total ? <p className="pager-note">{total} record{total === 1 ? '' : 's'}</p> : null;
  const from = (page - 1) * pageSize + 1, to = Math.min(total, page * pageSize);
  return (
    <div className="pager">
      <span>{from}–{to} of {total}</span>
      <div>
        <button className="icon-btn" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft size={18} /></button>
        <span className="pager-page">Page {page} / {pages}</span>
        <button className="icon-btn" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight size={18} /></button>
      </div>
    </div>
  );
}

export function SearchBar({ value, onChange, placeholder = 'Search…' }) {
  return (
    <div className="searchbar">
      <Search size={17} />
      <input placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} aria-label={placeholder} />
    </div>
  );
}

export function Stat({ label, value, tone = 'blue', hint, icon: Icon }) {
  return (
    <div className="stat-card">
      <div className={`stat-icon ${tone}`}>{Icon ? <Icon size={19} /> : null}</div>
      <span>{label}</span>
      <strong>{value ?? '—'}</strong>
      {hint && <small className="stat-hint">{hint}</small>}
    </div>
  );
}

export const PanelTitle = ({ eyebrow, title, subtitle, action }) => (
  <div className="section-title">
    <div>
      {eyebrow && <p className="eyebrow">{eyebrow}</p>}
      <h2>{title}</h2>
      {subtitle && <p className="muted">{subtitle}</p>}
    </div>
    {action}
  </div>
);

export function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** Server-paginated list: { rows,total } endpoints with search + filters. */
export function useList(url, params = {}, pageSize = 25) {
  const [state, setState] = useState({ rows: [], total: 0, loading: true, error: null });
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const key = JSON.stringify(params);
  const seq = useRef(0);
  useEffect(() => setPage(1), [dq, key]);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    setState((s) => ({ ...s, loading: true }));
    try {
      const { data } = await api.get(url, { params: { ...JSON.parse(key), q: dq || undefined, page, pageSize } });
      if (mine === seq.current) setState({ rows: data.rows, total: data.total, loading: false, error: null });
    } catch (e) {
      if (mine === seq.current) setState((s) => ({ ...s, loading: false, error: e }));
    }
  }, [url, key, dq, page, pageSize]);
  useEffect(() => { load(); }, [load]);
  return { ...state, page, setPage, q, setQ, pageSize, reload: load };
}

/** Simple fetch-once hook for small, un-paged endpoints. */
export function useFetch(url, params) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const key = JSON.stringify(params || {});
  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true }));
    try { setState({ data: (await api.get(url, { params: JSON.parse(key) })).data, loading: false, error: null }); }
    catch (e) { setState({ data: null, loading: false, error: e }); }
  }, [url, key]);
  useEffect(() => { load(); }, [load]);
  return { ...state, reload: load };
}

export const Tabs = ({ value, onChange, items }) => (
  <div className="tabs" role="tablist">
    {items.map(([id, label, count]) => (
      <button key={id} role="tab" aria-selected={value === id} className={`tab ${value === id ? 'on' : ''}`} onClick={() => onChange(id)}>
        {label}{count != null && <em>{count}</em>}
      </button>
    ))}
  </div>
);
