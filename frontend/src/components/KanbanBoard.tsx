import { useState, useRef, useEffect } from 'react';
import { Plus, X } from 'lucide-react';
import type { Board, Card, List, UserPerms } from '../types';
import KanbanColumn from './KanbanColumn';
import type { DragState } from './KanbanColumn';
import api from '../api/client';
import { enqueueSave } from '../utils/saveQueue';
import { showToast } from '../utils/dialog';
import { undoKey } from '../utils/useHistory';

interface Props {
  board: Board;
  onCardClick: (card: Card) => void;
  onBoardChange: (board: Board) => void;
  userPerms?: UserPerms;
  cardFilter?: (card: Card) => boolean;
  cardSort?: (a: Card, b: Card) => number;
  filtersActive?: boolean;
  /** a sort is on: cards can still move to another list (the sort decides where they show) */
  sortActive?: boolean;
  /** the page header owns "Add new list" */
  hideAddList?: boolean;
  /** owner / board admin: show "Manage list" in each list's menu */
  canManageLists?: boolean;
  onManageList?: (list: List) => void;
  /** a list rule refused a move or a new card */
  onRuleError?: (message: string) => void;
  /** 0.5–1.3: scales lists and cards (the board itself still fills the screen) */
  zoom?: number;
}

const EDGE = 70;        // px from a scroll edge where auto-scroll starts
const MAX_SPEED = 18;   // px per frame

