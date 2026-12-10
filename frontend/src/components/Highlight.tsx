/** Wraps every occurrence of the given words (case-insensitive, whole words) in <mark>. */
const escapeRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export default function Highlight({ text, words, className = 'hl' }: { text: string; words?: string[]; className?: string }) {
  if (!text || !words || words.length === 0) return <>{text}</>;
  const re = new RegExp(`\\b(${words.map(escapeRe).join('|')})\\b`, 'gi');
  const parts = text.split(re);
  return <>{parts.map((p, i) => (i % 2 === 1 ? <mark key={i} className={className}>{p}</mark> : <span key={i}>{p}</span>))}</>;
}
