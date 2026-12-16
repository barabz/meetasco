import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, ArrowLeft, ArrowRight, Check } from 'lucide-react';

export interface TourStep {
  /** CSS selector of the thing to point at; leave empty (or not found) for a centred card */
  target?: string;
  title: string;
  body: string;
}

type Rect = { top: number; left: number; width: number; height: number };
const PAD = 8;

/** A step-by-step guided tour: dims the page, spotlights one part at a time, Back / Next / Skip. */
export default function BoardTour({ steps, onClose }: { steps: TourStep[]; onClose: (finished: boolean) => void }) {
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const step = steps[i];
  const last = i === steps.length - 1;

  const measure = useCallback(() => {
    const el = step.target ? document.querySelector<HTMLElement>(step.target) : null;
    if (!el) { setRect(null); return; }
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) { setRect(null); return; }
    setRect({ top: r.top - PAD, left: r.left - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 });
  }, [step]);

  // bring the target into view, then measure (and keep measuring while the page moves)
  useLayoutEffect(() => {
    const el = step.target ? document.querySelector<HTMLElement>(step.target) : null;
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    measure();
    const t = window.setTimeout(measure, 350);
    return () => window.clearTimeout(t);
  }, [step, measure]);
  useEffect(() => {
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); };
  }, [measure]);

  const next = useCallback(() => (last ? onClose(true) : setI((n) => n + 1)), [last, onClose]);
  const back = useCallback(() => setI((n) => Math.max(0, n - 1)), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(false); }
      else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); next(); }
      else if (e.key === 'ArrowLeft') back();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [next, back, onClose]);

  // place the card beside the spotlight: below if there's room, otherwise above, otherwise centred
  const vw = window.innerWidth, vh = window.innerHeight;
  const CARD_W = Math.min(340, vw - 24);
  const mobile = vw < 640;
  let cardStyle: React.CSSProperties;
  if (!rect || mobile) {
    cardStyle = mobile && rect
      ? { left: 12, right: 12, bottom: 84, width: 'auto' }
      // centred with margin: auto, not a transform: the card's pop-in animation would override a transform
      : { inset: 0, margin: 'auto', width: CARD_W, height: 'fit-content' };
  } else {
    const below = rect.top + rect.height + 12;
    const left = Math.min(Math.max(12, rect.left + rect.width / 2 - CARD_W / 2), vw - CARD_W - 12);
    cardStyle = below + 220 < vh
      ? { top: below, left, width: CARD_W }
      : { top: Math.max(12, rect.top - 12 - 220), left, width: CARD_W };
  }

  return createPortal(
    <div className="tour" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body">
      {rect
        ? <div className="tour-spot" style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }} />
        : <div className="tour-dim" />}
      <div className="tour-card" style={cardStyle} key={i}>
        <div className="tour-top">
          <span className="tour-count">{i + 1} of {steps.length}</span>
          <button className="tour-skip" onClick={() => onClose(false)}>Skip tour <X size={13} /></button>
        </div>
        <h3 id="tour-title">{step.title}</h3>
        <p id="tour-body">{step.body}</p>
        <div className="tour-foot">
          <div className="tour-dots" aria-hidden="true">
            {steps.map((_, n) => <i key={n} className={n === i ? 'on' : n < i ? 'done' : ''} />)}
          </div>
          <div className="tour-btns">
            {i > 0 && <button className="btn-ghost btn-sm" onClick={back}><ArrowLeft size={14} /> Back</button>}
            <button className="btn-primary btn-sm" onClick={next} autoFocus>
              {last ? <><Check size={14} /> Got it</> : <>Next <ArrowRight size={14} /></>}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
