import { useRef } from 'react';
import { List, ListChecks, Bold, Heading } from 'lucide-react';

interface Props {
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  autoFocus?: boolean;
}

const LIST_PREFIX = /^(\s*)(- \[[ xX]\] |\[[ xX]?\] |[-*] |\d+\. )/;

/**
 * Plain textarea with shortcuts:
 *   "[] " or "[ ] " at the start of a line → "- [ ] " (checklist item)
 *   "- "  → bullet,  Enter continues the list, Enter on an empty item ends it.
 */
export default function DescEditor({ value, onChange, onBlur, autoFocus }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);

  const setWithCursor = (next: string, cursor: number) => {
    const t = ref.current;
    if (t) { t.value = next; t.selectionStart = t.selectionEnd = cursor; }
    onChange(next);
    requestAnimationFrame(() => { const t = ref.current; if (t) { t.selectionStart = t.selectionEnd = cursor; } });
  };

  const lineStart = (pos: number, text: string = ref.current?.value ?? value) => text.lastIndexOf('\n', pos - 1) + 1;

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const t = e.currentTarget;
    const value = t.value;   // live text, not the last rendered prop
    const pos = t.selectionStart;
    if (t.selectionStart !== t.selectionEnd) return;
    const ls = lineStart(pos, value);
    const before = value.slice(ls, pos);

    if (e.key === ' ' && /^\s*\[ ?\]$/.test(before)) {
      e.preventDefault();
      const indent = before.match(/^\s*/)![0];
      const ins = `${indent}- [ ] `;
      setWithCursor(value.slice(0, ls) + ins + value.slice(pos), ls + ins.length);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      const lineEnd = value.indexOf('\n', pos) === -1 ? value.length : value.indexOf('\n', pos);
      const line = value.slice(ls, lineEnd);
      const m = line.match(LIST_PREFIX);
      if (!m) return;
      e.preventDefault();
      if (line.trim() === m[0].trim()) {               // empty item → end the list
        setWithCursor(value.slice(0, ls) + value.slice(lineEnd), ls);
        return;
      }
      let prefix = m[0];
      if (/\[[ xX]?\]/.test(prefix)) prefix = `${m[1]}- [ ] `;
      const num = prefix.match(/^(\s*)(\d+)\. $/);
      if (num) prefix = `${num[1]}${Number(num[2]) + 1}. `;
      setWithCursor(value.slice(0, pos) + '\n' + prefix + value.slice(pos), pos + 1 + prefix.length);
    }
  };

  const prefixLine = (p: string) => {
    const t = ref.current; if (!t) return;
    const pos = t.selectionStart, ls = lineStart(pos);
    const cur = value.slice(ls).match(LIST_PREFIX);
    const rest = cur ? value.slice(ls + cur[0].length) : value.slice(ls);
    setWithCursor(value.slice(0, ls) + p + rest, ls + p.length + (pos - ls - (cur?.[0].length ?? 0) > 0 ? pos - ls - (cur?.[0].length ?? 0) : 0));
    t.focus();
  };
  const wrap = (mark: string) => {
    const t = ref.current; if (!t) return;
    const a = t.selectionStart, b = t.selectionEnd;
    setWithCursor(value.slice(0, a) + mark + value.slice(a, b) + mark + value.slice(b), b + mark.length * (a === b ? 1 : 2));
    t.focus();
  };

  return (
    <div className="desc-editor">
      <div className="desc-tools" onMouseDown={(e) => e.preventDefault()}>
        <button type="button" onClick={() => prefixLine('- [ ] ')} title="Checklist item  ( type [] then space )"><ListChecks size={14} /> Checklist</button>
        <button type="button" onClick={() => prefixLine('- ')} title="Bullet  ( type - then space )"><List size={14} /> Bullet</button>
        <button type="button" onClick={() => prefixLine('## ')} title="Heading  ( type ## then space )"><Heading size={14} /></button>
        <button type="button" onClick={() => wrap('**')} title="Bold"><Bold size={14} /></button>
        <span className="desc-tools-hint"><kbd>[]</kbd> + space = checklist · <kbd>-</kbd> + space = bullet</span>
      </div>
      <textarea
        ref={ref}
        className="modal-textarea"
        rows={9}
        autoFocus={autoFocus}
        placeholder={'Add a description…\n\n**Context:** what this task is about\n- a bullet\n[] a checklist item QA can tick'}
        value={value}
        onChange={(e) => {
          const raw = e.target.value;
          // "[] " / "[ ] " typed (or pasted) at a line start becomes a proper checklist item
          const next = raw.replace(/^(\s*)\[ ?\] /gm, '$1- [ ] ');
          if (next === raw) { onChange(raw); return; }
          setWithCursor(next, e.target.selectionStart + (next.length - raw.length));
        }}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
      />
    </div>
  );
}
