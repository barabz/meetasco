import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Check, RotateCcw, Download, FileText, FileType2, Pencil, Trash2, MessageSquareWarning, ChevronDown } from 'lucide-react';
import { inline } from '../utils/markdown';
import { addRevision, deleteRevision, items, revisionState, toggleLine, updateRevision, type DescItem, type Revision } from '../utils/descChecklist';
import { exportDocx, exportPdf, safeFileName, type DocSpec } from '../utils/exportDoc';
import DescriptionView from './DescriptionView';
import DescEditor from './DescEditor';
import { askConfirm } from '../utils/dialog';

interface Props {
  desc: string;
  item: DescItem;
  canEdit: boolean;
  author: string;
  cardTitle?: string;
  onSave: (next: string) => void;
  onClose: () => void;
}

const TEMPLATE = '**What needs to change:**\n\n\n**Steps to reproduce:**\n1. \n\n**Checks for the fix:**\n- [ ] ';

/** One checklist item: its revision history (each a rich description), new revision composer, export. */
export default function RevisionModal({ desc, item: initial, canEdit, author, cardTitle, onSave, onClose }: Props) {
  const it = items(desc).find((x) => x.line === initial.line) ?? initial;
  const rs = revisionState(it);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<number | null>(null);   // revision index being edited
  const [editDraft, setEditDraft] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (exportOpen) setExportOpen(false); else onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, exportOpen]);
  useEffect(() => {
    if (!exportOpen) return;
    const close = (e: MouseEvent) => { if (!exportRef.current?.contains(e.target as Node)) setExportOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [exportOpen]);

  const statusLabel = rs === 'open' ? 'Needs revision' : rs === 'resolved' ? 'Revised & passed' : it.checked ? 'Passed' : 'To check';
  const statusCls = rs === 'open' ? 'open' : it.checked ? 'ok' : 'todo';
  const when = () => new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

  const request = () => {
    if (!draft.trim()) return;
    onSave(addRevision(desc, it, draft, author, when()));
    setDraft('');
  };
  const togglePass = () => onSave(toggleLine(desc, it.line, !it.checked));
  const saveEdit = (rev: Revision) => { onSave(updateRevision(desc, rev, editDraft)); setEditing(null); };
  const remove = (rev: Revision) => { void askConfirm(`Delete revision #${rev.index}? This can't be undone.`).then((ok) => { if (ok) onSave(deleteRevision(desc, rev)); }); };

  const spec = (): DocSpec => ({
    title: it.text || 'Checklist item',
    subtitle: cardTitle ? `Card: ${cardTitle}` : undefined,
    status: statusLabel,
    sections: it.revisions.length
      ? it.revisions.map((r) => ({ heading: `Revision #${r.index}`, meta: [r.author, r.when].filter(Boolean).join(' · '), markdown: r.body }))
      : [{ heading: 'Revisions', markdown: '_No revisions requested yet._' }],
  });
  const doExport = (kind: 'docx' | 'pdf') => {
    setExportOpen(false);
    const s = spec();
    if (kind === 'docx') exportDocx(s, safeFileName(`${cardTitle ? cardTitle + ' - ' : ''}${s.title} - revisions`));
    else exportPdf(s);
  };

  return createPortal(
    <div className="rev-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="rvm" role="dialog" aria-modal="true" aria-labelledby="rvm-title">
        <header className="rvm-head">
          <div className="rvm-head-main">
            <div className="rvm-crumbs">
              {cardTitle && <span className="rvm-card">{cardTitle}</span>}
              <span className={`rev-state rev-state--${statusCls}`}>{statusLabel}</span>
              {it.revisions.length > 0 && <span className="rvm-count">{it.revisions.length} revision{it.revisions.length === 1 ? '' : 's'}</span>}
            </div>
            <div className="rvm-title-row">
              <button type="button" role="checkbox" aria-checked={it.checked} aria-label="Passed"
                className={`dc-box dc-box--lg${it.checked ? ' is-on' : ''}`} disabled={!canEdit} onClick={togglePass}>
                {it.checked && <Check size={14} strokeWidth={3} />}
              </button>
              <h2 id="rvm-title" dangerouslySetInnerHTML={{ __html: inline(it.text) || 'Untitled item' }} />
            </div>
          </div>
          <div className="rvm-head-actions">
            <div className="rvm-export" ref={exportRef}>
              <button className="btn-ghost btn-sm" onClick={() => setExportOpen((v) => !v)} aria-haspopup="menu" aria-expanded={exportOpen}>
                <Download size={14} /> Export <ChevronDown size={13} />
              </button>
              {exportOpen && (
                <div className="col-menu rvm-export-menu" role="menu">
                  <button role="menuitem" onClick={() => doExport('docx')}><FileText size={14} /> Word document (.docx)</button>
                  <button role="menuitem" onClick={() => doExport('pdf')}><FileType2 size={14} /> PDF</button>
                </div>
              )}
            </div>
            <button className="btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={16} /></button>
          </div>
        </header>

        <div className="rvm-body">
          <section className="rvm-section">
            <h3>Revision history</h3>
            {it.revisions.length === 0 ? (
              <div className="rvm-empty"><MessageSquareWarning size={20} /><p>No revisions yet. If this item doesn't pass, describe what needs to change below.</p></div>
            ) : (
              <ol className="rvm-list">
                {it.revisions.map((r) => (
                  <li key={`${r.headerLine}-${r.index}`} className="rvm-rev">
                    <div className="rvm-rev-head">
                      <span className="rvm-avatar">{(r.author || '?')[0].toUpperCase()}</span>
                      <div className="rvm-rev-who"><strong>{r.author || 'Someone'}</strong><small>{r.when}</small></div>
                      <span className="rvm-rev-no">#{r.index}</span>
                      {canEdit && editing !== r.index && (
                        <div className="rvm-rev-actions">
                          <button className="btn-ghost btn-xs" onClick={() => { setEditing(r.index); setEditDraft(r.body); }}><Pencil size={12} /> Edit</button>
                          <button className="btn-ghost btn-xs admin-danger" onClick={() => remove(r)} aria-label={`Delete revision ${r.index}`}><Trash2 size={12} /></button>
                        </div>
                      )}
                    </div>
                    {editing === r.index ? (
                      <div className="rvm-edit">
                        <DescEditor value={editDraft} onChange={setEditDraft} autoFocus />
                        <div className="rvm-edit-actions">
                          <button className="btn-ghost btn-sm" onClick={() => setEditing(null)}>Cancel</button>
                          <button className="btn-primary btn-sm" onClick={() => saveEdit(r)}><Check size={13} /> Save</button>
                        </div>
                      </div>
                    ) : r.body.trim() ? (
                      <DescriptionView
                        desc={r.body}
                        canEdit={canEdit}
                        nested
                        onChange={(next) => onSave(updateRevision(desc, r, next))}
                        onEdit={() => { if (canEdit) { setEditing(r.index); setEditDraft(r.body); } }}
                      />
                    ) : <p className="rvm-nobody">No details were written for this revision.</p>}
                  </li>
                ))}
              </ol>
            )}
          </section>

          {canEdit && (
            <section className="rvm-section rvm-compose">
              <div className="rvm-compose-head">
                <h3>Request a revision</h3>
                {!draft && <button className="btn-ghost btn-xs" onClick={() => setDraft(TEMPLATE)}>Use template</button>}
              </div>
              <DescEditor value={draft} onChange={setDraft} />
            </section>
          )}
        </div>

        <footer className="rvm-foot">
          {canEdit ? (
            <>
              <button className="btn-ghost btn-sm" onClick={togglePass}>
                {it.checked ? <><RotateCcw size={14} /> Reopen item</> : <><Check size={14} /> {rs === 'open' ? 'Mark revision as passed' : 'Mark as passed'}</>}
              </button>
              <button className="btn-primary btn-sm" onClick={request} disabled={!draft.trim()}>
                <RotateCcw size={14} /> Request revision
              </button>
            </>
          ) : <span className="field-hint">You can view and export this item, but not change it.</span>}
        </footer>
      </div>
    </div>,
    document.body,
  );
}
