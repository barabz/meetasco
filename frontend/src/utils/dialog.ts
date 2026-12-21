/**
 * meetasco-styled replacements for the browser's confirm(), alert() and prompt().
 * Call askConfirm / showAlert / askText from anywhere; <DialogHost /> (mounted once in App) shows them.
 */
type Kind = 'confirm' | 'alert' | 'prompt';
export interface Request {
  kind: Kind;
  title: string;
  body: string;
  confirmLabel: string;
  danger: boolean;
  initial?: string;
  placeholder?: string;
  resolve: (v: boolean | string | null) => void;
}
export interface ConfirmOptions { title?: string; message: string; confirmLabel?: string; danger?: boolean }

let push: ((r: Request) => void) | null = null;
export const queue: Request[] = [];
/** DialogHost registers itself here once it is on screen. */
export function setDialogHost(fn: ((r: Request) => void) | null) { push = fn; }

/** "Delete "x"? This cannot be undone." → title "Delete "x"?", body "This cannot be undone." */
function split(message: string): { title: string; body: string } {
  const m = message.match(/^(.+?[?.!])(\s+|\n+)([\s\S]+)$/);
  return m ? { title: m[1].trim(), body: m[3].trim() } : { title: message.trim(), body: '' };
}
const ACTION = /^(Permanently delete|Delete|Archive|Remove|Suspend|Sign .+? out|Make|Give|Restore|Reset|Revoke)/i;
function labelFor(text: string): string {
  const m = text.match(ACTION);
  if (!m) return 'Confirm';
  const w = m[1];
  if (/^sign/i.test(w)) return 'Sign out';
  if (/^permanently delete/i.test(w)) return 'Delete for good';
  if (/^make/i.test(w)) return 'Make owner';
  if (/^give/i.test(w)) return 'Start trial';
  return w[0].toUpperCase() + w.slice(1).toLowerCase();
}
const DANGER = /\b(delete|remove|suspend|archive|revoke|permanently|cannot be undone|can't be undone)\b/i;

function open(r: Omit<Request, 'resolve'>): Promise<boolean | string | null> {
  return new Promise((resolve) => {
    const req = { ...r, resolve };
    if (push) push(req); else queue.push(req);
  });
}

/** Ask yes / no. Resolves true when the person confirms. */
export function askConfirm(opts: string | ConfirmOptions): Promise<boolean> {
  const o = typeof opts === 'string' ? { message: opts } : opts;
  const { title, body } = o.title ? { title: o.title, body: o.message } : split(o.message);
  return open({
    kind: 'confirm', title, body,
    confirmLabel: o.confirmLabel ?? labelFor(title),
    danger: o.danger ?? DANGER.test(o.message),
  }) as Promise<boolean>;
}

/** Tell the person something (one OK button). */
export function showAlert(message: string, title?: string): Promise<void> {
  const t = title ? { title, body: message } : split(message);
  return open({ kind: 'alert', title: t.title, body: t.body, confirmLabel: 'OK', danger: false }).then(() => undefined);
}

/** Ask for a line of text. Resolves null when cancelled. */
export function askText(opts: { title: string; message?: string; initial?: string; placeholder?: string; confirmLabel?: string }): Promise<string | null> {
  return open({ kind: 'prompt', title: opts.title, body: opts.message ?? '', initial: opts.initial ?? '', placeholder: opts.placeholder,
    confirmLabel: opts.confirmLabel ?? 'OK', danger: false }) as Promise<string | null>;
}


/* ── short confirmation messages ("Card saved") that fade out by themselves ── */
export interface Toast { id: number; message: string; kind: 'success' | 'error' }
let toastListener: ((t: Toast) => void) | null = null;
let toastSeq = 0;
export function setToastListener(fn: ((t: Toast) => void) | null) { toastListener = fn; }
export function showToast(message: string, kind: 'success' | 'error' = 'success') {
  toastListener?.({ id: ++toastSeq, message, kind });
}
