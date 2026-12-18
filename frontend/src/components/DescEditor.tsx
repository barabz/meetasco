import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Bold, Italic, List, ListOrdered, ListChecks, Link2, ChevronDown, Type, Heading1, Heading2, Heading3, Pilcrow } from 'lucide-react';

interface Props {
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  autoFocus?: boolean;
  /** where to put the text cursor when the editor opens (a character position in `value`) */
  initialCursor?: number | null;
}

const LIST_PREFIX = /^(\s*)(- \[[ xX]\] |\[[ xX]?\] |[-*] |\d+\. |#{1,3} )/;
/** A menu row: icon, name and its keyboard shortcut (like Trello's toolbar menus). */
function Item({ icon, label, keys, run }: { icon: React.ReactNode; label: string; keys: string; run: () => void }) {
  return (
    <button type="button" role="menuitem" onClick={run}>
      {icon}<span>{label}</span><kbd>{keys}</kbd>
    </button>
  );
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl';
const ALT = isMac ? '⌥' : 'Alt';

type LineKind = 'bullet' | 'number' | 'check' | 'h1' | 'h2' | 'h3' | 'text';
const PREFIX: Record<Exclude<LineKind, 'number'>, string> = { bullet: '- ', check: '- [ ] ', h1: '# ', h2: '## ', h3: '### ', text: '' };

/**
 * Description editor. Markdown underneath, with Word-style shortcuts:
 *   Ctrl+B bold · Ctrl+I italic · Ctrl+K link
 *   Ctrl+Shift+8 bulleted list · Ctrl+Shift+7 numbered list · Ctrl+Shift+9 checklist
 *   Ctrl+Alt+1/2/3 headings · Ctrl+Alt+0 normal text
 *   "[] " or "- " at the start of a line also start a checklist / bullet; Enter continues a list.
 */
export default function DescEditor({ value, onChange, onBlur, autoFocus, initialCursor }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [menu, setMenu] = useState<'text' | 'list' | null>(null);

  // grow with the text so long descriptions never need a tiny scroll box
  const fit = () => {
    const t = ref.current; if (!t) return;
    t.style.height = 'auto';
    t.style.height = `${Math.max(260, t.scrollHeight + 4)}px`;
  };
  useLayoutEffect(fit, [value]);

  // open with the cursor where the person clicked in the read view
  useEffect(() => {
    const t = ref.current; if (!t) return;
    if (initialCursor != null) {
      const pos = Math.max(0, Math.min(initialCursor, t.value.length));
      t.focus({ preventScroll: true });
      t.selectionStart = t.selectionEnd = pos;
      // bring that line into view inside the card window
      const lineH = parseFloat(getComputedStyle(t).lineHeight) || 22;
      const line = t.value.slice(0, pos).split('\n').length - 1;
      const scroller = t.closest('.modal-left, .card-modal-left, .modal-body') as HTMLElement | null;
      const top = t.getBoundingClientRect().top + line * lineH;
      if (scroller) {
        const box = scroller.getBoundingClientRect();
        if (top < box.top + 40 || top > box.bottom - 60) scroller.scrollTop += top - box.top - box.height / 3;
      }
    } else if (autoFocus) {
      t.focus();
    }
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menu]);

  const setWithSelection = (next: string, start: number, end = start) => {
    const t = ref.current;
    if (t) { t.value = next; t.selectionStart = start; t.selectionEnd = end; }
    onChange(next);
    requestAnimationFrame(() => { const t = ref.current; if (t) { t.selectionStart = start; t.selectionEnd = end; } });
  };
  const lineStart = (pos: number, text: string) => text.lastIndexOf('\n', pos - 1) + 1;

  /** Turn every selected line into a bullet / numbered item / checklist item / heading, or back to text. */
  const setLines = (kind: LineKind) => {
    const t = ref.current; if (!t) return;
    const text = t.value;
    const a = lineStart(t.selectionStart, text);
    const endIdx = text.indexOf('\n', Math.max(t.selectionEnd - (t.selectionEnd > t.selectionStart ? 1 : 0), t.selectionStart));
    const b = endIdx === -1 ? text.length : endIdx;
    const lines = text.slice(a, b).split('\n');
    const bare = lines.map((l) => l.replace(LIST_PREFIX, '$1'));
    // pressing the same button again on lines that already have it turns them back into text
    const already = lines.every((l, i) => {
      const m = l.match(LIST_PREFIX)?.[2] ?? '';
      if (kind === 'number') return /^\d+\. $/.test(m);
      if (kind === 'check') return /\[[ xX]?\]/.test(m);
      return m === PREFIX[kind as Exclude<LineKind, 'number'>] && i >= 0;
    });
    const out = bare.map((l, i) => {
      if (already || kind === 'text') return l;
      const indent = l.match(/^\s*/)![0];
      const p = kind === 'number' ? `${i + 1}. ` : PREFIX[kind];
      return indent + p + l.slice(indent.length);
    });
    const joined = out.join('\n');
    setWithSelection(text.slice(0, a) + joined + text.slice(b), a + joined.length);
    t.focus();
  };

  const wrap = (mark: string, placeholder: string) => {
    const t = ref.current; if (!t) return;
    const text = t.value, a = t.selectionStart, b = t.selectionEnd;
    const sel = text.slice(a, b);
    // already wrapped: unwrap
    if (sel && text.slice(a - mark.length, a) === mark && text.slice(b, b + mark.length) === mark) {
      setWithSelection(text.slice(0, a - mark.length) + sel + text.slice(b + mark.length), a - mark.length, b - mark.length);
    } else {
      const inner = sel || placeholder;
      setWithSelection(text.slice(0, a) + mark + inner + mark + text.slice(b), a + mark.length, a + mark.length + inner.length);
    }
    t.focus();
  };

  const link = () => {
    const t = ref.current; if (!t) return;
    const text = t.value, a = t.selectionStart, b = t.selectionEnd;
    const label = text.slice(a, b) || 'link text';
    const ins = `[${label}](https://)`;
    const urlStart = a + label.length + 3;
    setWithSelection(text.slice(0, a) + ins + text.slice(b), urlStart, urlStart + 8);
    t.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (mod) {
      const k = e.key.toLowerCase();
      // e.code keeps Shift+number shortcuts working on every keyboard layout
      if (!e.shiftKey && !e.altKey && k === 'b') { e.preventDefault(); wrap('**', 'bold text'); return; }
      if (!e.shiftKey && !e.altKey && k === 'i') { e.preventDefault(); wrap('_', 'italic text'); return; }
      if (!e.shiftKey && !e.altKey && k === 'k') { e.preventDefault(); link(); return; }
      if (e.shiftKey && !e.altKey && e.code === 'Digit8') { e.preventDefault(); setLines('bullet'); return; }
      if (e.shiftKey && !e.altKey && e.code === 'Digit7') { e.preventDefault(); setLines('number'); return; }
      if (e.shiftKey && !e.altKey && e.code === 'Digit9') { e.preventDefault(); setLines('check'); return; }
      if (e.altKey && !e.shiftKey && ['Digit0', 'Digit1', 'Digit2', 'Digit3'].includes(e.code)) {
        e.preventDefault();
        setLines((['text', 'h1', 'h2', 'h3'] as LineKind[])[Number(e.code.slice(5))]);
        return;
      }
    }

    const t = e.currentTarget;
    const text = t.value;
    const pos = t.selectionStart;
    if (t.selectionStart !== t.selectionEnd) return;
    const ls = lineStart(pos, text);
    const before = text.slice(ls, pos);

    if (e.key === ' ' && /^\s*\[ ?\]$/.test(before)) {
      e.preventDefault();
      const indent = before.match(/^\s*/)![0];
      const ins = `${indent}- [ ] `;
      setWithSelection(text.slice(0, ls) + ins + text.slice(pos), ls + ins.length);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      const lineEnd = text.indexOf('\n', pos) === -1 ? text.length : text.indexOf('\n', pos);
      const line = text.slice(ls, lineEnd);
      const m = line.match(LIST_PREFIX);
      if (!m || /^#/.test(m[2])) return;
      e.preventDefault();
      if (line.trim() === m[0].trim()) {               // empty item → end the list
        setWithSelection(text.slice(0, ls) + text.slice(lineEnd), ls);
        return;
      }
      let prefix = m[0];
      if (/\[[ xX]?\]/.test(prefix)) prefix = `${m[1]}- [ ] `;
      const num = prefix.match(/^(\s*)(\d+)\. $/);
      if (num) prefix = `${num[1]}${Number(num[2]) + 1}. `;
      setWithSelection(text.slice(0, pos) + '\n' + prefix + text.slice(pos), pos + 1 + prefix.length);
    }
  };

  return (
    <div className="desc-editor">
      {/* mousedown is prevented so the textarea keeps its selection (and doesn't blur) while using the toolbar */}
      <div className="desc-tools" onMouseDown={(e) => e.preventDefault()}>
        <div className="dt-group">
          <button type="button" className={menu === 'text' ? 'on' : ''} onClick={() => setMenu(menu === 'text' ? null : 'text')} aria-haspopup="menu" aria-expanded={menu === 'text'} title="Text style">
            <Type size={15} /><ChevronDown size={12} />
          </button>
          {menu === 'text' && (
            <div className="dt-menu" role="menu" onMouseDown={(e) => e.stopPropagation()}>
              <Item icon={<Pilcrow size={15} />} label="Normal text" keys={`${MOD}+${ALT}+0`} run={() => { setMenu(null); setLines('text'); }} />
              <Item icon={<Heading1 size={15} />} label="Heading 1" keys={`${MOD}+${ALT}+1`} run={() => { setMenu(null); setLines('h1'); }} />
              <Item icon={<Heading2 size={15} />} label="Heading 2" keys={`${MOD}+${ALT}+2`} run={() => { setMenu(null); setLines('h2'); }} />
              <Item icon={<Heading3 size={15} />} label="Heading 3" keys={`${MOD}+${ALT}+3`} run={() => { setMenu(null); setLines('h3'); }} />
            </div>
          )}
        </div>
        <span className="dt-sep" />
        <button type="button" onClick={() => wrap('**', 'bold text')} title={`Bold (${MOD}+B)`} aria-label="Bold"><Bold size={15} /></button>
        <button type="button" onClick={() => wrap('_', 'italic text')} title={`Italic (${MOD}+I)`} aria-label="Italic"><Italic size={15} /></button>
        <span className="dt-sep" />
        <div className="dt-group">
          <button type="button" className={menu === 'list' ? 'on' : ''} onClick={() => setMenu(menu === 'list' ? null : 'list')} aria-haspopup="menu" aria-expanded={menu === 'list'} title="Lists">
            <List size={15} /><ChevronDown size={12} />
          </button>
          {menu === 'list' && (
            <div className="dt-menu" role="menu" onMouseDown={(e) => e.stopPropagation()}>
              <Item icon={<List size={15} />} label="Bulleted list" keys={`${MOD}+Shift+8`} run={() => { setMenu(null); setLines('bullet'); }} />
              <Item icon={<ListOrdered size={15} />} label="Numbered list" keys={`${MOD}+Shift+7`} run={() => { setMenu(null); setLines('number'); }} />
              <Item icon={<ListChecks size={15} />} label="Checklist" keys={`${MOD}+Shift+9`} run={() => { setMenu(null); setLines('check'); }} />
            </div>
          )}
        </div>
        <button type="button" onClick={() => setLines('check')} title={`Checklist (${MOD}+Shift+9, or type [] then space)`} aria-label="Checklist"><ListChecks size={15} /></button>
        <button type="button" onClick={link} title={`Link (${MOD}+K)`} aria-label="Link"><Link2 size={15} /></button>
        <span className="desc-tools-hint"><kbd>[]</kbd> + space = checklist · <kbd>-</kbd> + space = bullet</span>
      </div>
      <textarea
        ref={ref}
        className="modal-textarea"
        placeholder={'Add a description…\n\nTip: Ctrl+B bold, Ctrl+Shift+8 bullets, Ctrl+Shift+9 checklist.\n[] a checklist item QA can tick'}
        value={value}
        onChange={(e) => {
          const raw = e.target.value;
          // "[] " / "[ ] " typed (or pasted) at a line start becomes a proper checklist item
          const next = raw.replace(/^(\s*)\[ ?\] /gm, '$1- [ ] ');
          if (next === raw) { onChange(raw); return; }
          setWithSelection(next, e.target.selectionStart + (next.length - raw.length));
        }}
        onKeyDown={onKeyDown}
        onBlur={(e) => {
          // clicks inside the toolbar or its menus don't count as leaving the editor
          if (e.relatedTarget && (e.currentTarget.parentElement?.contains(e.relatedTarget as Node))) return;
          onBlur?.();
        }}
      />
    </div>
  );
}
