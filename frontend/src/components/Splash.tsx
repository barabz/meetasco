import { useEffect, useState } from 'react';
import '../splash.css';

/**
 * Opening screen before the landing page: a little board fills with cards, one orange card is
 * dragged to "Done", then the meetasco. wordmark sets itself and the screen lifts away.
 * Once per browser session; any click or key skips it; reduced motion skips it entirely (CSS + check below).
 */
const SEEN = 'meetasco_splash_seen';
const COLS = [3, 2, 2];   // cards per column at the start
const WORD = 'meetasco';

export default function Splash() {
  const [on, setOn] = useState(() => {
    try { return !sessionStorage.getItem(SEEN) && !matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
  });
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (!on) return;
    try { sessionStorage.setItem(SEEN, '1'); } catch { /* private mode: show it again next time, harmless */ }
    document.documentElement.style.overflow = 'hidden';
    const skip = () => setLeaving(true);
    const t = setTimeout(skip, 2450);
    addEventListener('keydown', skip); addEventListener('pointerdown', skip);
    return () => { clearTimeout(t); removeEventListener('keydown', skip); removeEventListener('pointerdown', skip); document.documentElement.style.overflow = ''; };
  }, [on]);

  if (!on) return null;
  return (
    <div className={`splash${leaving ? ' is-leaving' : ''}`} aria-hidden="true"
      onAnimationEnd={e => { if (leaving && e.target === e.currentTarget) setOn(false); }}>
      <div className="sp-board">
        {COLS.map((n, c) => (
          <div className="sp-col" key={c} style={{ '--c': c } as React.CSSProperties}>
            <i className="sp-head" />
            {Array.from({ length: n }, (_, k) => <i className="sp-card" key={k} style={{ '--k': c * 3 + k } as React.CSSProperties} />)}
            {c === 2 && <i className="sp-slot" />}
          </div>
        ))}
        <i className="sp-drag" />
      </div>
      <div className="sp-logo brand-logo">
        <span className="brand-word sp-word">
          {WORD.split('').map((ch, i) => <span key={i} className="sp-l" style={{ '--i': i } as React.CSSProperties}>{ch}</span>)}
        </span>
        <span className="brand-dot sp-dot" />
      </div>
    </div>
  );
}
