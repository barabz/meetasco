import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { onPendingChange, pendingSaves } from '../utils/saveQueue';

/** A small "Saving…" pill while moves are still on their way to the server. */
export default function SaveIndicator() {
  const [n, setN] = useState(pendingSaves());
  const [show, setShow] = useState(false);
  useEffect(() => onPendingChange(setN), []);
  useEffect(() => {
    // only appear if saving takes a moment, so quick saves don't flicker
    if (n === 0) { const t = window.setTimeout(() => setShow(false), 0); return () => window.clearTimeout(t); }
    const t = window.setTimeout(() => setShow(true), 400);
    return () => window.clearTimeout(t);
  }, [n]);
  if (!show || n === 0) return null;
  return <div className="save-pill" role="status" aria-live="polite"><Loader2 size={13} className="spin" /> Saving…</div>;
}
