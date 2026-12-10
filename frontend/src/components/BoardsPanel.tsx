import { useEffect, useMemo, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { Search, Plus, Minus, ArrowUpDown, X } from 'lucide-react';
import api from '../api/client';
import type { BoardSummary } from '../types';
import { useAuth } from '../context/AuthContext';

type Sort = 'recent' | 'az' | 'za' | 'newest' | 'oldest';
const SORT_KEY = 'taskboard_boards_sort';
const OPEN_KEY = 'taskboard_boards_groups';

function recentOrder(): number[] {
  try { return (JSON.parse(localStorage.getItem('taskboard_recent') || '[]') as { id: number }[]).map((b) => b.id); } catch { return []; }
}

/** Second column on the board page: every board you own or belong to, searchable and sortable. */
export default function BoardsPanel({ onHide }: { onHide: () => void }) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const [boards, setBoards] = useState<BoardSummary[] | null>(null);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem(SORT_KEY) as Sort) || 'recent');
  const [open, setOpen] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem(OPEN_KEY) || '{}'); } catch { return {}; }
  });

  useEffect(() => { api.get<BoardSummary[]>('/api/boards').then((r) => setBoards(r.data)).catch(() => setBoards([])); }, [pathname]);
  useEffect(() => { localStorage.setItem(SORT_KEY, sort); }, [sort]);
  useEffect(() => { localStorage.setItem(OPEN_KEY, JSON.stringify(open)); }, [open]);

  const groups = useMemo(() => {
    const term = q.trim().toLowerCase();
    const recent = recentOrder();
    const rank = (id: number) => { const i = recent.indexOf(id); return i === -1 ? 999 : i; };
    const cmp: Record<Sort, (a: BoardSummary, b: BoardSummary) => number> = {
      recent: (a, b) => rank(a.id) - rank(b.id) || a.title.localeCompare(b.title),
      az: (a, b) => a.title.localeCompare(b.title),
      za: (a, b) => b.title.localeCompare(a.title),
      newest: (a, b) => +new Date(b.created_at) - +new Date(a.created_at),
      oldest: (a, b) => +new Date(a.created_at) - +new Date(b.created_at),
    };
    const list = (boards ?? []).filter((b) => !term || b.title.toLowerCase().includes(term) || (b.description ?? '').toLowerCase().includes(term)).sort(cmp[sort]);
    return [
      { key: 'own', title: 'Owned by you', items: list.filter((b) => b.owner_id === user?.id) },
      { key: 'shared', title: 'Shared with you', items: list.filter((b) => b.owner_id !== user?.id) },
    ];
  }, [boards, q, sort, user?.id]);

  const total = groups.reduce((n, g) => n + g.items.length, 0);

  return (
    <aside className="boards-panel" aria-label="Your boards">
      <div className="bp-head">
        <span className="bp-title">Boards</span>
        <span className="bp-count">{boards ? total : '–'}</span>
        <button className="bp-icon" onClick={onHide} title="Close" aria-label="Close boards"><X size={15} /></button>
      </div>

      <div className="bp-search">
        <Search size={14} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search boards…" aria-label="Search boards" />
        {q && <button onClick={() => setQ('')} aria-label="Clear search"><X size={12} /></button>}
      </div>

      <label className="bp-sort">
        <ArrowUpDown size={13} />
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort boards">
          <option value="recent">Recently viewed</option>
          <option value="az">Name A–Z</option>
          <option value="za">Name Z–A</option>
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
        </select>
      </label>

      <div className="bp-groups">
        {groups.map((g) => {
          const isOpen = open[g.key] ?? true;
          return (
            <section key={g.key} className="bp-group">
              <button className="bp-group-head" onClick={() => setOpen((o) => ({ ...o, [g.key]: !isOpen }))} aria-expanded={isOpen}>
                <span className="bp-toggle">{isOpen ? <Minus size={11} /> : <Plus size={11} />}</span>
                <span className="bp-group-title">{g.title}</span>
                <span className="bp-count">{g.items.length}</span>
              </button>
              {isOpen && (
                <ul className="bp-list">
                  {g.items.map((b, i) => (
                    <li key={b.id} style={{ animationDelay: `${i * 25}ms` }}>
                      <NavLink to={`/boards/${b.id}`} className={({ isActive }) => `bp-item${isActive ? ' active' : ''}`} title={b.title}>
                        <span className="bp-dot" style={{ background: b.color }} />
                        <span className="bp-name">{b.title}</span>
                        {b.is_demo && <span className="demo-badge demo-badge--sm">Demo</span>}
                      </NavLink>
                    </li>
                  ))}
                  {g.items.length === 0 && <li className="bp-empty">{q ? 'No matches' : 'None yet'}</li>}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </aside>
  );
}
