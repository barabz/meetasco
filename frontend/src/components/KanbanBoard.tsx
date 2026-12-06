import { useState, useRef } from 'react';
import { Plus } from 'lucide-react';
import type { Board, Card, List, UserPerms } from '../types';
import KanbanColumn from './KanbanColumn';
import api from '../api/client';

interface Props {
  board: Board;
  onCardClick: (card: Card) => void;
  onBoardChange: (board: Board) => void;
  userPerms?: UserPerms;
}

export default function KanbanBoard({ board, onCardClick, onBoardChange, userPerms }: Props) {
  const canAddList = userPerms?.can_add_list ?? true;
  const [addingList, setAddingList] = useState(false);
  const [newListTitle, setNewListTitle] = useState('');
  const [dropOverListId, setDropOverListId] = useState<number | null>(null);
  // Tracks which card is being dragged so KanbanCard can render dimmed
  const [activeDragCardId, setActiveDragCardId] = useState<number | null>(null);

  const draggingCardId       = useRef<number | null>(null);
  const draggingCardFromList = useRef<number | null>(null);
  const draggingListId       = useRef<number | null>(null);

  const sortedLists = [...board.lists].sort((a, b) => a.position - b.position);

  // ── Card drag handlers ────────────────────────────────────────────────────
  const handleCardDragStart = (e: React.DragEvent, cardId: number, fromListId: number) => {
    draggingCardId.current       = cardId;
    draggingCardFromList.current = fromListId;
    draggingListId.current       = null;
    e.dataTransfer.effectAllowed = 'move';
    // Distinct key so columns can identify card drags during dragOver
    e.dataTransfer.setData('card-drag', 'true');
    setActiveDragCardId(cardId);
  };

  const handleCardDragEnd = () => {
    draggingCardId.current       = null;
    draggingCardFromList.current = null;
    setActiveDragCardId(null);
  };

  // Position-aware drop: toIndex is among non-dragging cards in the target list
  const handleCardDrop = async (e: React.DragEvent, toListId: number, toIndex: number) => {
    e.preventDefault();
    if (e.dataTransfer.getData('card-drag') !== 'true') return;

    const cardId     = draggingCardId.current;
    const fromListId = draggingCardFromList.current;
    if (cardId === null || fromListId === null) return;

    draggingCardId.current       = null;
    draggingCardFromList.current = null;
    setActiveDragCardId(null);

    const fromList = board.lists.find((l) => l.id === fromListId);
    const toList   = board.lists.find((l) => l.id === toListId);
    if (!fromList || !toList) return;

    const sortedFrom = [...fromList.cards].sort((a, b) => a.position - b.position);
    const movedCard  = sortedFrom.find((c) => c.id === cardId);
    if (!movedCard) return;

    // Cards in source list excluding the dragged card
    const withoutCard = sortedFrom.filter((c) => c.id !== cardId);

    if (fromListId === toListId) {
      // ── Reorder within same list ──────────────────────────────────────────
      const idx      = Math.min(toIndex, withoutCard.length);
      const reordered = [...withoutCard];
      reordered.splice(idx, 0, movedCard);
      const positioned = reordered.map((c, i) => ({ ...c, position: i }));

      onBoardChange({
        ...board,
        lists: board.lists.map((l) =>
          l.id === fromListId ? { ...l, cards: positioned } : l
        ),
      });

      try {
        await api.patch(`/api/lists/${fromListId}/cards/reorder`, {
          card_ids: positioned.map((c) => c.id),
        });
      } catch (err) {
        console.error('card reorder persist failed', err);
      }
    } else {
      // ── Move to different list ────────────────────────────────────────────
      const newFromCards = withoutCard.map((c, i) => ({ ...c, position: i }));
      const sortedTo     = [...toList.cards].sort((a, b) => a.position - b.position);
      const idx          = Math.min(toIndex, sortedTo.length);
      sortedTo.splice(idx, 0, { ...movedCard, list_id: toListId });
      const reorderedTo  = sortedTo.map((c, i) => ({ ...c, position: i }));

      onBoardChange({
        ...board,
        lists: board.lists.map((l) => {
          if (l.id === fromListId) return { ...l, cards: newFromCards };
          if (l.id === toListId)   return { ...l, cards: reorderedTo };
          return l;
        }),
      });

      try {
        await Promise.all([
          api.patch(`/api/lists/${fromListId}/cards/reorder`, { card_ids: newFromCards.map((c) => c.id) }),
          api.patch(`/api/lists/${toListId}/cards/reorder`,   { card_ids: reorderedTo.map((c)  => c.id) }),
        ]);
      } catch (err) {
        console.error('card drop persist failed', err);
      }
    }
  };

  // ── List (column) drag handlers ───────────────────────────────────────────
  const handleColDragStart = (e: React.DragEvent, listId: number) => {
    if (draggingCardId.current !== null) { e.preventDefault(); return; }
    draggingListId.current       = listId;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('list-drag', 'true');
  };

  const handleColDragOver = (e: React.DragEvent, listId: number) => {
    // Only highlight for list drags, not card drags
    if (e.dataTransfer.types.includes('list-drag') && draggingListId.current !== null) {
      setDropOverListId(listId);
    }
  };

  const handleColDrop = async (e: React.DragEvent, toListId: number) => {
    e.preventDefault();
    setDropOverListId(null);
    if (e.dataTransfer.getData('list-drag') !== 'true') return;

    const fromListId = draggingListId.current;
    draggingListId.current = null;
    if (fromListId === null || fromListId === toListId) return;

    const ordered  = [...sortedLists];
    const fromIdx  = ordered.findIndex((l) => l.id === fromListId);
    const toIdx    = ordered.findIndex((l) => l.id === toListId);
    const [moved]  = ordered.splice(fromIdx, 1);
    ordered.splice(toIdx, 0, moved);
    const reordered = ordered.map((l, i) => ({ ...l, position: i }));

    onBoardChange({ ...board, lists: reordered });

    try {
      await api.patch(`/api/boards/${board.id}/lists/reorder`, {
        list_ids: reordered.map((l) => l.id),
      });
    } catch (err) {
      console.error('list reorder persist failed', err);
    }
  };

  // ── List actions ──────────────────────────────────────────────────────────
  const handleAddList = async () => {
    if (!newListTitle.trim()) return;
    try {
      const { data } = await api.post(`/api/boards/${board.id}/lists`, { title: newListTitle.trim() });
      onBoardChange({ ...board, lists: [...board.lists, { ...data, cards: [] }] });
      setNewListTitle('');
      setAddingList(false);
    } catch (err) {
      console.error(err);
    }
  };

  const handleCardAdded = (listId: number, card: Card) => {
    onBoardChange({
      ...board,
      lists: board.lists.map((l) =>
        l.id === listId ? { ...l, cards: [...l.cards, card] } : l
      ),
    });
  };

  const handleListUpdated = (updated: List) => {
    onBoardChange({
      ...board,
      lists: board.lists.map((l) => (l.id === updated.id ? { ...l, title: updated.title } : l)),
    });
  };

  const handleListDeleted = (listId: number) => {
    onBoardChange({ ...board, lists: board.lists.filter((l) => l.id !== listId) });
  };

  return (
    <div className="kanban-board">
      {sortedLists.map((list) => (
        <KanbanColumn
          key={list.id}
          list={list}
          onCardClick={onCardClick}
          onCardAdded={handleCardAdded}
          onListUpdated={handleListUpdated}
          onListDeleted={handleListDeleted}
          onDragStart={handleCardDragStart}
          onDragEnd={handleCardDragEnd}
          onDropCard={handleCardDrop}
          onColDragStart={handleColDragStart}
          onColDragOver={handleColDragOver}
          onColDrop={handleColDrop}
          isDragOver={dropOverListId === list.id}
          activeDragCardId={activeDragCardId}
          canAddCard={userPerms?.can_add_card ?? true}
          canDeleteList={userPerms?.can_delete_list ?? true}
        />
      ))}

      {/* Add list */}
      {canAddList && (
        addingList ? (
          <div className="add-list-form">
            <input
              className="add-list-input"
              placeholder="List name..."
              autoFocus
              value={newListTitle}
              onChange={(e) => setNewListTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleAddList(); if (e.key === 'Escape') { setAddingList(false); setNewListTitle(''); } }}
            />
            <div className="add-card-actions">
              <button className="btn-primary btn-sm" onClick={handleAddList}>Add list</button>
              <button className="icon-btn-xs" onClick={() => { setAddingList(false); setNewListTitle(''); }}>✕</button>
            </div>
          </div>
        ) : (
          <button className="add-list-btn" onClick={() => setAddingList(true)}>
            <Plus size={16} /> Add a list
          </button>
        )
      )}
    </div>
  );
}
