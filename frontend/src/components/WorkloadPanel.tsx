import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, AlertTriangle, CalendarClock, Flame, Layers, Info, UserPlus } from 'lucide-react';
import api from '../api/client';
import Loader from './Loader';

interface WCard {
  id: number; title: string; list: string; deadline: string | null;
  priority: { name: string; color: string } | null;
  overdue: boolean; due_soon: boolean; urgent: boolean; co_assignees: number;
}
interface WMember {
  user: { id: number; full_name: string; username: string; avatar_color: string };
  role: string; open: number; overdue: number; due_soon: number; urgent: number; done_30d: number;
  points: number; other_boards_open: number; cards: WCard[];
}
interface Workload { members: WMember[]; unassigned: number; urgent_priorities: string[] }

type Status = 'over' | 'busy' | 'free';
const STATUS: Record<Status, string> = { over: 'Overloaded', busy: 'Busy', free: 'Available' };
const statusOf = (pct: number): Status => (pct >= 100 ? 'over' : pct >= 70 ? 'busy' : 'free');
const fmt = (iso: string) => new Date(iso.replace(/(Z|[+-]\d{2}:?\d{2})$/, '')).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** Who is carrying too much on this board, and who has room for more. */
export default function WorkloadPanel({ boardId, refreshKey, onOpenCard }: { boardId: number; refreshKey: unknown; onOpenCard: (id: number) => void }) {
  const capKey = `meetasco_capacity_${boardId}`;
  const [data, setData] = useState<Workload | null>(null);
  const [error, setError] = useState('');
  const [capacity, setCapacity] = useState<number>(() => Number(localStorage.getItem(capKey)) || 8);
  const [sort, setSort] = useState<'load' | 'free'>('load');
  const [open, setOpen] = useState<number | null>(null);
  const [showHow, setShowHow] = useState(false);

  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      api.get<Workload>(`/api/boards/${boardId}/workload`)
        .then((r) => { if (alive) { setData(r.data); setError(''); } })
        .catch(() => alive && setError('Could not load the workload.'));
    }, 300);
    return () => { alive = false; clearTimeout(t); };
  }, [boardId, refreshKey]);

  const changeCap = (n: number) => {
    const v = Math.min(50, Math.max(1, n || 1));
    setCapacity(v);
    localStorage.setItem(capKey, String(v));
  };

  const rows = useMemo(() => {
    const list = (data?.members ?? []).map((m) => ({ ...m, pct: Math.round((m.points / capacity) * 100) }));
    list.sort((a, b) => (sort === 'load' ? b.points - a.points : a.points - b.points));
    return list;
  }, [data, capacity, sort]);

  if (error) return <p className="panel-empty">{error}</p>;
  if (!data) return <Loader size="sm" label="Loading workload" className="panel-loader" />;

  const over = rows.filter((r) => statusOf(r.pct) === 'over');
  const freest = [...rows].sort((a, b) => a.points - b.points)[0];
  const urgentNames = data.urgent_priorities.join(' or ') || 'top priority';

  return (
    <div className="wl">
      {/* summary */}
      <div className="wl-summary">
        <div className={`wl-sum wl-sum--over${over.length ? ' on' : ''}`}><b>{over.length}</b><span>Overloaded</span></div>
        <div className="wl-sum wl-sum--busy"><b>{rows.filter((r) => statusOf(r.pct) === 'busy').length}</b><span>Busy</span></div>
        <div className="wl-sum wl-sum--free"><b>{rows.filter((r) => statusOf(r.pct) === 'free').length}</b><span>Available</span></div>
        <div className="wl-sum"><b>{data.unassigned}</b><span>Unassigned</span></div>
      </div>

      {over.length > 0 && freest && statusOf(freest.pct) !== 'over' && (
        <p className="wl-tip">
          <UserPlus size={15} />
          <span><b>{over.map((o) => o.user.full_name.split(' ')[0]).join(', ')}</b> {over.length > 1 ? 'have' : 'has'} too much on. <b>{freest.user.full_name.split(' ')[0]}</b> has the most room ({freest.points} of {capacity} points).</span>
        </p>
      )}

      {/* controls */}
      <div className="wl-controls">
        <div className="wl-seg" role="group" aria-label="Sort members">
          <button className={sort === 'load' ? 'on' : ''} onClick={() => setSort('load')}>Most loaded</button>
          <button className={sort === 'free' ? 'on' : ''} onClick={() => setSort('free')}>Most available</button>
        </div>
        <label className="wl-cap">
          Full load at
          <input type="number" min={1} max={50} value={capacity} onChange={(e) => changeCap(Number(e.target.value))} aria-label="Points that count as a full load" />
          pts
        </label>
      </div>

      <button className="wl-how-btn" onClick={() => setShowHow((v) => !v)} aria-expanded={showHow}>
        <Info size={13} /> How load is counted <ChevronDown size={13} className={showHow ? 'up' : ''} />
      </button>
      {showHow && (
        <div className="wl-how">
          Each open card a person is assigned to is <b>1 point</b>. It counts <b>+1</b> if it is {urgentNames}, and <b>+1</b> if it is overdue.
          Done and archived cards don’t count. <b>{capacity} points</b> is a full load: 70% or more is Busy, 100% or more is Overloaded.
        </div>
      )}

      {/* members */}
      <ul className="wl-list">
        {rows.map((m) => {
          const st = statusOf(m.pct);
          const isOpen = open === m.user.id;
          return (
            <li key={m.user.id} className={`wl-member wl-member--${st}`}>
              <button className="wl-row" onClick={() => setOpen(isOpen ? null : m.user.id)} aria-expanded={isOpen}>
                <span className="wl-avatar" style={{ background: m.user.avatar_color }}>{m.user.full_name[0]?.toUpperCase()}</span>
                <span className="wl-who">
                  <strong>{m.user.full_name}</strong>
                  <small>{m.role === 'owner' ? 'Owner' : m.role === 'admin' ? 'Admin' : 'Member'} · {m.open} open card{m.open === 1 ? '' : 's'}</small>
                </span>
                <span className={`wl-status wl-status--${st}`}>{STATUS[st]}</span>
                <ChevronDown size={15} className={`wl-chev${isOpen ? ' up' : ''}`} />
              </button>

              <div className="wl-bar" title={`${m.points} of ${capacity} points`}>
                <div className="wl-track"><i style={{ width: `${Math.min(100, m.pct)}%` }} /></div>
                <span>{m.pct}%</span>
              </div>

              <div className="wl-stats">
                {m.overdue > 0 && <span className="wl-stat wl-stat--bad"><AlertTriangle size={12} /> {m.overdue} overdue</span>}
                {m.urgent > 0 && <span className="wl-stat wl-stat--warn"><Flame size={12} /> {m.urgent} {urgentNames}</span>}
                {m.due_soon > 0 && <span className="wl-stat"><CalendarClock size={12} /> {m.due_soon} due this week</span>}
                {m.other_boards_open > 0 && <span className="wl-stat wl-stat--muted"><Layers size={12} /> +{m.other_boards_open} on other boards</span>}
                {m.open === 0 && <span className="wl-stat wl-stat--muted">No open cards</span>}
              </div>

              {isOpen && (
                m.cards.length === 0 ? <p className="wl-empty">Nothing assigned on this board{m.done_30d ? ` · finished ${m.done_30d} in the last 30 days` : ''}.</p> : (
                  <ul className="wl-cards">
                    {m.cards.map((c) => (
                      <li key={c.id}>
                        <button onClick={() => onOpenCard(c.id)}>
                          <span className="wl-card-title">{c.title}</span>
                          <span className="wl-card-meta">
                            <span>{c.list}</span>
                            {c.priority && <span className="wl-prio" style={{ '--pc': c.priority.color } as React.CSSProperties}>{c.priority.name}</span>}
                            {c.deadline && <span className={c.overdue ? 'wl-late' : c.due_soon ? 'wl-soon' : ''}>{c.overdue ? 'Overdue · ' : ''}{fmt(c.deadline)}</span>}
                            {c.co_assignees > 0 && <span>shared with {c.co_assignees}</span>}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
