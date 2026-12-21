import { useState } from 'react';
import { useEffect, useRef } from 'react';
import { Plus, Pencil, Trash2, X, Archive, MoreHorizontal, SlidersHorizontal, Lock, CircleCheck } from 'lucide-react';
import type { List, Card } from '../types';
import KanbanCard from './KanbanCard';
import api from '../api/client';
import { useFlip } from '../hooks/useFlip';
import { useDuplicates } from './duplicates';
import { askConfirm } from '../utils/dialog';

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
  cardSort?: (a: Card, b: Card) => number;
  idPrefix?: string;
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
  canManageList?: boolean;
  onManage?: (list: List) => void;
  onRuleError?: (message: string) => void;
  onToggleDone?: (card: Card) => void;
}

export default function KanbanColumn({
  list, drag, dragDisabled, cardFilter, cardSort, idPrefix, onCardClick, onCardAdded, onListUpdated, onListDeleted,
  onCardPointerDown, onColDragStart, onColDragOver, onColDrop,
  isDragOver, canAddCard = true, canDeleteList = true, canManageList = false, onManage, onRuleError, onToggleDone,
}: Props) {
  const [addingCard, setAddingCard] = useState(false);
  const [newCardTitle, setNewCardTitle] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [listTitle, setListTitle] = useState(list.title);
  const flipRef = useFlip<HTMLDivElement>();
  const { checkSimilar } = useDuplicates();
  const [menuOpen, setMenuOpen] = useState(false);
  const addLock = useRef(false);
  const [addBusy, setAddBusy] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen]);

  const sortedCards = [...list.cards].sort(cardSort ?? ((a, b) => a.position - b.position || a.id - b.id));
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
          idPrefix={idPrefix}
          isDragging={dragging}
          dragDisabled={dragDisabled}
          onClick={() => onCardClick(card)}
          onPointerDownDrag={onCardPointerDown}
          onToggleDone={onToggleDone}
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
    if (!newCardTitle.trim() || addLock.current) return;   // one request at a time, however fast you click
    addLock.current = true;
    setAddBusy(true);
    try {
      const { data } = await api.post(`/api/lists/${list.id}/cards`, { title: newCardTitle.trim() });
      onCardAdded(list.id, data);
      checkSimilar(data.id, data.title);
      setNewCardTitle('');
      setAddingCard(false);
    } catch (err) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      if (detail) onRuleError?.(detail); else console.error(err);
    } finally {
      addLock.current = false;
      setAddBusy(false);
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
    if (!(await askConfirm(`Delete list "${list.title}" and all its cards permanently?\n\nTip: use Archive to keep it and restore later.`))) return;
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
          <span className="col-dot" aria-hidden="true" style={list.color ? { background: list.color } : undefined} />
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
          <span className={`column-count${list.wip_limit && sortedCards.length >= list.wip_limit ? ' column-count--full' : ''}`}
            title={list.wip_limit ? `Card limit: ${list.wip_limit}` : undefined}>
            {filtering ? `${visibleCards.length}/${sortedCards.length}` : list.wip_limit ? `${sortedCards.length}/${list.wip_limit}` : sortedCards.length}
          </span>
          {list.auto_complete && <span className="col-rule" title="Cards are marked done when they arrive here"><CircleCheck size={13} /></span>}
          {(list.allowed_roles?.length ?? 0) > 0 && <span className="col-rule" title="Only some roles can move cards in or out"><Lock size={12} /></span>}
        </div>
        <div className="column-actions">
          {canAddCard && (
            <button className="col-btn" onClick={() => setAddingCard(true)} title="Add a card" aria-label={`Add a card to ${list.title}`}><Plus size={15} /></button>
          )}
          <div className="col-menu-wrap" ref={menuRef}>
            <button className="col-btn" onClick={() => setMenuOpen((v) => !v)} aria-label="List actions" aria-expanded={menuOpen}><MoreHorizontal size={15} /></button>
            {menuOpen && (
              <div className="col-menu" role="menu">
                {canManageList && onManage && (
                  <button role="menuitem" onClick={() => { setMenuOpen(false); onManage(list); }}><SlidersHorizontal size={13} /> Manage list</button>
                )}
                <button role="menuitem" onClick={() => { setMenuOpen(false); setEditingTitle(true); }}><Pencil size={13} /> Rename</button>
                {canDeleteList && (
                  <>
                    <button role="menuitem" onClick={() => { setMenuOpen(false); handleArchiveList(); }}><Archive size={13} /> Archive list</button>
                    <button role="menuitem" className="danger" onClick={() => { setMenuOpen(false); handleDeleteList(); }}><Trash2 size={13} /> Delete permanently</button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {list.description && <p className="column-desc">{list.description}</p>}

      <div className="column-cards" ref={flipRef}>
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
              <button className="btn-primary btn-sm" onClick={handleAddCard} disabled={addBusy}>{addBusy ? 'Adding…' : 'Add card'}</button>
              <button className="icon-btn-xs" onClick={() => { setAddingCard(false); setNewCardTitle(''); }}><X size={16} /></button>
            </div>
          </div>
        ) : (
          <button className="add-card-btn" onClick={() => setAddingCard(true)}>
            <Plus size={14} /> Add new task
          </button>
        )
      )}
    </div>
  );
}
