import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Plus, Check, RotateCcw, Trash2 } from 'lucide-react';
import { inline } from '../utils/markdown';
import { addRevision, items, parseNote, revisionState, toggleLine, type DescItem } from '../utils/descChecklist';

interface Props {
  desc: string;
  item: DescItem;
  canEdit: boolean;
  author: string;
  onSave: (next: string) => void;
  onClose: () => void;
}

/** Popup for one description checklist item: history of revisions, pass it, or request a revision. */
export default function RevisionModal({ desc, item: initial, canEdit, author, onSave, onClose }: Props) {
  // Re-find the item in the latest description (lines shift as things are added).
  const it = items(desc).find((x) => x.line === initial.line) ?? initial;
  const [note, setNote] = useState('');
  const [subs, setSubs] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const rs = revisionState(it);

  useEffect(() => {
    noteRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const addSub = () => { if (draft.trim()) { setSubs((s) => [...s, draft.trim()]); setDraft(''); } };
  const when = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const canRequest = canEdit && (note.trim() || subs.length > 0 || draft.trim());

  const request = () => {
    const all = draft.trim() ? [...subs, draft.trim()] : subs;
    onSave(addRevision(desc, it, note, all, author, when));
    onClose();
  };
  const pass = () => { onSave(toggleLine(desc, it.line, true)); onClose(); };

  return createPortal(
    <div className="rev-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="rev-modal" role="dialog" aria-modal="true" aria-labelledby="rev-title">
        <header className="rev-head">
          <div>
            <span className={`rev-state rev-state--${rs === 'none' ? (it.checked ? 'ok' : 'todo') : rs === 'open' ? 'open' : 'ok'}`}>
              {rs === 'open' ? 'Needs revision' : it.checked ? 'Passed' : 'To check'}
            </span>
            <h3 id="rev-title" dangerouslySetInnerHTML={{ __html: inline(it.text) || 'Untitled item' }} />
          </div>
          <button className="btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </header>

        {(it.notes.length > 0 || it.subs.length > 0) && (
          <section className="rev-history">
            <h4>Revision history</h4>
            <ol>
              {it.notes.map((n) => {
                const p = parseNote(n.text);
                return (
                  <li key={n.line}>
                    <span className="rev-dot" />
                    <div>
                      <small>{p.author || 'Someone'}{p.when ? ` · ${p.when}` : ''}</small>
                      {p.body && <p dangerouslySetInnerHTML={{ __html: inline(p.body) }} />}
                    </div>
                  </li>
                );
              })}
            </ol>
            {it.subs.length > 0 && (
              <ul className="rev-subs">
                {it.subs.map((s) => (
                  <li key={s.line}>
                    <button type="button" role="checkbox" aria-checked={s.checked} className={`dc-box${s.checked ? ' is-on' : ''}`} disabled={!canEdit}
                      onClick={() => onSave(toggleLine(desc, s.line))}>{s.checked && <Check size={12} strokeWidth={3} />}</button>
                    <span className={s.checked ? 'is-done' : ''} dangerouslySetInnerHTML={{ __html: inline(s.text) }} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {canEdit && (
          <section className="rev-form">
            <h4>Request a revision</h4>
            <textarea ref={noteRef} className="modal-textarea" rows={3} placeholder="What needs to change? (optional if you add checks below)"
              value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="rev-new-subs">
              {subs.map((s, i) => (
                <div key={i} className="rev-new-sub">
                  <span className="dc-box" aria-hidden="true" />
                  <span>{s}</span>
                  <button onClick={() => setSubs((x) => x.filter((_, j) => j !== i))} aria-label={`Remove ${s}`}><Trash2 size={13} /></button>
                </div>
              ))}
              <div className="rev-add">
                <Plus size={14} />
                <input placeholder="Add a check for this revision, press Enter" value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addSub(); } }} />
              </div>
            </div>
          </section>
        )}

        <footer className="rev-foot">
          {canEdit ? (
            <>
              <button className="btn-ghost btn-sm" onClick={pass} disabled={it.checked && rs !== 'open'}>
                <Check size={14} /> {rs === 'open' ? 'Mark revision as passed' : 'Mark as passed'}
              </button>
              <button className="btn-primary btn-sm" onClick={request} disabled={!canRequest}>
                <RotateCcw size={14} /> Request revision
              </button>
            </>
          ) : <span className="field-hint">You can view this item but not change it.</span>}
        </footer>
      </div>
    </div>
  , document.body);
}
