import { useLayoutEffect, useRef } from 'react';

/**
 * FLIP reflow: children with [data-flip-id] glide from their old spot to the new one
 * whenever the container re-renders (cards making room while you drag, reorders, etc.).
 * Uses offsetTop/Left so board scrolling never triggers false animations.
 */
export function useFlip<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const last = useRef(new Map<string, { x: number; y: number }>());

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const next = new Map<string, { x: number; y: number }>();
    root.querySelectorAll<HTMLElement>(':scope > [data-flip-id]').forEach((el) => {
      const id = el.dataset.flipId!;
      const pos = { x: el.offsetLeft, y: el.offsetTop };
      next.set(id, pos);
      const prev = last.current.get(id);
      if (reduce || el.classList.contains('is-dragging')) return;
      if (!prev) {
        if (last.current.size) el.animate([{ opacity: 0, transform: 'scale(.94)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.22,1,.36,1)' });
        return;
      }
      const dx = prev.x - pos.x, dy = prev.y - pos.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.22,1,.36,1)' });
    });
    last.current = next;
  });

  return ref;
}
