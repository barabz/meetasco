/**
 * One queue for board saves (card and list moves).
 *
 * Saves run one after another, in the order the user made them, and the queue lives for the whole
 * visit (not one page), so leaving a board doesn't lose or reorder anything still being saved.
 * Pages that read a board wait for `whenSaved()` first, so they never show the server's state from
 * before the user's own last moves.
 */
let chain: Promise<void> = Promise.resolve();
let pending = 0;
const listeners = new Set<(n: number) => void>();
const emit = () => listeners.forEach((fn) => fn(pending));

export function enqueueSave<T>(job: () => Promise<T>): Promise<T> {
  pending += 1;
  emit();
  const run = chain.then(job);
  chain = run.then(() => undefined, () => undefined).finally(() => { pending -= 1; emit(); });
  return run;
}

/** Resolves once every save queued so far has finished (successfully or not). */
export const whenSaved = (): Promise<void> => chain;

export const pendingSaves = () => pending;

export function onPendingChange(fn: (n: number) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

// closing or reloading the tab while something is still saving would lose it: ask first
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (pending > 0) { e.preventDefault(); e.returnValue = ''; }
  });
}
