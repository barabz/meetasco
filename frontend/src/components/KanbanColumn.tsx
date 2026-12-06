import { useState } from 'react';
import { Plus, Pencil, Trash2, X, Archive } from 'lucide-react';
import type { List, Card } from '../types';
import KanbanCard from './KanbanCard';
import api from '../api/client';

export interface DragState {
  cardId: number;
  fromListId: number;
  overListId: number;
  overIndex: number;
  height: number;
}

interface Props {
  list: List;
  drag: DragState | null;
  dragDisabled: boolean;
  cardFilter?: (card: Card) => boolean;
  onCardClick: (card: Card) => void;
  onCardAdded: (listId: number, card: Card) => void;
  onListUpdated: (list: List) => void;
  onListDeleted: (listId: number) => void;
  onCardPointerDown: (e: React.PointerEvent, card: Card, el: HTMLElement) => void;
  onColDragStart: (e: React.DragEvent, listId: number) => void;
  onColDragOver: (e: React.DragEvent, listId: number) => void;
  onColDrop: (e: React.DragEvent, listId: number) => void;
  isDragOver: boolean;
  canAddCard?: boolean;
  canDeleteList?: boolean;
}

export default function KanbanColumn({
  list, drag, dragDisabled, cardFilter, onCardClick, onCardAdded, onListUpdated, onListDeleted,
  onCardPointerDown, onColDragStart, onColDragOver, onColDrop,
  isDragOver, canAddCard = true, canDeleteList = true,
}: Props) {
  const [addingCard, setAddingCard] = useState(false);
  const [newCardTitle, setNewCardTitle] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [listTitle, setListTitle] = useState(list.title);

  const sortedCards = [...list.cards].sort((a, b) => a.position - b.position);
  const visibleCards = cardFilter ? sortedCards.filter(cardFilter) : sortedCards;
  const filtering = visibleCards.length !== sortedCards.length;

  const renderCards = () => {
    const nodes: React.ReactNode[] = [];
    const ghostHere = drag && drag.overListId === list.id;
    let slot = 0; // index among non-dragging cards

    for (const card of visibleCards) {
      const dragging = drag?.cardId === card.id;
      if (!dragging && ghostHere && drag!.overIndex === slot) {
        nodes.push(<div key="ghost" className="card-ghost" style={{ height: drag!.height }} />);
      }
      nodes.push(
        <KanbanCard
          key={card.id}
          card={card}
          isDragging={dragging}
          dragDisabled={dragDisabled}
          onClick={() => onCardClick(card)}
          onPointerDownDrag={onCardPointerDown}
        />
      );
      if (!dragging) slot++;
    }
    if (ghostHere && drag!.overIndex >= slot) {
      nodes.push(<div key="ghost" className="card-ghost" style={{ height: drag!.height }} />);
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
    if (!confirm(`Delete list "${list.title}" and all its cards permanently?\n\nTip: use Archive to keep it and restore later.`)) return;
    try {
      await api.delete(`/api/lists/${list.id}`);
      onListDeleted(list.id);
    } catch (err) {
      console.error(err);
    }
  };

  const handleArchiveList = async () => {
    try {
      await api.post(`/api/lists/${list.id}/archive`);
      onListDeleted(list.id);
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div
      className={`kanban-column${isDragOver ? ' col-drop-target' : ''}${drag?.overListId === list.id ? ' col-card-over' : ''}`}
      data-list-id={list.id}
      onDragOver={(e) => { e.preventDefault(); onColDragOver(e, list.id); }}
      onDrop={(e) => onColDrop(e, list.id)}
    >
      <div
        className="column-header"
        draggable={!editingTitle}
        onDragStart={(e) => {
          const col = (e.currentTarget as HTMLElement).closest('.kanban-column');
          if (col) e.dataTransfer.setDragImage(col, 20, 20);
          onColDragStart(e, list.id);
        }}
      >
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
            <span className="column-title" onDoubleClick={() => setEditingTitle(true)}>{list.title}</span>
          )}
          <span className="column-count">{filtering ? `${visibleCards.length}/${sortedCards.length}` : sortedCards.length}</span>
        </div>
        <div className="column-actions">
          <button className="icon-btn-xs" onClick={() => setEditingTitle(true)} title="Rename"><Pencil size={12} /></button>
          {canDeleteList && (
            <>
              <button className="icon-btn-xs" onClick={handleArchiveList} title="Archive list"><Archive size={12} /></button>
              <button className="icon-btn-xs danger" onClick={handleDeleteList} title="Delete permanently"><Trash2 size={12} /></button>
            </>
          )}
        </div>
      </div>

      <div className="column-cards">
        {renderCards()}
        {filtering && visibleCards.length === 0 && <p className="column-empty">No matching cards</p>}
      </div>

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
              <button className="icon-btn-xs" onClick={() => { setAddingCard(false); setNewCardTitle(''); }}><X size={16} /></button>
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
