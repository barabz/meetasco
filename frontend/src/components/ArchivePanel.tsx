import { useEffect, useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import type { ArchivedCard, List } from '../types';
import api from '../api/client';
import { askConfirm } from '../utils/dialog';

interface Props {
  boardId: number;
  canRestore: boolean;
  canDelete: boolean;
  /** Called after something is restored so the board can refresh. */
  onRestored: () => void;
}

export default function ArchivePanel({ boardId, canRestore, canDelete, onRestored }: Props) {
  const [tab, setTab] = useState<'cards' | 'lists'>('cards');
  const [cards, setCards] = useState<ArchivedCard[]>([]);
  const [lists, setLists] = useState<List[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get(`/api/boards/${boardId}/archive`)
      .then(({ data }) => { setCards(data.cards); setLists(data.lists); })
      .finally(() => setLoading(false));
  }, [boardId]);

  const restoreCard = async (c: ArchivedCard) => {
    await api.post(`/api/cards/${c.id}/restore`);
    setCards((prev) => prev.filter((x) => x.id !== c.id));
    onRestored();
  };
  const deleteCard = async (c: ArchivedCard) => {
    if (!(await askConfirm(`Permanently delete "${c.title}"? This cannot be undone.`))) return;
    await api.delete(`/api/cards/${c.id}`);
    setCards((prev) => prev.filter((x) => x.id !== c.id));
  };
  const restoreList = async (l: List) => {
    await api.post(`/api/lists/${l.id}/restore`);
    setLists((prev) => prev.filter((x) => x.id !== l.id));
    onRestored();
  };
  const deleteList = async (l: List) => {
    if (!(await askConfirm(`Permanently delete list "${l.title}" and its cards? This cannot be undone.`))) return;
    await api.delete(`/api/lists/${l.id}`);
    setLists((prev) => prev.filter((x) => x.id !== l.id));
  };

  return (
    <div className="archive-panel">
      <div className="archive-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'cards'} className={tab === 'cards' ? 'is-active' : ''} onClick={() => setTab('cards')}>
          Cards <span>{cards.length}</span>
        </button>
        <button role="tab" aria-selected={tab === 'lists'} className={tab === 'lists' ? 'is-active' : ''} onClick={() => setTab('lists')}>
          Lists <span>{lists.length}</span>
        </button>
      </div>

      {loading && <p className="panel-empty">Loading…</p>}

      {!loading && tab === 'cards' && (
        cards.length === 0 ? <p className="panel-empty">No archived cards.</p> : cards.map((c) => (
          <div key={c.id} className="archive-row">
            <div className="archive-row-info">
              <span className="archive-row-title">{c.title}</span>
              <span className="archive-row-meta">from {c.list_title}</span>
            </div>
            {canRestore && <button className="btn-ghost btn-sm" onClick={() => restoreCard(c)}><RotateCcw size={13} /> Restore</button>}
            {canDelete && <button className="btn-ghost btn-icon btn-sm btn-danger" onClick={() => deleteCard(c)} aria-label={`Delete ${c.title}`}><Trash2 size={13} /></button>}
          </div>
        ))
      )}

      {!loading && tab === 'lists' && (
        lists.length === 0 ? <p className="panel-empty">No archived lists.</p> : lists.map((l) => (
          <div key={l.id} className="archive-row">
            <div className="archive-row-info">
              <span className="archive-row-title">{l.title}</span>
              <span className="archive-row-meta">{l.cards.length} card{l.cards.length === 1 ? '' : 's'}</span>
            </div>
            {canRestore && <button className="btn-ghost btn-sm" onClick={() => restoreList(l)}><RotateCcw size={13} /> Restore</button>}
            {canDelete && <button className="btn-ghost btn-icon btn-sm btn-danger" onClick={() => deleteList(l)} aria-label={`Delete ${l.title}`}><Trash2 size={13} /></button>}
          </div>
        ))
      )}
    </div>
  );
}
