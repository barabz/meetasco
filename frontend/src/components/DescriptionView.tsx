import { useMemo, useState } from 'react';
import { ImageViewer } from './AttachmentPreview';
import { downloadImage, fileNameOf } from '../utils/image';
import { Check, RotateCcw, CheckCircle2, ChevronRight } from 'lucide-react';
import { renderMarkdown, inline } from '../utils/markdown';
import { parseDescription, descProgress, revisionState, toggleLine, type DescItem } from '../utils/descChecklist';

interface Props {
  desc: string;
  canEdit: boolean;
  onChange: (next: string) => void;     // saves immediately
  onEdit: (cursor?: number, clickY?: number) => void;    // switch to the editor (cursor and screen position of the click)
  onOpenItem?: (item: DescItem) => void; // open the revision popup
  /** plain mode for a revision's own body: checkboxes only, no revision UI */
  nested?: boolean;
}

/**
 * Where in the markdown source did the person click? Finds the text before the click in the rendered
 * block, then walks the source matching those characters in order (skipping markdown marks like ** or - ).
 */
function clickedSourceOffset(el: HTMLElement, x: number, y: number, src: string): number | null {
  const d = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let node: Node | null = null, off = 0;
  if (d.caretPositionFromPoint) { const p = d.caretPositionFromPoint(x, y); if (p) { node = p.offsetNode; off = p.offset; } }
  else if (d.caretRangeFromPoint) { const r = d.caretRangeFromPoint(x, y); if (r) { node = r.startContainer; off = r.startOffset; } }
  if (!node || !el.contains(node)) return null;
  const range = document.createRange();
  range.selectNodeContents(el);
  try { range.setEnd(node, off); } catch { return null; }
  const before = range.toString().replace(/\s+/g, '');
  let j = 0;
  for (const ch of before) {
    const k = src.indexOf(ch, j);
    if (k === -1) break;
    j = k + 1;
  }
  return j;
}

/** Read view of a description: markdown plus clickable checklist items with revision badges. */
export default function DescriptionView({ desc, canEdit, onChange, onEdit, onOpenItem, nested }: Props) {
  const blocks = useMemo(() => parseDescription(desc), [desc]);
  const [viewing, setViewing] = useState<{ url: string; path: string } | null>(null);   // image opened large
  const prog = useMemo(() => descProgress(desc), [desc]);
  const pct = prog.total ? Math.round((prog.done / prog.total) * 100) : 0;

  const Box = ({ checked, line, label }: { checked: boolean; line: number; label: string }) => (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      className={`dc-box${checked ? ' is-on' : ''}`}
      disabled={!canEdit}
      onClick={(e) => { e.stopPropagation(); onChange(toggleLine(desc, line)); }}
    >
      {checked && <Check size={12} strokeWidth={3} />}
    </button>
  );

  // remove an image's line from the description (the file stays in the card's attachments)
  const removeImage = (path: string) => {
    const lines = desc.replace(/\r/g, '').split('\n');
    const i = lines.findIndex((l) => l.includes(`(${path})`));
    if (i < 0) return;
    lines.splice(i, 1);
    onChange(lines.join('\n').replace(/\n{3,}/g, '\n\n').trim());
  };

  return (
    <div className={`md-view dc-view${nested ? ' dc-view--nested' : ''}`}>
      {viewing && (
        <ImageViewer url={viewing.url} name="Image in description" onClose={() => setViewing(null)}
          onDownload={() => void downloadImage(viewing.url, fileNameOf(viewing.path || viewing.url))}
          deleteLabel="Remove from description"
          onDelete={canEdit && viewing.path ? () => { removeImage(viewing.path); setViewing(null); } : undefined} />
      )}
      {!nested && prog.total > 0 && (
        <div className="dc-progress" aria-label={`Checklist ${prog.done} of ${prog.total} done`}>
          <span>{prog.done}/{prog.total} checked</span>
          {prog.openRevisions > 0 && <span className="dc-rev-count"><RotateCcw size={11} /> {prog.openRevisions} in revision</span>}
          <div className="dc-bar"><i style={{ width: `${pct}%` }} /></div>
        </div>
      )}
      {blocks.map((b, i) => {
        if (b.kind === 'md') {
          return b.text.trim()
            ? <div key={i} className="dc-md" onClick={(e) => {
                const img = (e.target as HTMLElement).closest('img');
                if (img) {                                   // a picture: open it large (Copy / Download / Remove)
                  e.stopPropagation();
                  const path = img.getAttribute('src')?.match(/\/uploads\/[^?#)]+/)?.[0] ?? '';
                  setViewing({ url: img.src, path });
                  return;
                }
                if (!canEdit || (e.target as HTMLElement).closest('a')) return;
                const offset = clickedSourceOffset(e.currentTarget, e.clientX, e.clientY, b.text);
                const blockStart = desc.replace(/\r/g, '').split('\n').slice(0, b.start).reduce((n, l) => n + l.length + 1, 0);
                onEdit(offset == null ? undefined : blockStart + offset, e.clientY);
              }} dangerouslySetInnerHTML={{ __html: renderMarkdown(b.text) }} />
            : null;
        }
        const it = b.item;
        if (nested) {
          return (
            <div key={i} className={`dc-item${it.checked ? ' is-done' : ''}`}>
              <div className="dc-row">
                <Box checked={it.checked} line={it.line} label={it.text} />
                <span className="dc-plain" dangerouslySetInnerHTML={{ __html: inline(it.text) }} />
              </div>
            </div>
          );
        }
        const rs = revisionState(it);
        return (
          <div key={i} className={`dc-item${it.checked ? ' is-done' : ''}${rs === 'open' ? ' is-rev' : ''}`}>
            <div className="dc-row">
              <Box checked={it.checked} line={it.line} label={it.text} />
              <button type="button" className="dc-text" onClick={() => onOpenItem?.(it)} title="Open to pass or request a revision">
                <span dangerouslySetInnerHTML={{ __html: inline(it.text) || '<em>Untitled item</em>' }} />
                {rs === 'open' && <span className="dc-badge dc-badge--open"><RotateCcw size={10} /> Revision{it.notes.length > 1 ? ` ×${it.notes.length}` : ''}</span>}
                {rs === 'resolved' && <span className="dc-badge dc-badge--ok"><CheckCircle2 size={10} /> Revised</span>}
                <ChevronRight size={14} className="dc-chev" />
              </button>
            </div>
            {it.subs.length > 0 && (
              <div className="dc-subs">
                {it.subs.map((s) => (
                  <div key={s.line} className={`dc-sub${s.checked ? ' is-done' : ''}`}>
                    <Box checked={s.checked} line={s.line} label={s.text} />
                    <span dangerouslySetInnerHTML={{ __html: inline(s.text) }} />
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
