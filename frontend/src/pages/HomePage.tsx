import { useState, useEffect, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Plus, X, Clock, Star, Archive, RotateCcw, Trash2 } from 'lucide-react';
import api from '../api/client';
import type { BoardSummary } from '../types';
import { useAuth } from '../context/AuthContext';
import Layout from '../components/Layout';
import HomeDashboard from '../components/HomeDashboard';
import Loader from '../components/Loader';
import BoardCardMenu from '../components/BoardCardMenu';
import { askConfirm, showAlert } from '../utils/dialog';

const COLORS = ['#D97757', '#C46644', '#7B8C60', '#5A90A8', '#B85040', '#CBCADB'];
const RECENT_KEY = 'taskboard_recent';
const MAX_RECENT = 6;

function getRecentBoards(): Array<{ id: number; title: string; color: string }> {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; }
}

export function trackBoardView(id: number, title: string, color: string) {
  try {
    const list = getRecentBoards().filter((b) => b.id !== id);
    list.unshift({ id, title, color });
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
  } catch {}
}

interface CardActions { userId?: number; onSaved: (b: BoardSummary) => void; onArchived: (id: number) => void }

function BoardCard({ board, onNavigate, index = 0, actions }: { board: BoardSummary; onNavigate: (id: number) => void; index?: number; actions: CardActions }) {
  return (
    <div className="board-card" onClick={() => onNavigate(board.id)} style={{ '--i': index, '--bc': board.color } as React.CSSProperties}
      role="link" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') onNavigate(board.id); }}>
      <div className="board-card-accent" style={{ background: board.color }} />
      <BoardCardMenu board={board} isOwner={board.owner_id === actions.userId} onOpen={() => onNavigate(board.id)}
        onSaved={actions.onSaved} onArchived={actions.onArchived} />
      <div className="board-card-body">
        <h3 className="board-card-title">{board.title}{board.is_demo && <span className="demo-badge">Demo</span>}</h3>
        {board.description && <p className="board-card-desc">{board.description}</p>}
        <span className="board-card-date">{new Date(board.created_at).toLocaleDateString()}</span>
      </div>
    </div>
  );
}

function BoardGrid({ boards, onNavigate, actions }: { boards: BoardSummary[]; onNavigate: (id: number) => void; actions: CardActions }) {
  return (
    <div className="boards-grid">
      {boards.map((board, i) => (
        <BoardCard key={board.id} board={board} onNavigate={onNavigate} index={i} actions={actions} />
      ))}
    </div>
  );
}

const daysLeft = (archivedAt: string) => {
  const left = Math.ceil((new Date(archivedAt).getTime() + 30 * 864e5 - Date.now()) / 864e5);
  return left <= 0 ? 'soon' : left === 1 ? 'in 1 day' : `in ${left} days`;
};

const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

