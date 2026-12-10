import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, GitMerge, Check, Archive, MessageSquare, Paperclip, ListChecks, Calendar, Flag, Users, Loader2, Maximize2, ArrowLeftRight, ChevronDown, Info } from 'lucide-react';
import api from '../api/client';
import { renderMarkdown } from '../utils/markdown';
import type { CardBrief, DuplicateFlag } from './duplicates';

interface Preview {
  keep: CardBrief; other: CardBrief;
  result: {
    title: { value: string; from: number };
    description: { value: string; from: number | 'both' };
    priority: { value: { name: string; color: string } | null; from: number };
    deadline: { value: string | null; from: number | null };
    labels: { id: number; name: string; color: string; from: number; both?: boolean }[];
    members: { id: number; full_name: string; avatar_color: string; from: number; both?: boolean }[];
    checklists: { title: string; items: number; from: number }[];
    comments: { keep: number; moved: number };
    attachments: { keep: number; moved: number };
    list: string;
    archived: { id: number; title: string };
    dropped: { field: string; value: string; from: number; why: string }[];
    already: { labels: string[]; members: string[]; description: boolean };
  };
}

const errText = (e: unknown, fb: string) => (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail || fb;
const fmt = (iso: string | null) => (iso ? new Date(iso.replace(/(Z|[+-]\d{2}:?\d{2})$/, '')).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const escapeRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Wrap the given words in <mark> inside rendered HTML, without touching tags. */
function highlightHtml(html: string, words: string[]): string {
  if (!words.length) return html;
  const re = new RegExp(`\\b(${words.map(escapeRe).join('|')})\\b`, 'gi');
  return html.split(/(<[^>]+>)/g).map((part) => (part.startsWith('<') ? part : part.replace(re, '<mark class="hl">$1</mark>'))).join('');
}

type Side = 'a' | 'b';

function Tag({ s }: { s: Side | null }) {
  return s ? <span className={`mm-src mm-src--${s}`}>Card {s.toUpperCase()}</span> : null;
}

/** Pick the card to keep, see the combined card colour-coded by where each piece comes from, then merge. */
export default function MergeModal({ flag, onClose, onMerged }: { flag: DuplicateFlag; onClose: () => void; onMerged: (keptId: number) => void }) {
  // Card A = the existing (older) card, Card B = the new one. Colours stay fixed whichever is kept.
  const A = flag.similar, B = flag.card;
  const sideOf = (id: number | null | undefined): Side | null => (id === A.id ? 'a' : id === B.id ? 'b' : null);
  const cardOf = (s: Side) => (s === 'a' ? A : B);

  const [keep, setKeep] = useState<number>(A.id);
  const [titleFrom, setTitleFrom] = useState<number>(A.id);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<Side | 'result' | null>(null);
  const [showWhy, setShowWhy] = useState(false);

  useEffect(() => {
    let alive = true;
    api.get<Preview>(`/api/duplicates/${flag.id}/merge-preview?keep=${keep}&title_from=${titleFrom}`)
      .then((r) => { if (alive) { setPreview(r.data); setError(''); } })
      .catch((e) => alive && setError(errText(e, 'Could not build the preview')));
    return () => { alive = false; };
  }, [flag.id, keep, titleFrom]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (expanded) setExpanded(null); else onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, expanded]);

  const pickKeep = (id: number) => { setKeep(id); setTitleFrom(id); };
  const merge = async () => {
    setBusy(true); setError('');
    try { await api.post(`/api/duplicates/${flag.id}/merge`, { keep, title_from: titleFrom }); onMerged(keep); }
    catch (e) { setError(errText(e, 'Merge failed')); setBusy(false); }
  };

  const words = (id: number) => { const h = flag.highlight?.[String(id)]; return [...(h?.title ?? []), ...(h?.description ?? [])]; };
  const r = preview?.result;
  const otherId = keep === A.id ? B.id : A.id;

  /* ── the merged description, split into the part from each card ── */
  const descParts = (() => {
    if (!r) return [];
    const v = r.description.value;
    const cut = v.indexOf('---\n**Merged from');
    if (cut < 0) return v.trim() ? [{ s: sideOf(r.description.from === 'both' ? keep : r.description.from), md: v }] : [];
    const head = v.slice(0, cut).trim();
    const tail = v.slice(cut + 4).replace(/^\*\*Merged from[^\n]*\n+/, '').trim();
    return [
      ...(head ? [{ s: sideOf(keep), md: head }] : []),
      ...(tail ? [{ s: sideOf(otherId), md: tail }] : []),
    ];
  })();

  const sourceCard = (s: Side) => {
    const c = cardOf(s);
    const kept = keep === c.id;
    return (
      <article key={s} className={`mm-card mm-card--${s}${kept ? ' is-kept' : ''}`}>
        <header className="mm-card-head">
          <span className={`mm-src mm-src--${s}`}>Card {s.toUpperCase()}</span>
          <span className="mm-card-meta">{s === 'a' ? 'Existing' : 'New'} · #{c.id} · {c.list_title}</span>
          <button className="btn-ghost btn-icon mm-expand" onClick={() => setExpanded(s)} aria-label={`Expand card ${s.toUpperCase()}`} title="Read the full card"><Maximize2 size={15} /></button>
        </header>
        <h4 dangerouslySetInnerHTML={{ __html: highlightHtml(c.title.replace(/</g, '&lt;'), words(c.id)) }} />
        <div className="mm-card-desc">
          {c.description.trim()
            ? <div className="md-view" dangerouslySetInnerHTML={{ __html: highlightHtml(renderMarkdown(c.description), words(c.id)) }} />
            : <p className="mm-none">No description</p>}
        </div>
        <button className="mm-more" onClick={() => setExpanded(s)}>Read full card <Maximize2 size={12} /></button>
        <div className="mm-stats">
          {c.checklists.length > 0 && <span><ListChecks size={13} /> {c.checklists.length} checklist{c.checklists.length > 1 ? 's' : ''}</span>}
          {c.comments > 0 && <span><MessageSquare size={13} /> {c.comments}</span>}
          {c.attachments > 0 && <span><Paperclip size={13} /> {c.attachments}</span>}
          {c.members.length > 0 && <span><Users size={13} /> {c.members.map((m) => m.full_name.split(' ')[0]).join(', ')}</span>}
          {c.deadline && <span><Calendar size={13} /> {fmt(c.deadline)}</span>}
        </div>
        <button className={`mm-keep${kept ? ' on' : ''}`} onClick={() => pickKeep(c.id)} aria-pressed={kept}>
          <span className="mm-radio">{kept && <Check size={12} strokeWidth={3} />}</span>
          {kept ? 'Keeping this card' : 'Keep this card instead'}
        </button>
      </article>
    );
  };

  const fullCard = (s: Side) => {
    const c = cardOf(s);
    return (
      <>
        <div className="mm-full-head"><Tag s={s} /> <span className="mm-card-meta">#{c.id} · {c.list_title}</span></div>
        <h3 dangerouslySetInnerHTML={{ __html: highlightHtml(c.title.replace(/</g, '&lt;'), words(c.id)) }} />
        {c.description.trim()
          ? <div className="md-view" dangerouslySetInnerHTML={{ __html: highlightHtml(renderMarkdown(c.description), words(c.id)) }} />
          : <p className="mm-none">No description</p>}
      </>
    );
  };

  const resultDesc = (big = false) => (
    descParts.length === 0 ? <p className="mm-none">No description</p> : (
      <div className={`mm-desc-parts${big ? ' big' : ''}`}>
        {descParts.map((p, i) => (
          <div key={i} className={`mm-part mm-part--${p.s}`}>
            <Tag s={p.s} />
            <div className="md-view" dangerouslySetInnerHTML={{ __html: renderMarkdown(p.md) }} />
          </div>
        ))}
      </div>
    )
  );

  return createPortal(
    <div className="rev-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="mm" role="dialog" aria-modal="true" aria-labelledby="mm-title">
        <header className="mm-head">
          <div className="mm-head-text">
            <h2 id="mm-title"><GitMerge size={20} /> Merge these two cards?</h2>
            <p>
              They are <b>{flag.score}% alike</b>. Words that appear in both are <mark className="hl">highlighted</mark>.{' '}
              <button className="mm-why-btn" onClick={() => setShowWhy((v) => !v)} aria-expanded={showWhy}>
                <Info size={13} /> Why {flag.score}%? <ChevronDown size={13} className={showWhy ? 'up' : ''} />
              </button>
            </p>
            {showWhy && flag.breakdown && (
              <div className="mm-why">
                <span>Same title words <b>{flag.breakdown.title_words}%</b></span>
                <span>Similar title wording <b>{flag.breakdown.title_text}%</b></span>
                <span>Description overlap <b>{flag.breakdown.description === null ? 'n/a' : `${flag.breakdown.description}%`}</b></span>
              </div>
            )}
          </div>
          <button className="btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </header>

        <div className="mm-body">
          {/* LEFT: the two originals */}
          <section className="mm-col mm-col--src">
            <h3 className="mm-step"><span>1</span> Choose the card to keep</h3>
            {sourceCard('a')}
            <div className="mm-plus" aria-hidden="true">+</div>
            {sourceCard('b')}
          </section>

          {/* RIGHT: the combined card */}
          <section className="mm-col mm-col--result">
            <h3 className="mm-step"><span>2</span> This is the card you’ll get</h3>
            <div className="mm-legend">
              Colour shows where each part comes from:
              <span className="mm-src mm-src--a">Card A</span>
              <span className="mm-src mm-src--b">Card B</span>
              <span className="mm-src mm-src--both">On both</span>
            </div>

            {!r ? <div className="mm-loading"><Loader2 size={18} className="spin" /> Building the merged card…</div> : (
              <article className="mm-result">
                <div className="mm-result-top">
                  <span className="mm-list">In list: {r.list}</span>
                  <button className="btn-ghost btn-icon mm-expand" onClick={() => setExpanded('result')} aria-label="Expand the merged card" title="Read the full merged card"><Maximize2 size={15} /></button>
                </div>

                <div className={`mm-field mm-field--${sideOf(r.title.from)}`}>
                  <span className="mm-field-label">Title <Tag s={sideOf(r.title.from)} /></span>
                  <h4>{r.title.value}</h4>
                  <button className="mm-swap" onClick={() => setTitleFrom(titleFrom === A.id ? B.id : A.id)}>
                    <ArrowLeftRight size={12} /> Use Card {titleFrom === A.id ? 'B' : 'A'}’s title instead
                  </button>
                </div>

                <div className="mm-chips">
                  {r.priority.value && (
                    <span className={`mm-chip mm-chip--${sideOf(r.priority.from)}`}><Flag size={12} /> {r.priority.value.name}</span>
                  )}
                  {r.deadline.value && (
                    <span className={`mm-chip mm-chip--${sideOf(r.deadline.from)}`}><Calendar size={12} /> {fmt(r.deadline.value)}</span>
                  )}
                  {r.labels.map((l) => (
                    <span key={l.id} className={`mm-chip mm-chip--${l.both ? 'both' : sideOf(l.from)}`} title={l.both ? 'On both cards' : undefined}><i style={{ background: l.color }} /> {l.name}{l.both && <small>A+B</small>}</span>
                  ))}
                  {r.members.map((m) => (
                    <span key={m.id} className={`mm-chip mm-chip--${m.both ? 'both' : sideOf(m.from)}`} title={m.both ? 'On both cards' : undefined}><b style={{ background: m.avatar_color }}>{m.full_name[0]}</b> {m.full_name.split(' ')[0]}{m.both && <small>A+B</small>}</span>
                  ))}
                </div>

                <div className="mm-field-label">Description</div>
                {resultDesc()}

                <ul className="mm-moves">
                  <li><ListChecks size={15} /> {r.checklists.length} checklist{r.checklists.length === 1 ? '' : 's'}
                    {r.checklists.some((c) => c.from === otherId) && <em className={`mm-src mm-src--${sideOf(otherId)}`}>+{r.checklists.filter((c) => c.from === otherId).length} from Card {sideOf(otherId)?.toUpperCase()}</em>}</li>
                  <li><MessageSquare size={15} /> {r.comments.keep + r.comments.moved} comments
                    {r.comments.moved > 0 && <em className={`mm-src mm-src--${sideOf(otherId)}`}>+{r.comments.moved} from Card {sideOf(otherId)?.toUpperCase()}</em>}</li>
                  <li><Paperclip size={15} /> {r.attachments.keep + r.attachments.moved} files
                    {r.attachments.moved > 0 && <em className={`mm-src mm-src--${sideOf(otherId)}`}>+{r.attachments.moved} from Card {sideOf(otherId)?.toUpperCase()}</em>}</li>
                </ul>
              </article>
            )}

            {r && (
              <div className="mm-after">
                <p><Archive size={15} /> Card {sideOf(otherId)?.toUpperCase()} (“{r.archived.title}”) is moved to <b>Archived</b>. Nothing is deleted, and it can be restored.</p>
                {r.dropped.length > 0 && (
                  <details className="mm-dropped">
                    <summary>{r.dropped.length} thing{r.dropped.length > 1 ? 's' : ''} not used in the merged card</summary>
                    <ul>
                      {r.dropped.map((d, i) => (
                        <li key={i}><span>{d.field}:</span> <s>{d.value}</s> <small>({d.why})</small></li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}
            {error && <p className="dup-msg dup-msg--bad">{error}</p>}
          </section>
        </div>

        <footer className="mm-foot">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={merge} disabled={busy || !preview}><GitMerge size={16} /> {busy ? 'Merging…' : `Merge into Card ${sideOf(keep)?.toUpperCase()}`}</button>
        </footer>

        {expanded && (
          <div className="mm-full" onMouseDown={(e) => { if (e.target === e.currentTarget) setExpanded(null); }}>
            <div className="mm-full-panel" role="dialog" aria-modal="true" aria-label="Full card">
              <button className="btn-ghost btn-icon mm-full-close" onClick={() => setExpanded(null)} aria-label="Close full view"><X size={18} /></button>
              {expanded === 'result' ? (r && (
                <>
                  <div className="mm-full-head"><span className="mm-card-meta">Merged card · {r.list}</span></div>
                  <h3>{r.title.value}</h3>
                  <div className="mm-legend">
                    Colour shows where each part comes from:
                    <span className="mm-src mm-src--a">Card A</span><span className="mm-src mm-src--b">Card B</span>
                  </div>
                  {resultDesc(true)}
                </>
              )) : fullCard(expanded)}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
