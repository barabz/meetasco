import { useCallback, useEffect, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import api from '../../api/client';
import { AuditInsights } from './InsightSections';
import { type TabProps, downloadExport } from './shared';
import Loader from '../../components/Loader';

interface LogItem {
  id: number;
  at: string;
  actor: string;
  action: string;
  target: string;
  details: string;
  board_id: number | null;
}

const PAGE = 40;

const SYSTEM_ACTIONS = [
  ['', 'All actions'], ['login', 'Sign-ins'], ['login.failed', 'Failed sign-ins'], ['user.', 'User changes'],
  ['board.', 'Board changes'], ['settings', 'Settings'], ['limit.', 'Limit requests'], ['broadcast', 'Broadcasts'], ['export', 'Exports'],
] as const;
const BOARD_ACTIONS = [
  ['', 'All actions'], ['board.', 'Board'], ['list.', 'Lists'], ['card.', 'Cards'], ['member.', 'Members'],
  ['invite.', 'Invites'], ['comment.', 'Comments'], ['attachment.', 'Files'], ['permissions.', 'Permissions'],
] as const;

export default function AuditTab({ notify }: TabProps) {
  const [source, setSource] = useState<'system' | 'boards'>('system');
  const [q, setQ] = useState('');
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(0);
  const [data, setData] = useState<{ total: number; items: LogItem[] } | null>(null);

  const params = useCallback(() => {
    const p = new URLSearchParams({ source });
    if (q.trim()) p.set('q', q.trim());
    if (action) p.set('action', action);
    if (actor.trim()) p.set('actor', actor.trim());
    if (from) p.set('date_from', from);
    if (to) p.set('date_to', to);
    return p;
  }, [source, q, action, actor, from, to]);

  useEffect(() => {
    const t = setTimeout(async () => {
      const p = params();
      p.set('limit', String(PAGE));
      p.set('offset', String(page * PAGE));
      try { const r = await api.get(`/api/admin/logs?${p}`); setData(r.data); }
      catch { notify('Could not load the log', true); }
    }, 200);
    return () => clearTimeout(t);
  }, [params, page, notify]);

  useEffect(() => { setPage(0); }, [source, q, action, actor, from, to]);

  const exportLogs = (fmt: 'csv' | 'json') => downloadExport(`/api/admin/export/logs?fmt=${fmt}&${params()}`, `audit-log.${fmt}`);
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE)) : 1;
  const actions = source === 'system' ? SYSTEM_ACTIONS : BOARD_ACTIONS;

  return (
    <>
    <AuditInsights />
    <div className="admin-table-wrap">
      <div className="adm-toolbar adm-toolbar--wrap">
        <div className="adm-pills" role="group" aria-label="Log source">
          <button className={`adm-pill${source === 'system' ? ' is-on' : ''}`} onClick={() => { setSource('system'); setAction(''); }}>System &amp; admin</button>
          <button className={`adm-pill${source === 'boards' ? ' is-on' : ''}`} onClick={() => { setSource('boards'); setAction(''); }}>All board activity</button>
        </div>
        <span className="adm-spacer" />
        <button className="btn-ghost btn-sm" onClick={() => exportLogs('csv')}><Download size={13} /> CSV</button>
        <button className="btn-ghost btn-sm" onClick={() => exportLogs('json')}><Download size={13} /> JSON</button>
      </div>

      <div className="adm-filters">
        <div className="admin-search"><Search size={14} /><input placeholder="Search target or details…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select className="adm-input" value={action} onChange={(e) => setAction(e.target.value)} aria-label="Action filter">
          {actions.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
        <input className="adm-input" placeholder="Who (username)" value={actor} onChange={(e) => setActor(e.target.value)} aria-label="Actor filter" />
        <label className="adm-date">From <input className="adm-input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="adm-date">To <input className="adm-input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>

      <table className="admin-table">
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
        <tbody>
          {data?.items.map((r) => (
            <tr key={`${source}-${r.id}`}>
              <td className="admin-muted adm-nowrap">{format(parseISO(r.at), 'MMM d, HH:mm:ss')}</td>
              <td>{r.actor ? `@${r.actor}` : <span className="admin-muted">system</span>}</td>
              <td><code className={`adm-action${r.action.includes('failed') || r.action.includes('deleted') || r.action.includes('blocked') ? ' is-bad' : ''}`}>{r.action}</code></td>
              <td>{r.target}</td>
              <td className="admin-muted">{r.details}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {data && data.items.length === 0 && <p className="admin-empty">Nothing matches those filters.</p>}
      {!data && <Loader label="Loading audit log" />}

      {data && data.total > PAGE && (
        <div className="adm-pager">
          <button className="btn-ghost btn-sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Newer</button>
          <span className="admin-muted">Page {page + 1} of {pages} · {data.total} entries</span>
          <button className="btn-ghost btn-sm" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>Older</button>
        </div>
      )}
    </div>
    </>
  );
}