export default function HomePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const location = useLocation();
  const [showCreate, setShowCreate] = useState(() => !!(location.state as { createBoard?: boolean } | null)?.createBoard);
  const [form, setForm] = useState({ title: '', description: '', color: '#D97757' });
  const [creating, setCreating] = useState(false);
  const [recentIds, setRecentIds] = useState<number[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [archived, setArchived] = useState<BoardSummary[] | null>(null);

  const toggleArchived = async () => {
    const next = !showArchived;
    setShowArchived(next);
    if (next) {
      const { data } = await api.get<BoardSummary[]>('/api/boards?archived=true');
      setArchived(data);
    }
  };

  const deleteBoard = async (b: BoardSummary) => {
    if (!(await askConfirm(`Delete "${b.title}" for good? Its lists, cards, comments and files are removed and can't be recovered.`))) return;
    try {
      await api.delete(`/api/boards/${b.id}`);
      setArchived((prev) => (prev ?? []).filter((x) => x.id !== b.id));
    } catch (e) {
      const d = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      void showAlert(d || 'Could not delete the board', 'Could not delete the board');
    }
  };

  const restoreBoard = async (b: BoardSummary) => {
    const { data } = await api.post<BoardSummary>(`/api/boards/${b.id}/restore`);
    setArchived((prev) => (prev ?? []).filter((x) => x.id !== b.id));
    setBoards((prev) => [...prev, data]);
  };

  useEffect(() => {
    setRecentIds(getRecentBoards().map((b) => b.id));
    api.get('/api/boards').then(({ data }) => { setBoards(data); setLoading(false); });
  }, []);

  const handleCreate = async () => {
    if (!form.title.trim() || creating) return;
    setCreating(true);
    try {
      const { data } = await api.post('/api/boards', form);
      await api.post(`/api/boards/${data.id}/invites`, {}).catch(() => {});
      setBoards((b) => [...b, data]);
      setShowCreate(false);
      setForm({ title: '', description: '', color: '#D97757' });
      navigate(`/boards/${data.id}`, { state: { tour: 'owner' } });
    } finally {
      setCreating(false);
    }
  };

  const handleNavigate = (id: number) => {
    const board = boards.find((b) => b.id === id);
    if (board) trackBoardView(board.id, board.title, board.color);
    navigate(`/boards/${id}`);
  };

  const recentBoards = recentIds
    .map((id) => boards.find((b) => b.id === id))
    .filter((b): b is BoardSummary => !!b);

  const ownBoards = boards.filter((b) => b.owner_id === user?.id);
  // boards other people own and shared with you, one group per owner (like Trello's "[Name]'s boards")
  const sharedGroups = useMemo(() => {
    const groups = new Map<number, { name: string; color: string; boards: BoardSummary[] }>();
    for (const b of boards) {
      if (b.owner_id === user?.id) continue;
      const g = groups.get(b.owner_id) ?? { name: b.owner_name || 'Someone', color: b.owner_color || '#888', boards: [] };
      g.boards.push(b);
      groups.set(b.owner_id, g);
    }
    return [...groups.entries()].sort((a, z) => a[1].name.localeCompare(z[1].name));
  }, [boards, user?.id]);
  const actions: CardActions = {
    userId: user?.id,
    onSaved: (b) => setBoards((prev) => prev.map((x) => (x.id === b.id ? { ...x, ...b } : x))),
    onArchived: (id) => {
      setBoards((prev) => prev.filter((x) => x.id !== id));
      setArchived(null);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(getRecentBoards().filter((r) => r.id !== id))); } catch { /* ignore */ }
    },
  };

  return (
    <Layout>
      <div className="home-page">
        <div className="page-head">
          <div>
            <h1 className="page-title">{greeting()}, {user?.full_name?.split(' ')[0] ?? user?.username}</h1>
            <p className="page-sub">Here's what's moving across your boards today.</p>
          </div>
          <button className="btn-primary" onClick={() => setShowCreate(true)}><Plus size={15} /> New board</button>
        </div>

        {/* Your Boards */}
        <section className="home-section">
          <div className="home-section-header">
            <h2 className="home-section-title">
              <Star size={18} /> Your Boards
            </h2>
          </div>

          <div className="boards-grid">
            {!showCreate ? (
              <button className="board-create-card" onClick={() => setShowCreate(true)}>
                <Plus size={28} />
                <span>Create new board</span>
              </button>
            ) : (
              <div className="board-create-form">
                <div className="board-create-header">
                  <span>New Board</span>
                  <button className="icon-btn-xs" onClick={() => setShowCreate(false)}><X size={14} /></button>
                </div>
                <input
                  className="form-input form-input-sm"
                  placeholder="Board title"
                  value={form.title}
                  autoFocus
                  onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                  onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
                />
                <textarea
                  className="form-textarea"
                  rows={2}
                  placeholder="Description (optional)"
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                />
                <div className="color-picker">
                  {COLORS.map((c) => (
                    <button
                      key={c}
                      className={`color-swatch${form.color === c ? ' color-swatch--selected' : ''}`}
                      style={{ background: c }}
                      onClick={() => setForm((f) => ({ ...f, color: c }))}
                    />
                  ))}
                </div>
                <button className="btn-primary btn-sm" onClick={handleCreate} disabled={creating}>
                  {creating ? 'Creating…' : 'Create Board'}
                </button>
              </div>
            )}

            {!loading && ownBoards.map((board, i) => (
              <BoardCard key={board.id} board={board} onNavigate={handleNavigate} index={i + 1} actions={actions} />
            ))}
          </div>
        </section>

        {/* Boards shared with you, grouped by owner */}
        {!loading && sharedGroups.map(([ownerId, g]) => (
          <section className="home-section" key={ownerId}>
            <div className="home-section-header">
              <h2 className="home-section-title">
                <span className="owner-dot" style={{ background: g.color }} aria-hidden="true">{initials(g.name)}</span>
                {g.name}’s boards
              </h2>
            </div>
            <BoardGrid boards={g.boards} onNavigate={handleNavigate} actions={actions} />
          </section>
        ))}

        <HomeDashboard boardCount={boards.length} ownCount={ownBoards.length} />

        {/* Recently Viewed */}
        {recentBoards.length > 0 && (
          <section className="home-section">
            <div className="home-section-header">
              <h2 className="home-section-title">
                <Clock size={18} /> Recently Viewed
              </h2>
            </div>
            <BoardGrid boards={recentBoards} onNavigate={handleNavigate} actions={actions} />
          </section>
        )}

        {/* Archived boards */}
        <section className="home-section">
          <button className="archived-toggle" onClick={toggleArchived} aria-expanded={showArchived}>
            <Archive size={15} /> {showArchived ? 'Hide archived boards' : 'Show archived boards'}
          </button>
          {showArchived && (
            archived === null ? <Loader size="sm" label="Loading archived boards" className="panel-loader" />
            : archived.length === 0 ? <p className="panel-empty">No archived boards.</p>
            : (
              <div className="boards-grid" style={{ marginTop: 12 }}>
                {archived.map((b) => (
                  <div key={b.id} className="board-card board-card--archived">
                    <div className="board-card-accent" style={{ background: b.color }} />
                    <div className="board-card-body">
                      <h3 className="board-card-title">{b.title}</h3>
                      {b.archived_at && <p className="archived-note">Deleted automatically {daysLeft(b.archived_at)}</p>}
                      {b.owner_id === user?.id && (
                        <div className="archived-actions">
                          <button className="btn-ghost btn-sm" onClick={() => restoreBoard(b)}>
                            <RotateCcw size={13} /> Restore
                          </button>
                          <button className="btn-ghost btn-sm archived-delete" onClick={() => deleteBoard(b)}>
                            <Trash2 size={13} /> Delete forever
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )
          )}
        </section>
      </div>
    </Layout>
  );
}
