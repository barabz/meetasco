import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, HelpCircle, Info, Link2 } from 'lucide-react';

import { setDialogHost, queue, type Request } from '../utils/dialog';

/** Shows the dialogs asked for with askConfirm / showAlert / askText (utils/dialog.ts). */
export default function DialogHost() {
  const [cur, setCur] = useState<Request | null>(null);
  const [text, setText] = useState('');
  const okRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const back = useRef<Element | null>(null);

  const curRef = useRef<Request | null>(null);
  useEffect(() => { curRef.current = cur; }, [cur]);
  useEffect(() => {
    const show = (r: Request) => {
      back.current = document.activeElement;
      curRef.current = r;
      setText(r.initial ?? '');
      setCur(r);
    };
    setDialogHost((r) => { if (curRef.current) queue.push(r); else show(r); });
    if (queue.length) show(queue.shift()!);
    return () => setDialogHost(null);
  }, []);

  useEffect(() => {
    if (!cur) return;
    requestAnimationFrame(() => (cur.kind === 'prompt' ? inputRef.current?.select() : okRef.current?.focus()));
  }, [cur]);

  const finish = (value: boolean | string | null) => {
    if (!cur) return;
    cur.resolve(value);
    const next = queue.shift();
    if (next) { curRef.current = next; setText(next.initial ?? ''); setCur(next); }
    else { curRef.current = null; setCur(null); (back.current as HTMLElement | null)?.focus?.(); }
  };
  const cancel = () => finish(cur?.kind === 'prompt' ? null : cur?.kind === 'alert' ? true : false);
  const ok = () => finish(cur?.kind === 'prompt' ? text : true);

  useEffect(() => {
    if (!cur) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  });

  if (!cur) return null;
  const Icon = cur.kind === 'prompt' ? Link2 : cur.kind === 'alert' ? Info : cur.danger ? AlertTriangle : HelpCircle;
  return createPortal(
    <div className="dlg-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) cancel(); }}>
      <div className={`dlg${cur.danger ? ' dlg--danger' : ''}`} role={cur.kind === 'alert' ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby="dlg-title" aria-describedby={cur.body ? 'dlg-body' : undefined}>
        <span className="dlg-ic" aria-hidden="true"><Icon size={18} /></span>
        <div className="dlg-main">
          <h2 id="dlg-title">{cur.title}</h2>
          {cur.body && <p id="dlg-body">{cur.body}</p>}
          {cur.kind === 'prompt' && (
            <input ref={inputRef} className="form-input dlg-input" value={text} placeholder={cur.placeholder} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } }} aria-label={cur.title} />
          )}
          <div className="dlg-actions">
            {cur.kind !== 'alert' && <button className="btn-ghost" onClick={cancel}>Cancel</button>}
            <button ref={okRef} className={`btn-primary${cur.danger ? ' dlg-danger-btn' : ''}`} onClick={ok}>{cur.confirmLabel}</button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
