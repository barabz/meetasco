import Highlight from './Highlight';
import type { CardBrief, DuplicateFlag } from './duplicates';

const clean = (s: string) => s.replace(/^\s*[-*]\s+\[[ xX]?\]\s*/gm, '• ').replace(/^\s*>.*$/gm, '').replace(/[#*`_]/g, '').replace(/\n{2,}/g, '\n').trim();

function Side({ c, tag, words }: { c: CardBrief; tag: string; words?: { title: string[]; description: string[] } }) {
  const desc = clean(c.description);
  const all = [...(words?.title ?? []), ...(words?.description ?? [])];
  return (
    <div className="sc-side">
      <span className="sc-tag">{tag} · #{c.id} · {c.list_title}</span>
      <strong className="sc-title"><Highlight text={c.title} words={all} /></strong>
      {desc
        ? <p className="sc-desc"><Highlight text={desc.length > 240 ? desc.slice(0, 240) + '…' : desc} words={all} /></p>
        : <p className="sc-desc sc-none">No description</p>}
    </div>
  );
}

function Meter({ label, value, hint }: { label: string; value: number | null; hint: string }) {
  return (
    <div className="sc-meter" title={hint}>
      <span>{label}</span>
      <div className="sc-track">{value !== null && <i style={{ width: `${value}%` }} />}</div>
      <b>{value === null ? '—' : `${value}%`}</b>
    </div>
  );
}

/** Side-by-side view of two cards with the overlapping words highlighted, plus what made up the score. */
export default function SimilarityCompare({ flag, compact = false }: { flag: DuplicateFlag; compact?: boolean }) {
  const bd = flag.breakdown;
  const hl = flag.highlight ?? {};
  const shared = [...(flag.shared_title ?? []), ...(flag.shared_desc ?? [])];
  return (
    <div className={`sc${compact ? ' sc--compact' : ''}`}>
      <div className="sc-pair">
        <Side c={flag.card} tag="New" words={hl[String(flag.card.id)]} />
        <span className="sc-vs" aria-hidden="true">{flag.score}%</span>
        <Side c={flag.similar} tag="Existing" words={hl[String(flag.similar.id)]} />
      </div>
      {bd && (
        <div className="sc-meters">
          <Meter label="Same words in the title" value={bd.title_words} hint="Share of title words (after plurals and synonyms like fix/repair) that both cards use" />
          <Meter label="Similar title wording" value={bd.title_text} hint="How alike the two titles are letter by letter (catches typos and reordering)" />
          <Meter label="Overlapping description" value={bd.description} hint="How much the two descriptions talk about the same things (only when both have one)" />
        </div>
      )}
      {shared.length > 0 && (
        <div className="sc-shared">
          <span>Matched on</span>
          {(flag.shared_title ?? []).map((w) => <mark key={`t${w}`} className="hl">{w}</mark>)}
          {(flag.shared_desc ?? []).map((w) => <mark key={`d${w}`} className="hl hl--soft">{w}</mark>)}
        </div>
      )}
    </div>
  );
}