export default function KanbanBoard({ board, onCardClick, onBoardChange, userPerms, cardFilter, cardSort, filtersActive, sortActive, hideAddList, canManageLists = false, onManageList, onRuleError, zoom = 1 }: Props) {
  const canAddList = userPerms?.can_add_list ?? true;
  const canEditCard = userPerms?.can_edit_card ?? true;
  const [addingList, setAddingList] = useState(false);
  const listLock = useRef(false);
  const moveSeq = useRef(0);
  const [newListTitle, setNewListTitle] = useState('');
  const [dropOverListId, setDropOverListId] = useState<number | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const boardLatest = useRef(board);
  boardLatest.current = board;
  const dragRef = useRef<DragState | null>(null);
  const suppressClick = useRef(false);
  const busy = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const draggingListId = useRef<number | null>(null);

  const idPrefix = (board.title.replace(/[^a-z0-9]/gi, '').slice(0, 3) || 'TSK').toUpperCase();
  const sortedLists = [...board.lists].sort((a, b) => a.position - b.position);
  const dragDisabled = !!filtersActive || !canEditCard;

  useEffect(() => () => cleanupRef.current?.(), []);

  const updateDrag = (d: DragState | null) => { dragRef.current = d; setDrag(d); };

  /** Tell the user a save failed and why (a rule the server enforced, or the connection). */
  const reportSaveError = (err: unknown) => {
    const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
    const offline = !(err as { response?: unknown })?.response;
    onRuleError?.(detail || (offline ? 'Couldn’t save that move: check your internet connection. The card was put back.'
      : 'Couldn’t save that move. The card was put back; please try again.'));
  };

  // ── Undo / redo on the board (Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z): card moves and done ticks ──
  type Step = { label: string; undo: () => Promise<void>; redo: () => Promise<void> };
  const undoStack = useRef<Step[]>([]);
  const redoStack = useRef<Step[]>([]);
  const pushStep = (st: Step) => { undoStack.current.push(st); if (undoStack.current.length > 50) undoStack.current.shift(); redoStack.current = []; };
  type Order = { listId: number; ids: number[] };
  const orderOf = (b: Board, listId: number): Order => ({
    listId, ids: [...(b.lists.find((l) => l.id === listId)?.cards ?? [])].sort((a, c) => a.position - c.position || a.id - c.id).map((c) => c.id),
  });
  /** put lists back in these card orders (the first list is the one gaining a card, so it's saved first) */
  const applyOrders = async (orders: Order[]) => {
    const b = boardLatest.current;
    const byId = new Map(b.lists.flatMap((l) => l.cards).map((c) => [c.id, c]));
    const lists = b.lists.map((l) => {
      const o = orders.find((x) => x.listId === l.id);
      if (!o) return l;
      return { ...l, cards: o.ids.map((id) => byId.get(id)).filter((c): c is Card => !!c).map((c, i) => ({ ...c, list_id: l.id, position: i })) };
    });
    onBoardChange({ ...b, lists });
    await enqueueSave(async () => { for (const o of orders) await api.patch(`/api/lists/${o.listId}/cards/reorder`, { card_ids: o.ids }); });
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const u = undoKey(e);
      if (!u || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      // typing somewhere, or a window is open: that place has its own undo
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]'))) return;
      if (document.querySelector('.modal-overlay, .dlg-overlay, [role="dialog"]')) return;
      const st = (u === 'undo' ? undoStack : redoStack).current.pop();
      if (!st) return;
      e.preventDefault();
      (u === 'undo' ? redoStack : undoStack).current.push(st);
      (u === 'undo' ? st.undo() : st.redo())
        .then(() => showToast(`${u === 'undo' ? 'Undone' : 'Redone'}: ${st.label}`))
        .catch((err) => reportSaveError(err));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });   // eslint-disable-line react-hooks/exhaustive-deps

  // ── Commit a finished card move (optimistic, then persist) ───────────────────
  const commitMove = async (d: DragState) => {
    const b = boardLatest.current;
    const fromList = b.lists.find((l) => l.id === d.fromListId);
    const toList = b.lists.find((l) => l.id === d.overListId);
    if (!fromList || !toList) return;

    const sortedFrom = [...fromList.cards].sort((a, c) => a.position - c.position || a.id - c.id);
    const moved = sortedFrom.find((c) => c.id === d.cardId);
    if (!moved) return;
    const withoutCard = sortedFrom.filter((c) => c.id !== d.cardId);

    if (sortActive && d.fromListId === d.overListId) return;      // sorted: the order within a list comes from the sort
    if (sortActive) d = { ...d, overIndex: toList.cards.length };  // sorted: drop at the end; the sort places it
    if (d.fromListId === d.overListId) {
      const reordered = [...withoutCard];
      reordered.splice(Math.min(d.overIndex, reordered.length), 0, moved);
      const positioned = reordered.map((c, i) => ({ ...c, position: i }));
      if (positioned.every((c, i) => sortedFrom[i]?.id === c.id)) return; // dropped where it started
      onBoardChange({ ...b, lists: b.lists.map((l) => (l.id === d.fromListId ? { ...l, cards: positioned } : l)) });
      const seq = ++moveSeq.current;
      try {
        await enqueueSave(() => api.patch(`/api/lists/${d.fromListId}/cards/reorder`, { card_ids: positioned.map((c) => c.id) }));
        const before = { listId: d.fromListId, ids: sortedFrom.map((c) => c.id) }, after = { listId: d.fromListId, ids: positioned.map((c) => c.id) };
        pushStep({ label: `moved "${moved.title}"`, undo: () => applyOrders([before]), redo: () => applyOrders([after]) });
      } catch (err) {
        if (seq === moveSeq.current) onBoardChange(b);   // nothing newer on top of it: show the saved order again
        reportSaveError(err);
      }
    } else {
      const newFrom = withoutCard.map((c, i) => ({ ...c, position: i }));
      const sortedTo = [...toList.cards].sort((a, c) => a.position - c.position || a.id - c.id);
      sortedTo.splice(Math.min(d.overIndex, sortedTo.length), 0, { ...moved, list_id: d.overListId });
      const newTo = sortedTo.map((c, i) => ({ ...c, position: i }));
      onBoardChange({
        ...b,
        lists: b.lists.map((l) => (l.id === d.fromListId ? { ...l, cards: newFrom } : l.id === d.overListId ? { ...l, cards: newTo } : l)),
      });
      // Saved through the shared queue so quick moves reach the server in the order they were made.
      // 1) the list the card goes into: this is the save that actually moves it (and checks list rules)
      // 2) renumber the list it left; if only this fails the move still stands
      const seq = ++moveSeq.current;
      try {
        await enqueueSave(async () => {
          await api.patch(`/api/lists/${d.overListId}/cards/reorder`, { card_ids: newTo.map((c) => c.id) });
          await api.patch(`/api/lists/${d.fromListId}/cards/reorder`, { card_ids: newFrom.map((c) => c.id) })
            .catch((err) => console.warn('could not renumber the old list', err));
        });
        const fromBefore = { listId: d.fromListId, ids: sortedFrom.map((c) => c.id) };
        const toBefore = orderOf(b, d.overListId);
        const fromAfter = { listId: d.fromListId, ids: newFrom.map((c) => c.id) };
        const toAfter = { listId: d.overListId, ids: newTo.map((c) => c.id) };
        pushStep({
          label: `moved "${moved.title}" to ${toList.title}`,
          undo: () => applyOrders([fromBefore, toBefore]),
          redo: () => applyOrders([toAfter, fromAfter]),
        });
      } catch (err) {
        if (seq === moveSeq.current) onBoardChange(b);   // not moved on the server: put it back
        reportSaveError(err);                            // (the board also reloads the saved state)
      }
    }
  };

  // ── Pointer-based card drag (smooth floating card + animated placeholder) ───
  const startPointerDrag = (e: React.PointerEvent, card: Card, el: HTMLElement) => {
    if (busy.current || dragDisabled) return;
    // On touch screens only the grip starts a drag, so the board can still scroll.
    if (e.pointerType === 'touch' && !(e.target as HTMLElement).closest('.card-drag-handle')) return;

    const startX = e.clientX, startY = e.clientY;
    const rect = el.getBoundingClientRect();
    const offX = startX - rect.left, offY = startY - rect.top;
    let x = startX, y = startY;
    let active = false;
    let clone: HTMLElement | null = null;
    let raf = 0;

    const target = () => {
      const cols = Array.from(containerRef.current?.querySelectorAll<HTMLElement>('.kanban-column') ?? []);
      if (!cols.length) return null;
      let best = cols[0], bestD = Infinity;
      for (const c of cols) {
        const r = c.getBoundingClientRect();
        const dist = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        if (dist < bestD) { best = c; bestD = dist; }
      }
      const listId = Number(best.dataset.listId);
      const cardsEl = best.querySelector<HTMLElement>('.column-cards');
      // Use layout positions (offsetTop/offsetHeight), not getBoundingClientRect: the reflow
      // animation moves cards with transforms, and reading those mid-flight made the target flip-flop.
      let idx = 0, offset = 0;
      if (cardsEl) {
        const cr = cardsEl.getBoundingClientRect();
        const base = cr.top + cardsEl.clientTop - cardsEl.scrollTop;
        const cur = dragRef.current;
        const sameCol = cur?.overListId === listId;
        for (const ch of Array.from(cardsEl.children) as HTMLElement[]) {
          if (ch.classList.contains('card-ghost')) { offset = ch.offsetHeight + 8; continue; }
          if (!ch.classList.contains('kanban-card') || ch.classList.contains('is-dragging')) continue;
          const top = base + ch.offsetTop - offset;
          // small dead-zone around the midpoint so hovering right on the line doesn't jitter
          const bias = sameCol ? (idx < (cur?.overIndex ?? 0) ? -6 : 6) : 0;
          if (y < top + ch.offsetHeight / 2 + bias) break;
          idx++;
        }
      }
      return { listId, idx, cardsEl };
    };

    const refreshTarget = () => {
      const t = target();
      const cur = dragRef.current;
      if (!t || !cur) return;
      if (t.listId !== cur.overListId || t.idx !== cur.overIndex) {
        updateDrag({ ...cur, overListId: t.listId, overIndex: t.idx });
      }
    };

    const place = () => {
      if (clone) clone.style.transform = `translate3d(${x - offX}px, ${y - offY}px, 0) rotate(3deg) scale(1.04)`;
    };

    const loop = () => {
      const cont = containerRef.current;
      if (cont) {
        const r = cont.getBoundingClientRect();
        let dx = 0;
        if (x < r.left + EDGE) dx = -Math.ceil(((r.left + EDGE - x) / EDGE) * MAX_SPEED);
        else if (x > r.right - EDGE) dx = Math.ceil(((x - (r.right - EDGE)) / EDGE) * MAX_SPEED);
        if (dx) cont.scrollLeft += dx;

        const t = target();
        const cardsEl = t?.cardsEl;
        if (cardsEl) {
          const cr = cardsEl.getBoundingClientRect();
          let dy = 0;
          if (y < cr.top + EDGE) dy = -Math.ceil(((cr.top + EDGE - y) / EDGE) * MAX_SPEED);
          else if (y > cr.bottom - EDGE) dy = Math.ceil(((y - (cr.bottom - EDGE)) / EDGE) * MAX_SPEED);
          if (dy) cardsEl.scrollTop += dy;
        }
        if (dx || (t && dragRef.current)) refreshTarget();
      }
      raf = requestAnimationFrame(loop);
    };

    const teardown = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
      cancelAnimationFrame(raf);
      clone?.remove();
      clone = null;
      document.body.classList.remove('is-card-dragging');
      cleanupRef.current = null;
    };

    const begin = () => {
      active = true;
      clone = el.cloneNode(true) as HTMLElement;
      clone.removeAttribute('data-card-id');
      clone.classList.add('drag-clone');
      Object.assign(clone.style, { width: `${rect.width}px`, height: `${rect.height}px` });
      document.body.appendChild(clone);
      document.body.classList.add('is-card-dragging');
      const list = boardLatest.current.lists.find((l) => l.id === card.list_id);
      const index = list ? [...list.cards].sort((a, b) => a.position - b.position).findIndex((c) => c.id === card.id) : 0;
      updateDrag({ cardId: card.id, fromListId: card.list_id, overListId: card.list_id, overIndex: Math.max(index, 0), height: rect.height });
      cleanupRef.current = () => { teardown(); updateDrag(null); };
      raf = requestAnimationFrame(loop);
    };

    const onMove = (ev: PointerEvent) => {
      x = ev.clientX; y = ev.clientY;
      if (!active) {
        if (Math.hypot(x - startX, y - startY) < 5) return;
        begin();
      }
      ev.preventDefault();
      place();
      refreshTarget();
    };

    const onCancel = () => {
      if (!active) { teardown(); return; }
      teardown();
      updateDrag(null);
    };

    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') onCancel(); };

    const onUp = () => {
      if (!active) { teardown(); return; }
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 0);
      const final = dragRef.current;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
      cancelAnimationFrame(raf);

      const finish = () => {
        clone?.remove();
        clone = null;
        document.body.classList.remove('is-card-dragging');
        cleanupRef.current = null;
        busy.current = false;
        updateDrag(null);
        if (final) commitMove(final);
      };

      // Settle: glide the floating card into the placeholder slot, then commit.
      const ghost = containerRef.current?.querySelector<HTMLElement>('.card-ghost');
      if (clone && ghost) {
        busy.current = true;
        const g = ghost.getBoundingClientRect();
        clone.style.transition = 'transform 170ms cubic-bezier(0.2, 0.8, 0.2, 1), box-shadow 170ms';
        clone.style.transform = `translate3d(${g.left}px, ${g.top}px, 0) rotate(0deg)`;
        clone.classList.add('is-settling');
        setTimeout(finish, 175);
      } else {
        finish();
      }
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
    cleanupRef.current = teardown;
  };

  // ── List (column) drag handlers — native HTML5, started from the header ─────
  const handleColDragStart = (e: React.DragEvent, listId: number) => {
    draggingListId.current = listId;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('list-drag', 'true');
  };

  const handleColDragOver = (e: React.DragEvent, listId: number) => {
    if (e.dataTransfer.types.includes('list-drag') && draggingListId.current !== null) setDropOverListId(listId);
  };

  const handleColDrop = async (e: React.DragEvent, toListId: number) => {
    e.preventDefault();
    setDropOverListId(null);
    if (e.dataTransfer.getData('list-drag') !== 'true') return;
    const fromListId = draggingListId.current;
    draggingListId.current = null;
    if (fromListId === null || fromListId === toListId) return;

    const ordered = [...sortedLists];
    const fromIdx = ordered.findIndex((l) => l.id === fromListId);
    const toIdx = ordered.findIndex((l) => l.id === toListId);
    const [moved] = ordered.splice(fromIdx, 1);
    ordered.splice(toIdx, 0, moved);
    const reordered = ordered.map((l, i) => ({ ...l, position: i }));
    onBoardChange({ ...board, lists: reordered });
    try {
      await enqueueSave(() => api.patch(`/api/boards/${board.id}/lists/reorder`, { list_ids: reordered.map((l) => l.id) }));
    } catch (err) {
      console.error('list reorder persist failed', err);
    }
  };

  // ── List actions ──────────────────────────────────────────────────────────
  const handleAddList = async () => {
    if (!newListTitle.trim() || listLock.current) return;
    listLock.current = true;
    try {
      const { data } = await api.post(`/api/boards/${board.id}/lists`, { title: newListTitle.trim() });
      onBoardChange({ ...board, lists: [...board.lists, { ...data, cards: [] }] });
      setNewListTitle('');
      setAddingList(false);
    } catch (err) {
      console.error(err);
    } finally { listLock.current = false; }
  };

  const handleCardAdded = (listId: number, card: Card) => {
    onBoardChange({ ...board, lists: board.lists.map((l) => (l.id === listId ? { ...l, cards: [...l.cards, card] } : l)) });
    // bring the new card into view (scrolling its list and the board) and flash it briefly
    const show = (tries: number) => {
      const el = containerRef.current?.querySelector<HTMLElement>(`[data-card-id="${card.id}"]`);
      if (!el) { if (tries > 0) window.setTimeout(() => show(tries - 1), 50); return; }
      el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
      el.classList.add('is-new');
      window.setTimeout(() => el.classList.remove('is-new'), 1600);
    };
    window.setTimeout(() => show(40), 0);    // up to ~2 s for the card to appear
  };

  /** Tick a card off as done (or undo it) right on the board. */
  const handleToggleDone = async (card: Card, fromHistory = false) => {
    const b = boardLatest.current;
    const next = !(b.lists.flatMap((l) => l.cards).find((c) => c.id === card.id) ?? card).is_completed;
    const apply = (val: boolean) => (bd: Board) => ({ ...bd, lists: bd.lists.map((l) => ({ ...l, cards: l.cards.map((c) => (c.id === card.id ? { ...c, is_completed: val } : c)) })) });
    onBoardChange(apply(next)(b));
    try {
      await enqueueSave(() => api.put(`/api/cards/${card.id}`, { is_completed: next }));
      if (!fromHistory) {
        const flip = async () => { await handleToggleDone(card, true); };
        pushStep({ label: `marked "${card.title}" ${next ? 'done' : 'not done'}`, undo: flip, redo: flip });
      }
    } catch (err) {
      onBoardChange(apply(!next)(boardLatest.current));
      if (fromHistory) throw err;
      reportSaveError(err);
    }
  };

  const handleListUpdated = (updated: List) => {
    onBoardChange({ ...board, lists: board.lists.map((l) => (l.id === updated.id ? { ...l, title: updated.title } : l)) });
  };

  const handleListDeleted = (listId: number) => {
    onBoardChange({ ...board, lists: board.lists.filter((l) => l.id !== listId) });
  };

  const handleCardClick = (card: Card) => {
    if (suppressClick.current) return;
    onCardClick(card);
  };

  // Wheel = vertical only (the list under the pointer). Shift + wheel = sideways across lists.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;                                    // pinch / browser zoom
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1;
      if (e.shiftKey) {
        e.preventDefault();
        el.scrollLeft += (e.deltaY || e.deltaX) * unit;
        return;
      }
      if (e.deltaX === 0) return;                               // plain wheel: let the list scroll natively
      // a diagonal/trackpad gesture: keep only the vertical part
      e.preventDefault();
      const list = (e.target as HTMLElement).closest('.column-cards') as HTMLElement | null;
      if (list) list.scrollTop += e.deltaY * unit;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Like Trello: hold the left mouse button on an empty part of the board and drag to scroll sideways.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const SKIP = '.kanban-card, .column-header, button, a, input, textarea, select, label, [contenteditable="true"], [role="menu"], .add-list-pop, .board-create-form';
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest(SKIP)) return;
      const startX = e.clientX, startLeft = el.scrollLeft;
      let moved = false;
      const onMove = (ev: MouseEvent) => {
        const dx = ev.clientX - startX;
        if (!moved && Math.abs(dx) < 4) return;          // a plain click stays a click
        moved = true;
        el.classList.add('is-panning');
        el.scrollLeft = startLeft - dx;
        ev.preventDefault();
      };
      const onUp = () => {
        el.classList.remove('is-panning');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    };
    el.addEventListener('mousedown', onDown);
    return () => el.removeEventListener('mousedown', onDown);
  }, []);

  return (
    <div
      className="kanban-board"
      ref={containerRef}
      style={{ '--bz': zoom } as React.CSSProperties}
      data-zoomed={zoom !== 1 || undefined}
    >
      {sortedLists.map((list) => (
        <KanbanColumn
          key={list.id}
          list={list}
          drag={drag}
          dragDisabled={dragDisabled}
          cardFilter={cardFilter}
          cardSort={cardSort}
          idPrefix={idPrefix}
          onCardClick={handleCardClick}
          onCardAdded={handleCardAdded}
          onListUpdated={handleListUpdated}
          onListDeleted={handleListDeleted}
          onCardPointerDown={startPointerDrag}
          onColDragStart={handleColDragStart}
          onColDragOver={handleColDragOver}
          onColDrop={handleColDrop}
          isDragOver={dropOverListId === list.id}
          canAddCard={userPerms?.can_add_card ?? true}
          canDeleteList={userPerms?.can_delete_list ?? true}
          canManageList={canManageLists}
          onManage={onManageList}
          onRuleError={onRuleError}
          onToggleDone={canEditCard ? (c) => { void handleToggleDone(c); } : undefined}
        />
      ))}

      {canAddList && !hideAddList && (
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
              <button className="icon-btn-xs" onClick={() => { setAddingList(false); setNewListTitle(''); }} aria-label="Cancel"><X size={14} /></button>
            </div>
          </div>
        ) : (
          <button className="add-list-btn" onClick={() => setAddingList(true)}>
            <Plus size={16} /> Add new list
          </button>
        )
      )}
    </div>
  );
}
