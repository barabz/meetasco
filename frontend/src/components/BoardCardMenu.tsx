import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal, ExternalLink, Pencil, Archive, X, Check, LogOut } from 'lucide-react';
import api from '../api/client';
import type { BoardSummary } from '../types';
import { askConfirm, showToast } from '../utils/dialog';

const COLORS = ['#D97757', '#C46644', '#7B8C60', '#5A90A8', '#B85040', '#8b5cf6', '#ec4899', '#14b8a6', '#eab308', '#64748b'];
const errText = (e: unknown, fb: string) => {
  const d = (e as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  return typeof d === 'string' ? d : fb;
};

/** Edit a board's name, description and colour. */
function EditBoardModal({ board, onClose, onSaved }: { board: BoardSummary; onClose: () => void; onSaved: (b: BoardSummary) => void }) {
  const [title, setTitle] = useState(board.title);
  const [description, setDescription] = useState(board.description ?? '');
  const [color, setColor] = useState(board.color);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async () => {
    if (!title.trim()) { setError('The board needs a name.'); return; }
    if (busy) return;
    setBusy(true); setError('');
    try {
      const { data } = await api.put(`/api/boards/${board.id}`, { title: title.trim(), description: description.trim(), color });
      onSaved({ ...board, title: data.title, description: data.description, color: data.color });
      onClose();
    } catch (e) { setError(errText(e, 'Could not save the board')); setBusy(false); }
  };

  return createPortal(
    <div className="rev-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ebm" role="dialog" aria-modal="true" aria-labelledby="ebm-title">
        <header className="ebm-head">
          <h2 id="ebm-title"><Pencil size={16} /> Edit board</h2>
          <button className="btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </header>
        <div className="ebm-body">
          <label className="ebm-field">
            <span>Name</span>
            <input className="ls-input" value={title} maxLength={100} autoFocus onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
          </label>
          <label className="ebm-field">
            <span>Description <small>optional</small></span>
            <textarea className="ls-input" rows={3} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <div className="ebm-field">
            <span>Colour</span>
            <div className="ls-colors">
              {COLORS.map((c) => (
                <button key={c} type="button" className={`ls-color${color === c ? ' on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={`Colour ${c}`} aria-pressed={color === c}>
                  {color === c && <Check size={13} color="#fff" />}
                </button>
              ))}
            </div>
          </div>
          {error && <p className="dup-msg dup-msg--bad">{error}</p>}
        </div>
        <footer className="ebm-foot">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/** The ⋯ button on a board card: open, edit or archive the board. */
export default function BoardCardMenu({ board, isOwner, onOpen, onSaved, onArchived }: {
  board: BoardSummary; isOwner: boolean;
  onOpen: () => void; onSaved: (b: BoardSummary) => void; onArchived: (id: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);

  // the card clips anything that sticks out of it, so the menu is drawn on top of the page, next to the button
  const toggle = () => {
    if (open) { setOpen(false); return; }
    const r = btnRef.current?.getBoundingClientRect();
    if (r) setPos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) });
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !menuRef.current?.contains(t)) setOpen(false);
    };
    const shut = () => setOpen(false);
    window.addEventListener('scroll', shut, true);
    window.addEventListener('resize', shut);
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc);
      window.removeEventListener('scroll', shut, true); window.removeEventListener('resize', shut);
    };
  }, [open]);

  const leave = async () => {
    setOpen(false);
    if (!(await askConfirm({ title: `Leave "${board.title}"?`, message: "You'll lose access to this board and be taken off its cards. To come back, someone has to invite you again.", confirmLabel: 'Leave board', danger: true }))) return;
    try { await api.post(`/api/boards/${board.id}/leave`); onArchived(board.id); showToast(`You left "${board.title}"`); }
    catch (e) { setError(errText(e, 'Could not leave the board')); window.setTimeout(() => setError(''), 5000); }
  };

  const archive = async () => {
    setOpen(false);
    if (!(await askConfirm(`Archive "${board.title}"? It will be hidden from your boards, and you can restore it later.`))) return;
    try { await api.post(`/api/boards/${board.id}/archive`); onArchived(board.id); }
    catch (e) { setError(errText(e, 'Could not archive the board')); window.setTimeout(() => setError(''), 4000); }
  };

  return (
    <div className="bcm" ref={ref} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <button ref={btnRef} className="bcm-btn" onClick={toggle} aria-label={`Options for ${board.title}`} aria-haspopup="menu" aria-expanded={open}>
        <MoreHorizontal size={16} />
      </button>
      {open && pos && createPortal(
        <div className="bcm-menu bcm-menu--floating" role="menu" ref={menuRef} style={{ top: pos.top, right: pos.right }}
          onClick={(e) => e.stopPropagation()}>
          <button role="menuitem" onClick={() => { setOpen(false); onOpen(); }}><ExternalLink size={14} /> Open board</button>
          {isOwner ? (
            <>
              <button role="menuitem" onClick={() => { setOpen(false); setEditing(true); }}><Pencil size={14} /> Edit board</button>
              <button role="menuitem" className="danger" onClick={archive}><Archive size={14} /> Archive board</button>
            </>
          ) : (
            <button role="menuitem" className="danger" onClick={leave}><LogOut size={14} /> Leave board</button>
          )}
        </div>,
        document.body,
      )}
      {error && <span className="bcm-err" role="alert">{error}</span>}
      {editing && <EditBoardModal board={board} onClose={() => setEditing(false)} onSaved={onSaved} />}
    </div>
  );
}
