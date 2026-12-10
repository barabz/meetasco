import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity as ActivityIcon } from 'lucide-react';
import api from '../api/client';
import Layout from '../components/Layout';
import Loader from '../components/Loader';
import ActivityFeed from '../components/ActivityFeed';
import type { Activity, BoardSummary } from '../types';

type Item = Activity & { board_title: string };
const PAGE = 60;

/** Everything you've done across your boards, newest first. */
export default function ActivityPage() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [boardId, setBoardId] = useState<number | 'all'>('all');
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => { api.get<BoardSummary[]>('/api/boards').then(({ data }) => setBoards(data)).catch(() => {}); }, []);
  useEffect(() => {
    let alive = true;
    api.get<Item[]>('/api/me/activity', { params: { limit: PAGE, board_id: boardId === 'all' ? undefined : boardId } })
      .then(({ data }) => { if (alive) { setItems(data); setMore(data.length === PAGE); } })
      .catch(() => alive && setItems([]));
    return () => { alive = false; };
  }, [boardId]);

  const loadMore = async () => {
    if (!items?.length || loadingMore) return;
    setLoadingMore(true);
    try {
      const { data } = await api.get<Item[]>('/api/me/activity', { params: { limit: PAGE, before_id: items[items.length - 1].id, board_id: boardId === 'all' ? undefined : boardId } });
      setItems((prev) => [...(prev ?? []), ...data]);
      setMore(data.length === PAGE);
    } finally { setLoadingMore(false); }
  };

  // group runs of activity by board, so it's clear where each thing happened
  const groups = useMemo(() => {
    const out: { boardId: number | null; title: string; items: Item[] }[] = [];
    for (const it of items ?? []) {
      const last = out[out.length - 1];
      if (last && last.boardId === it.board_id) last.items.push(it);
      else out.push({ boardId: it.board_id ?? null, title: it.board_title || 'Account', items: [it] });
    }
    return out;
  }, [items]);

  return (
    <Layout>
      <div className="st-page">
        <header className="st-head st-head--row">
          <div>
            <h1>Activity</h1>
            <p>Everything you’ve done across your boards, newest first.</p>
          </div>
          <select className="ls-input st-select" value={boardId} onChange={(e) => setBoardId(e.target.value === 'all' ? 'all' : Number(e.target.value))} aria-label="Filter by board">
            <option value="all">All boards</option>
            {boards.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
          </select>
        </header>

        {items === null ? <Loader label="Loading your activity" /> : items.length === 0 ? (
          <div className="st-card st-empty"><ActivityIcon size={22} /><p>No activity yet. What you do on your boards shows up here.</p></div>
        ) : (
          <>
            {groups.map((g, i) => (
              <section key={`${g.boardId}-${i}`} className="st-card act-group">
                <h2 className="act-board">
                  {g.boardId ? <Link to={`/boards/${g.boardId}`}>{g.title}</Link> : g.title}
                  <small>{g.items.length} {g.items.length === 1 ? 'action' : 'actions'}</small>
                </h2>
                <ActivityFeed items={g.items} />
              </section>
            ))}
            {more && (
              <div className="st-actions st-actions--center">
                <button className="btn-ghost" onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Show older activity'}</button>
              </div>
            )}
          </>
        )}
      </div>
    </Layout>
  );
}
