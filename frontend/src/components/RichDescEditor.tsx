import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Bold, List, ListOrdered, ImagePlus, Loader2 } from 'lucide-react';
import api, { API_URL } from '../api/client';

/**
 * A small writing area: plain text, **bold**, bullet / numbered lists and images placed anywhere.
 * Images can be pasted, dragged in, or picked with the button; they upload straight away.
 * It keeps no HTML: the content is turned into simple markdown (the same format the rest of the
 * app renders, with images as `![](/uploads/…)` lines), so nothing unsafe is ever stored.
 */
export interface RichDescEditorHandle { focus: () => void; clear: () => void; isUploading: () => boolean }

interface Props {
  onChange: (markdown: string) => void;
  onError?: (message: string) => void;
  placeholder?: string;
  invalid?: boolean;
  describedBy?: string;
  id?: string;
}

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/* ── DOM → markdown ── */
function inlineMd(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/ /g, ' ');
  if (!(node instanceof HTMLElement)) return '';
  if (node.tagName === 'BR') return '\n';
  if (node.tagName === 'IMG') return '';
  const inner = Array.from(node.childNodes).map(inlineMd).join('');
  if ((node.tagName === 'B' || node.tagName === 'STRONG') && inner.trim()) return `**${inner.trim()}**`;
  return inner;
}

