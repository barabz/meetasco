import { useEffect, useRef, useState } from 'react';
import { Search, X, SlidersHorizontal, User as UserIcon } from 'lucide-react';
import type { Card, Label, Priority, User } from '../types';
import { wallDate } from '../utils/dates';

export interface BoardFilters {
  query: string;
  labelIds: number[];
  memberIds: number[];
  priorityIds: (number | 'none')[];
  due: '' | 'overdue' | 'today' | 'week' | 'none';
  mine: boolean;
}

export const emptyFilters: BoardFilters = { query: '', labelIds: [], memberIds: [], priorityIds: [], due: '', mine: false };

export function filtersActive(f: BoardFilters) {
  return !!(f.query.trim() || f.labelIds.length || f.memberIds.length || f.priorityIds.length || f.due || f.mine);
}

export function buildCardFilter(f: BoardFilters, meId?: number): ((c: Card) => boolean) | undefined {
  if (!filtersActive(f)) return undefined;
  const q = f.query.trim().toLowerCase();
  const now = Date.now();
  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
  const endOfToday = startOfToday.getTime() + 86400000;
  return (c) => {
    if (q && !(c.title.toLowerCase().includes(q) || (c.description ?? '').toLowerCase().includes(q))) return false;
    if (f.labelIds.length && !c.labels.some((l) => f.labelIds.includes(l.id))) return false;
    if (f.memberIds.length && !c.members.some((m) => f.memberIds.includes(m.id))) return false;
    if (f.mine && !c.members.some((m) => m.id === meId)) return false;
    if (f.priorityIds.length) {
      const key = c.priority_id ?? 'none';
      if (!f.priorityIds.includes(key)) return false;
    }
    if (f.due) {
      const d = c.deadline ? wallDate(c.deadline).getTime() : null;
      if (f.due === 'none') return d === null;
      if (d === null) return false;
      if (f.due === 'overdue') return d < now && !c.is_completed;
      if (f.due === 'today') return d >= startOfToday.getTime() && d < endOfToday;
      if (f.due === 'week') return d >= startOfToday.getTime() && d < startOfToday.getTime() + 7 * 86400000;
    }
    return true;
  };
}

interface Props {
  filters: BoardFilters;
  onChange: (f: BoardFilters) => void;
  labels: Label[];
  priorities: Priority[];
  members: User[];
  total: number;
  shown: number;
}

const DUE_OPTIONS: { value: BoardFilters['due']; label: string }[] = [
  { value: 'overdue', label: 'Overdue' },
  { value: 'today', label: 'Due today' },
  { value: 'week', label: 'Due this week' },
  { value: 'none', label: 'No due date' },
];

function toggle<T>(arr: T[], v: T): T[] {
  return arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];
}

export default function BoardToolbar({ filters, onChange, labels, priorities, members, total, shown }: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const active = filtersActive(filters);
  const count = filters.labelIds.length + filters.memberIds.length + filters.priorityIds.length + (filters.due ? 1 : 0);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const set = (patch: Partial<BoardFilters>) => onChange({ ...filters, ...patch });

  return (
    <div className="board-toolbar">
      <div className="bt-search">
        <Search size={14} />
        <input
          placeholder="Search cards on this board…"
          value={filters.query}
          onChange={(e) => set({ query: e.target.value })}
          aria-label="Search cards on this board"
        />
        {filters.query && (
          <button onClick={() => set({ query: '' })} aria-label="Clear search"><X size={13} /></button>
        )}
      </div>

      <button
        className={`bt-chip${filters.mine ? ' is-on' : ''}`}
        onClick={() => set({ mine: !filters.mine })}
        aria-pressed={filters.mine}
      >
        <UserIcon size={13} /> My cards
      </button>

      <div className="bt-filter-wrap" ref={wrapRef}>
        <button className={`bt-chip${count ? ' is-on' : ''}`} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <SlidersHorizontal size={13} /> Filters{count ? ` · ${count}` : ''}
        </button>

        {open && (
          <div className="bt-pop">
            <section>
              <h4>Labels</h4>
              <div className="bt-opts">
                {labels.length === 0 && <span className="bt-none">No labels yet</span>}
                {labels.map((l) => (
                  <button key={l.id} className={`bt-opt${filters.labelIds.includes(l.id) ? ' is-on' : ''}`}
                    onClick={() => set({ labelIds: toggle(filters.labelIds, l.id) })}>
                    <i style={{ background: l.color }} /> {l.name || 'Unnamed'}
                  </button>
                ))}
              </div>
            </section>
            <section>
              <h4>Priority</h4>
              <div className="bt-opts">
                {priorities.map((p) => (
                  <button key={p.id} className={`bt-opt${filters.priorityIds.includes(p.id) ? ' is-on' : ''}`}
                    onClick={() => set({ priorityIds: toggle(filters.priorityIds, p.id) })}>
                    <i style={{ background: p.color }} /> {p.name}
                  </button>
                ))}
                <button className={`bt-opt${filters.priorityIds.includes('none') ? ' is-on' : ''}`}
                  onClick={() => set({ priorityIds: toggle(filters.priorityIds, 'none' as const) })}>
                  <i className="bt-i-none" /> None
                </button>
              </div>
            </section>
            <section>
              <h4>Members</h4>
              <div className="bt-opts">
                {members.map((m) => (
                  <button key={m.id} className={`bt-opt${filters.memberIds.includes(m.id) ? ' is-on' : ''}`}
                    onClick={() => set({ memberIds: toggle(filters.memberIds, m.id) })}>
                    <i style={{ background: m.avatar_color }} /> {m.full_name}
                  </button>
                ))}
              </div>
            </section>
            <section>
              <h4>Due date</h4>
              <div className="bt-opts">
                {DUE_OPTIONS.map((o) => (
                  <button key={o.value} className={`bt-opt${filters.due === o.value ? ' is-on' : ''}`}
                    onClick={() => set({ due: filters.due === o.value ? '' : o.value })}>
                    {o.label}
                  </button>
                ))}
              </div>
            </section>
          </div>
        )}
      </div>

      {active && (
        <>
          <span className="bt-count">{shown} of {total} cards</span>
          <button className="bt-clear" onClick={() => onChange(emptyFilters)}>Clear filters</button>
        </>
      )}
    </div>
  );
}
