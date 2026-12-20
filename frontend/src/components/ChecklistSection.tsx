import { useState } from 'react';
import { CheckSquare, Plus, Trash2, X } from 'lucide-react';
import type { Card, Checklist } from '../types';
import api from '../api/client';
import { askConfirm } from '../utils/dialog';

interface Props {
  card: Card;
  canEdit: boolean;
  onUpdated: (card: Card) => void;
}

function Progress({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="cl-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <span>{pct}%</span>
      <div><i className={pct === 100 ? 'is-complete' : ''} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

function ChecklistBlock({ list, canEdit, run }: { list: Checklist; canEdit: boolean; run: (p: Promise<{ data: Card }>) => Promise<void> }) {
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const done = list.items.filter((i) => i.is_done).length;

  const addItem = async () => {
    const value = text.trim();
    if (!value) return;
    setText('');  // clear first so rapid entry feels instant, even on a slow connection
    await run(api.post(`/api/checklists/${list.id}/items`, { text: value }));
  };

  return (
    <div className="cl-block">
      <div className="cl-head">
        <CheckSquare size={15} />
        <span className="cl-title">{list.title}</span>
        <span className="cl-count">{done}/{list.items.length}</span>
        {canEdit && (
          <button className="cl-icon" title="Delete checklist" aria-label={`Delete checklist ${list.title}`}
            onClick={() => { void askConfirm(`Delete checklist "${list.title}"?`).then((ok) => { if (ok) run(api.delete(`/api/checklists/${list.id}`)); }); }}>
            <Trash2 size={13} />
          </button>
        )}
      </div>

      {list.items.length > 0 && <Progress done={done} total={list.items.length} />}

      <ul className="cl-items">
        {list.items.map((item) => (
          <li key={item.id} className={item.is_done ? 'is-done' : ''}>
            <label>
              <input
                type="checkbox"
                checked={item.is_done}
                disabled={!canEdit}
                onChange={(e) => run(api.put(`/api/checklist-items/${item.id}`, { is_done: e.target.checked }))}
              />
              <span>{item.text}</span>
            </label>
            {canEdit && (
              <button className="cl-icon" aria-label={`Delete item ${item.text}`} onClick={() => run(api.delete(`/api/checklist-items/${item.id}`))}>
                <X size={13} />
              </button>
            )}
          </li>
        ))}
      </ul>

      {canEdit && (adding ? (
        <div className="cl-add">
          <input
            className="modal-input"
            autoFocus
            placeholder="Add an item…"
            value={text}
            maxLength={300}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') addItem(); if (e.key === 'Escape') { setAdding(false); setText(''); } }}
          />
          <button className="btn-primary btn-sm" onClick={addItem} disabled={!text.trim()}>Add</button>
          <button className="btn-ghost btn-sm" onClick={() => { setAdding(false); setText(''); }}>Cancel</button>
        </div>
      ) : (
        <button className="cl-add-btn" onClick={() => setAdding(true)}><Plus size={13} /> Add an item</button>
      ))}
    </div>
  );
}

export default function ChecklistSection({ card, canEdit, onUpdated }: Props) {
  const [title, setTitle] = useState('');
  const [creating, setCreating] = useState(false);
  const lists = card.checklists ?? [];

  const run = async (p: Promise<{ data: Card }>) => {
    const { data } = await p;
    onUpdated(data);
  };

  const create = async () => {
    const value = title.trim() || 'Checklist';
    setTitle('');
    setCreating(false);
    await run(api.post(`/api/cards/${card.id}/checklists`, { title: value }));
  };

  if (!canEdit && lists.length === 0) return null;

  return (
    <div className="modal-field cl-section">
      <label className="field-label">Checklists</label>
      {lists.map((l) => <ChecklistBlock key={l.id} list={l} canEdit={canEdit} run={run} />)}

      {canEdit && (creating ? (
        <div className="cl-add">
          <input
            className="modal-input"
            autoFocus
            placeholder="Checklist title (e.g. Launch tasks)"
            value={title}
            maxLength={100}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') create(); if (e.key === 'Escape') setCreating(false); }}
          />
          <button className="btn-primary btn-sm" onClick={create}>Create</button>
          <button className="btn-ghost btn-sm" onClick={() => setCreating(false)}>Cancel</button>
        </div>
      ) : (
        <button className="cl-new" onClick={() => setCreating(true)}><Plus size={14} /> Add checklist</button>
      ))}
    </div>
  );
}
