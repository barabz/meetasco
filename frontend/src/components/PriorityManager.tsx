import { useState } from 'react';
import { Plus, Trash2, Check } from 'lucide-react';
import type { Priority } from '../types';
import api from '../api/client';
import { askConfirm } from '../utils/dialog';

interface Props {
  boardId: number;
  priorities: Priority[];
  canManage: boolean;
  onChange: (priorities: Priority[]) => void;
  /** When provided, rows are selectable (used inside the card modal). */
  selectedId?: number | null;
  onSelect?: (id: number | null) => void;
}

const SWATCHES = ['#22c55e', '#84cc16', '#eab308', '#f97316', '#ef4444', '#ec4899', '#8b5cf6', '#3b82f6', '#14b8a6', '#64748b'];

export default function PriorityManager({ boardId, priorities, canManage, onChange, selectedId, onSelect }: Props) {
  const [name, setName] = useState('');
  const [color, setColor] = useState(SWATCHES[7]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const errMsg = (e: unknown, fallback: string) =>
    (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail ?? fallback;

  const add = async () => {
    if (!name.trim() || busy) return;
    setBusy(true); setError('');
    try {
      const { data } = await api.post<Priority>(`/api/boards/${boardId}/priorities`, { name: name.trim(), color });
      onChange([...priorities.filter((p) => p.id !== data.id), data]);
      setName('');
    } catch (e) {
      setError(errMsg(e, 'Could not add priority.'));
    } finally { setBusy(false); }
  };

  const rename = async (p: Priority, next: string) => {
    const value = next.trim();
    if (!value || value === p.name) return;
    try {
      const { data } = await api.put<Priority>(`/api/priorities/${p.id}`, { name: value });
      onChange(priorities.map((x) => (x.id === p.id ? data : x)));
      setError('');
    } catch (e) {
      setError(errMsg(e, 'Could not rename priority.'));
    }
  };

  const recolor = async (p: Priority, c: string) => {
    onChange(priorities.map((x) => (x.id === p.id ? { ...x, color: c } : x)));
    try { await api.put(`/api/priorities/${p.id}`, { color: c }); } catch { /* ws/reload will correct */ }
  };

  const remove = async (p: Priority) => {
    if (!(await askConfirm(`Delete the "${p.name}" priority? Cards using it will have no priority.`))) return;
    try {
      await api.delete(`/api/priorities/${p.id}`);
      onChange(priorities.filter((x) => x.id !== p.id));
      if (selectedId === p.id) onSelect?.(null);
    } catch (e) {
      setError(errMsg(e, 'Could not delete priority.'));
    }
  };

  return (
    <div className="prio-manager">
      <div className="prio-list">
      {onSelect && (
        <button
          className={`prio-row prio-row--none${selectedId == null ? ' is-selected' : ''}`}
          onClick={() => onSelect(null)}
        >
          <span className="prio-none-label">No priority</span>
          {selectedId == null && <Check size={14} />}
        </button>
      )}

      {priorities.map((p) => (
        <div key={p.id} className={`prio-row${selectedId === p.id ? ' is-selected' : ''}`}>
          {canManage ? (
            <label className="prio-swatch" style={{ background: p.color }} title="Change color">
              <input type="color" value={p.color} onChange={(e) => recolor(p, e.target.value)} />
            </label>
          ) : (
            <span className="prio-swatch" style={{ background: p.color }} />
          )}

          {canManage ? (
            <input
              className="prio-name-input"
              defaultValue={p.name}
              key={p.name}
              maxLength={40}
              aria-label={`Priority name: ${p.name}`}
              onBlur={(e) => rename(p, e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            />
          ) : (
            <span className="prio-name">{p.name}</span>
          )}

          {onSelect && (
            <button className="prio-pick" onClick={() => onSelect(p.id)} aria-pressed={selectedId === p.id}>
              {selectedId === p.id ? <Check size={14} /> : 'Use'}
            </button>
          )}
          {canManage && (
            <button className="prio-del" onClick={() => remove(p)} title="Delete priority" aria-label={`Delete ${p.name}`}>
              <Trash2 size={13} />
            </button>
          )}
        </div>
      ))}

      {priorities.length === 0 && <p className="panel-empty">No priorities yet.</p>}
      </div>

      {canManage ? (
        <div className="prio-add">
          <div className="prio-add-swatches">
            {SWATCHES.map((c) => (
              <button
                key={c}
                className={`prio-dot${color === c ? ' is-selected' : ''}`}
                style={{ background: c }}
                onClick={() => setColor(c)}
                aria-label={`Color ${c}`}
              />
            ))}
          </div>
          <div className="prio-add-row">
            <input
              className="modal-input"
              placeholder="New priority name (e.g. Blocker)"
              value={name}
              maxLength={40}
              onChange={(e) => { setName(e.target.value); setError(''); }}
              onKeyDown={(e) => { if (e.key === 'Enter') add(); }}
            />
            <button className="btn-primary btn-sm" onClick={add} disabled={!name.trim() || busy}>
              <Plus size={14} /> Add
            </button>
          </div>
        </div>
      ) : (
        <p className="prio-hint">Only members allowed to manage labels can add or delete priorities.</p>
      )}
      {error && <p className="prio-error" role="alert">{error}</p>}
    </div>
  );
}
