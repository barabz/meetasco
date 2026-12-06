import { useRef, useState, useEffect } from 'react';
import { Plus, Pencil, Trash2, X } from 'lucide-react';
import type { List, Card } from '../types';
import KanbanCard from './KanbanCard';
import api from '../api/client';

interface Props {
  list: List;
  onCardClick: (card: Card) => void;
  onCardAdded: (listId: number, card: Card) => void;
  onListUpdated: (list: List) => void;
  onListDeleted: (listId: number) => void;
  onDragStart: (e: React.DragEvent, cardId: number, fromListId: number) => void;
  onDragEnd: () => void;
  onDropCard: (e: React.DragEvent, toListId: number, toIndex: number) => void;
  onColDragStart: (e: React.DragEvent, listId: number) => void;
  onColDragOver: (e: React.DragEvent, listId: number) => void;
  onColDrop: (e: React.DragEvent, listId: number) => void;
  isDragOver: boolean;
  activeDragCardId: number | null;
  canAddCard?: boolean;
  canDeleteList?: boolean;
}

export default function KanbanColumn({
  list, onCardClick, onCardAdded, onListUpdated, onListDeleted,
  onDragStart, onDragEnd, onDropCard,
  onColDragStart, onColDragOver, onColDrop,
  isDragOver, activeDragCardId, canAddCard = true, canDeleteList = true,
}: Props) {
  const [addingCard, setAddingCard] = useState(false);
  const [newCardTitle, setNewCardTitle] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [listTitle, setListTitle] = useState(list.title);
  const [ghostIndex, setGhostIndex] = useState<number | null>(null);
  const cardsRef = useRef<HTMLDivElement>(null);

  // Clear ghost when drag ends globally
  useEffect(() => {
    if (activeDragCardId === null) setGhostIndex(null);
  }, [activeDragCardId]);

  const sortedCards = [...list.cards].sort((a, b) => a.position - b.position);

  // Compute insertion index from mouse Y, excluding the dragging card's element
  const getInsertIndex = (e: React.DragEvent): number => {
    if (!cardsRef.current) return sortedCards.length;
    const cardEls = Array.from(
      cardsRef.current.querySelectorAll<HTMLElement>('.kanban-card:not(.is-dragging)')
    );
    for (let i = 0; i < cardEls.length; i++) {
      const rect = cardEls[i].getBoundingClientRect();
      if (e.clientY < rect.top + rect.height / 2) return i;
    }
    return cardEls.length;
  };

  // Render cards interleaved with ghost placeholder
  const renderCards = () => {
    const nodes: React.ReactNode[] = [];
    let nonDragIdx = 0;

    for (const card of sortedCards) {
      const dragging = card.id === activeDragCardId;
      // Insert ghost before this non-dragging card if index matches
      if (!dragging && ghostIndex === nonDragIdx) {
        nodes.push(<div key="ghost" className="card-ghost" />);
      }
      nodes.push(
        <KanbanCard
          key={card.id}
          card={card}
          isDragging={dragging}
          onClick={() => onCardClick(card)}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
        />
      );
      if (!dragging) nonDragIdx++;
    }

    // Ghost at end (after all non-dragging cards)
    if (ghostIndex !== null && ghostIndex >= nonDragIdx) {
      nodes.push(<div key="ghost" className="card-ghost" />);
    }

    return nodes;
  };

  const handleAddCard = async () => {
    if (!newCardTitle.trim()) return;
    try {
      const { data } = await api.post(`/api/lists/${list.id}/cards`, { title: newCardTitle.trim() });
      onCardAdded(list.id, data);
      setNewCardTitle('');
      setAddingCard(false);
    } catch (err) {
      console.error(err);
    }
  };

  const handleRenameList = async () => {
    if (!listTitle.trim()) { setListTitle(list.title); setEditingTitle(false); return; }
    try {
      const { data } = await api.put(`/api/lists/${list.id}`, { title: listTitle.trim() });
      onListUpdated(data);
    } finally {
      setEditingTitle(false);
    }
  };

  const handleDeleteList = async () => {
    if (!confirm(`Delete list "${list.title}" and all its cards?`)) return;
    try {
      await api.delete(`/api/lists/${list.id}`);
      onListDeleted(list.id);
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div
      className={`kanban-column${isDragOver ? ' col-drop-target' : ''}`}
      draggable
      onDragStart={(e) => onColDragStart(e, list.id)}
      onDragOver={(e) => { e.preventDefault(); onColDragOver(e, list.id); }}
      onDrop={(e) => onColDrop(e, list.id)}
    >
      {/* Column header */}
      <div className="column-header" onClick={(e) => e.stopPropagation()}>
        <div className="column-header-left">
          {editingTitle ? (
            <input
              className="column-title-input"
              value={listTitle}
              autoFocus
              onChange={(e) => setListTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleRenameList(); if (e.key === 'Escape') { setListTitle(list.title); setEditingTitle(false); } }}
              onBlur={handleRenameList}
            />
          ) : (
            <span className="column-title" onDoubleClick={() => setEditingTitle(true)}>
              {list.title}
            </span>
          )}
          <span className="column-count">{list.cards.length}</span>
        </div>
        <div className="column-actions">
          <button className="icon-btn-xs" onClick={() => setEditingTitle(true)} title="Rename">
            <Pencil size={12} />
          </button>
          {canDeleteList && (
            <button className="icon-btn-xs danger" onClick={handleDeleteList} title="Delete">
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Cards drop zone */}
      <div
        ref={cardsRef}
        className="column-cards"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('card-drag')) {
            e.preventDefault();
            e.stopPropagation();
            setGhostIndex(getInsertIndex(e));
          }
        }}
        onDragLeave={(e) => {
          if (!cardsRef.current?.contains(e.relatedTarget as Node)) {
            setGhostIndex(null);
          }
        }}
        onDrop={(e) => {
          e.stopPropagation();
          const idx = ghostIndex ?? sortedCards.filter(c => c.id !== activeDragCardId).length;
          setGhostIndex(null);
          onDropCard(e, list.id, idx);
        }}
      >
        {renderCards()}
      </div>

      {/* Add card */}
      {canAddCard && (
        addingCard ? (
          <div className="add-card-form">
            <textarea
              className="add-card-input"
              placeholder="Card title..."
              rows={2}
              autoFocus
              value={newCardTitle}
              onChange={(e) => setNewCardTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleAddCard(); } if (e.key === 'Escape') { setAddingCard(false); setNewCardTitle(''); } }}
            />
            <div className="add-card-actions">
              <button className="btn-primary btn-sm" onClick={handleAddCard}>Add card</button>
              <button className="icon-btn-xs" onClick={() => { setAddingCard(false); setNewCardTitle(''); }}>
                <X size={16} />
              </button>
            </div>
          </div>
        ) : (
          <button className="add-card-btn" onClick={() => setAddingCard(true)}>
            <Plus size={14} /> Add a card
          </button>
        )
      )}
    </div>
  );
}