function toMarkdown(root: HTMLElement): string {
  const lines: string[] = [];
  let buf = '';
  const flush = () => { if (buf.trim()) buf.split('\n').forEach((l) => lines.push(l.replace(/\s+$/, ''))); buf = ''; };
  const walk = (node: Node) => {
    if (node instanceof HTMLElement) {
      const t = node.tagName;
      if (t === 'IMG') {
        const src = node.getAttribute('data-src');
        if (src) { flush(); lines.push(`![${(node.getAttribute('alt') ?? '').replace(/[[\]]/g, '')}](${src})`); }
        return;
      }
      if (t === 'UL' || t === 'OL') {
        flush();
        Array.from(node.children).forEach((li, i) => {
          const text = Array.from(li.childNodes).map(inlineMd).join('').replace(/\n+/g, ' ').trim();
          if (text) lines.push(`${t === 'OL' ? `${i + 1}.` : '-'} ${text}`);
          li.querySelectorAll('img[data-src]').forEach((im) => lines.push(`![](${im.getAttribute('data-src')})`));
        });
        return;
      }
      if (t === 'DIV' || t === 'P') {
        flush();
        const hasBlock = node.querySelector('img, ul, ol, div, p');
        if (hasBlock) { Array.from(node.childNodes).forEach(walk); flush(); }
        else {
          const text = inlineMd(node);
          if (text.trim()) text.split('\n').forEach((l) => lines.push(l.replace(/\s+$/, '')));
          else lines.push('');
        }
        return;
      }
      if (t === 'BR') { buf += '\n'; return; }
      buf += inlineMd(node);
      return;
    }
    buf += inlineMd(node);
  };
  Array.from(root.childNodes).forEach(walk);
  flush();
  // tidy: no more than one blank line in a row, none at the ends
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const RichDescEditor = forwardRef<RichDescEditorHandle, Props>(function RichDescEditor(
  { onChange, onError, placeholder = 'Describe what happened…', invalid, describedBy, id }, ref,
) {
  const el = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [empty, setEmpty] = useState(true);

  /** Keep every line inside its own block, so lists and images behave the same on the first line too. */
  const ensureBlocks = () => {
    const root = el.current;
    if (!root) return;
    if (!root.firstChild) { root.innerHTML = '<div><br></div>'; return; }
    const stray = Array.from(root.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE || (n instanceof HTMLElement && ['B', 'STRONG', 'I', 'EM', 'SPAN', 'BR'].includes(n.tagName)));
    if (!stray.length) return;
    const sel = window.getSelection();
    const caretNode = sel?.anchorNode, caretOff = sel?.anchorOffset ?? 0;
    // wrap consecutive inline runs at the top level in a <div>
    let run: Node[] = [];
    const flush = (before: Node | null) => {
      if (!run.length) return;
      const div = document.createElement('div');
      root.insertBefore(div, before);
      run.forEach((n) => div.appendChild(n));
      run = [];
    };
    Array.from(root.childNodes).forEach((n) => {
      if (stray.includes(n)) run.push(n); else flush(n);
    });
    flush(null);
    if (caretNode && root.contains(caretNode) && sel) {
      const r = document.createRange();
      r.setStart(caretNode, Math.min(caretOff, caretNode.nodeType === Node.TEXT_NODE ? (caretNode.textContent ?? '').length : caretNode.childNodes.length));
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    }
  };

  useEffect(() => {
    document.execCommand('defaultParagraphSeparator', false, 'div');
    ensureBlocks();
  }, []);

  const emit = () => {
    const root = el.current;
    if (!root) return;
    const md = toMarkdown(root);
    setEmpty(!md && !root.querySelector('img'));
    onChange(md);
  };

  useImperativeHandle(ref, () => ({
    focus: () => el.current?.focus(),
    clear: () => { if (el.current) { el.current.innerHTML = '<div><br></div>'; emit(); } },
    isUploading: () => uploading > 0,
  }));

  /** Put a node where the caret (or a drop point) is, then move the caret after it. */
  const insertAt = (node: Node, range: Range | null) => {
    const root = el.current!;
    let r = range;
    if (!r || !root.contains(r.commonAncestorContainer)) {
      r = document.createRange();
      r.selectNodeContents(root);
      r.collapse(false);
    }
    r.deleteContents();
    const block = document.createElement('div');
    block.appendChild(node);
    // images sit on their own line; add an empty line after so typing can continue below
    const after = document.createElement('div');
    after.appendChild(document.createElement('br'));
    const frag = document.createDocumentFragment();
    frag.append(block, after);
    r.insertNode(frag);
    const sel = window.getSelection();
    const caret = document.createRange();
    caret.setStart(after, 0);
    caret.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(caret);
  };

  const uploadImages = async (files: File[], range: Range | null) => {
    const imgs = files.filter((f) => IMAGE_TYPES.includes(f.type));
    if (files.length && !imgs.length) { onError?.('Only images can be added here (PNG, JPG, GIF or WebP).'); return; }
    for (const file of imgs) {
      const img = document.createElement('img');
      img.src = URL.createObjectURL(file);
      img.alt = file.name.replace(/\.[^.]+$/, '');
      img.className = 'rde-img is-uploading';
      insertAt(img, range);
      range = null;
      setUploading((n) => n + 1);
      try {
        const fd = new FormData();
        fd.append('file', file);
        const { data } = await api.post<{ url: string }>('/api/feedback/images', fd);
        img.setAttribute('data-src', data.url);
        img.src = `${API_URL}${data.url}`;
        img.classList.remove('is-uploading');
      } catch (e) {
        const d = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
        img.parentElement?.remove();
        onError?.(typeof d === 'string' ? d : `Couldn’t upload ${file.name}.`);
      } finally {
        setUploading((n) => n - 1);
        emit();
      }
    }
  };

  /** "- ", "* " or "1. " typed at the start of a line turns that line into a list. */
  const autoList = () => {
    const sel = window.getSelection();
    const node = sel?.anchorNode;
    if (!sel || !node || node.nodeType !== Node.TEXT_NODE || !el.current?.contains(node)) return;
    if (node.parentElement?.closest('li')) return;
    const text = (node.textContent ?? '').replace(/\u00a0/g, ' ');
    const m = text.match(/^(-|\*|1\.) /);
    if (!m || sel.anchorOffset !== m[0].length) return;
    // only when the marker opens its line (first thing in its block)
    if (node.previousSibling && node.previousSibling.nodeName !== 'BR') return;
    const rest = (node.textContent ?? '').slice(m[0].length);
    const r = document.createRange();
    const block = node.parentElement;
    if (!rest && block && block !== el.current && block.childNodes.length === 1) {
      // an empty line: give it a <br> so the caret stays on this line, not the one above
      block.innerHTML = '<br>';
      r.setStart(block, 0);
    } else {
      node.textContent = rest;
      r.setStart(node, 0);
    }
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    document.execCommand(m[1] === '1.' ? 'insertOrderedList' : 'insertUnorderedList');
  };

  const cmd = (name: 'bold' | 'insertUnorderedList' | 'insertOrderedList') => {
    el.current?.focus();
    document.execCommand(name);
    emit();
  };

  return (
    <div className={`rde${invalid ? ' rde--invalid' : ''}${dragOver ? ' rde--drag' : ''}`}>
      <div className="rde-toolbar" role="toolbar" aria-label="Formatting">
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => cmd('bold')} title="Bold (Ctrl+B)" aria-label="Bold"><Bold size={15} /></button>
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => cmd('insertUnorderedList')} title="Bullet list (or type “- ”)" aria-label="Bullet list"><List size={15} /></button>
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => cmd('insertOrderedList')} title="Numbered list (or type “1. ”)" aria-label="Numbered list"><ListOrdered size={15} /></button>
        <span className="rde-sep" />
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => fileRef.current?.click()} title="Add an image" aria-label="Add an image"><ImagePlus size={15} /> <span>Image</span></button>
        <input ref={fileRef} type="file" accept={IMAGE_TYPES.join(',')} multiple hidden
          onChange={(e) => {
            const sel = window.getSelection();
            const r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
            uploadImages(Array.from(e.target.files ?? []), r);
            e.target.value = '';
          }} />
        {uploading > 0 && <span className="rde-status"><Loader2 size={13} className="spin" /> Uploading {uploading} image{uploading > 1 ? 's' : ''}…</span>}
      </div>

      <div
        ref={el}
        id={id}
        className={`rde-area${empty ? ' is-empty' : ''}`}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="Description"
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        data-placeholder={placeholder}
        onInput={() => { ensureBlocks(); autoList(); emit(); }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); cmd('bold'); return; }
          if (e.key === 'Enter' && !e.shiftKey) {
            // Enter on an empty bullet ends the list (like Docs / Word)
            const sel = window.getSelection();
            const n = sel?.anchorNode;
            const li = (n instanceof HTMLElement ? n : n?.parentElement)?.closest('li');
            if (li && el.current?.contains(li) && !(li.textContent ?? '').trim() && !li.querySelector('img')) {
              e.preventDefault();
              document.execCommand(li.parentElement?.tagName === 'OL' ? 'insertOrderedList' : 'insertUnorderedList');
              emit();
            }
          }
        }}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files ?? []);
          e.preventDefault();
          if (files.length) {
            const sel = window.getSelection();
            uploadImages(files, sel && sel.rangeCount ? sel.getRangeAt(0) : null);
            return;
          }
          // paste as plain text so no outside formatting or scripts come along
          document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
          emit();
        }}
        onDragOver={(e) => { if (Array.from(e.dataTransfer.types).includes('Files')) { e.preventDefault(); setDragOver(true); } }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          const files = Array.from(e.dataTransfer.files ?? []);
          setDragOver(false);
          if (!files.length) return;
          e.preventDefault();
          const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null; caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
          let r: Range | null = doc.caretRangeFromPoint?.(e.clientX, e.clientY) ?? null;
          if (!r && doc.caretPositionFromPoint) {
            const p = doc.caretPositionFromPoint(e.clientX, e.clientY);
            if (p) { r = document.createRange(); r.setStart(p.offsetNode, p.offset); r.collapse(true); }
          }
          uploadImages(files, r);
        }}
      />
      <p className="rde-hint">Paste or drag images anywhere in the text. Type <kbd>-</kbd> then space for a bullet list.</p>
    </div>
  );
});

export default RichDescEditor;
