import { useCallback, useRef, useState } from 'react';

/**
 * A value with its own undo / redo history (Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z).
 * Quick changes in a row (typing) are merged into one step; anything passed with `{ step: true }`
 * (a pasted image, a removed file…) is always a step of its own.
 */
export function useHistory<T>(initial: T | (() => T), mergeMs = 800) {
  const [value, setValue] = useState<T>(initial);
  const past = useRef<T[]>([]);
  const future = useRef<T[]>([]);
  const lastAt = useRef(0);
  const cur = useRef(value);
  cur.current = value;

  const set = useCallback((next: T | ((prev: T) => T), opts?: { step?: boolean }) => {
    const prev = cur.current;
    const v = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
    if (Object.is(v, prev)) return;
    const now = Date.now();
    if (opts?.step || now - lastAt.current > mergeMs || past.current.length === 0) {
      past.current.push(prev);
      if (past.current.length > 200) past.current.shift();
    }
    lastAt.current = opts?.step ? 0 : now;
    future.current = [];
    cur.current = v;
    setValue(v);
  }, [mergeMs]);

  const undo = useCallback(() => {
    const p = past.current.pop();
    if (p === undefined) return false;
    future.current.push(cur.current);
    lastAt.current = 0;
    cur.current = p;
    setValue(p);
    return true;
  }, []);

  const redo = useCallback(() => {
    const n = future.current.pop();
    if (n === undefined) return false;
    past.current.push(cur.current);
    lastAt.current = 0;
    cur.current = n;
    setValue(n);
    return true;
  }, []);

  /** start over from this value (e.g. after the comment is sent) */
  const reset = useCallback((v: T) => { past.current = []; future.current = []; lastAt.current = 0; cur.current = v; setValue(v); }, []);

  return { value, set, undo, redo, reset };
}

/** Ctrl/Cmd+Z → 'undo'; Ctrl/Cmd+Y or Ctrl/Cmd+Shift+Z → 'redo'; anything else → null */
export function undoKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): 'undo' | 'redo' | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (k === 'y' && !e.shiftKey) return 'redo';
  return null;
}
