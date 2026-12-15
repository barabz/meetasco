import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Columns3, ListChecks, CalendarDays, ShieldCheck, Zap, Images, Check, RotateCcw, Plus, Moon, Sun, ChevronDown, Infinity as InfinityIcon, Table2, Link2, Copy, Bell, Home, Users, Sparkles,
} from 'lucide-react';
import Logo from '../components/Logo';
import '../landing.css';
import { useTheme } from '../context/ThemeContext';

/** Fades children up once when they scroll into view (reduced motion handled in CSS). */
function Reveal({ children, delay = 0, className = '' }: { children: ReactNode; delay?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(() => !('IntersectionObserver' in window));
  useEffect(() => {
    const el = ref.current;
    if (!el || shown) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setShown(true); io.disconnect(); } }, { threshold: 0.12 });
    io.observe(el);
    return () => io.disconnect();
  }, [shown]);
  return <div ref={ref} className={`ld-reveal${shown ? ' is-in' : ''} ${className}`} style={{ transitionDelay: `${delay}ms` }}>{children}</div>;
}

type HeroCard = { id: string; title: string; chip?: [string, string]; pct: number; due: string };
const HERO_CARDS: Record<string, HeroCard> = {
  moodboard: { id: 'moodboard', title: 'Moodboard for refresh', chip: ['pink', 'Design'], pct: 0, due: 'Dec 18' },
  notes: { id: 'notes', title: 'Write release notes', pct: 30, due: 'Dec 20' },
  staging: { id: 'staging', title: 'Set up staging', chip: ['amber', 'Backend'], pct: 25, due: 'Dec 14' },
  hero: { id: 'hero', title: 'Homepage hero', chip: ['blue', 'Frontend'], pct: 60, due: 'Tomorrow' },
  kickoff: { id: 'kickoff', title: 'Kick-off & brief', pct: 100, due: 'Completed' },
};
const HERO_COLS = [
  { key: 'backlog', title: 'Backlog', dot: 'c1', ids: ['moodboard', 'notes'] },
  { key: 'todo', title: 'To do', dot: 'c2', ids: ['staging'] },
  { key: 'doing', title: 'In progress', dot: 'c4', ids: ['hero'] },
  { key: 'done', title: 'Done', dot: 'c3', ids: ['kickoff'] },
];

/** The hero's demo board: cards can be dragged between lists with a mouse or pen. */
function HeroBoard({ onMove }: { onMove: (text: string) => void }) {
  const [cols, setCols] = useState(HERO_COLS);
  const [drag, setDrag] = useState<{ id: string; x0: number; y0: number; dx: number; dy: number; over: string | null } | null>(null);
  // elementsFromPoint, not elementFromPoint: the dragged card sits under the pointer
  const colAt = (x: number, y: number) => (document.elementsFromPoint(x, y).find((el) => el instanceof HTMLElement && el.dataset.col) as HTMLElement | undefined)?.dataset.col ?? null;

  const drop = () => {
    if (!drag) return;
    const to = drag.over, from = cols.find((c) => c.ids.includes(drag.id))!;
    setDrag(null);
    if (!to || to === from.key) return;
    setCols((cs) => cs.map((c) => ({ ...c, ids: c.key === to ? [drag.id, ...c.ids.filter((i) => i !== drag.id)] : c.ids.filter((i) => i !== drag.id) })));
    onMove(`${HERO_CARDS[drag.id].title} to ${cols.find((c) => c.key === to)!.title}`);
  };

  return (
    <div className="ld-board ld-board--4">
      {cols.map((col) => (
        <div key={col.key} data-col={col.key} className={`ld-col${drag?.over === col.key ? ' is-over' : ''}`}>
          <div className="ld-col-head"><b className={col.dot} />{col.title} <em>{col.ids.length}</em></div>
          {col.ids.map((id) => {
            const c = HERO_CARDS[id], done = col.key === 'done', d = drag?.id === id ? drag : null;
            return (
              <div
                key={id}
                className={`ld-card${done ? ' ld-card--done' : ''}${d ? ' is-dragging' : ''}`}
                style={d ? { transform: `translate(${d.dx}px, ${d.dy}px) rotate(2deg)` } : undefined}
                onPointerDown={(e) => { if (e.pointerType === 'touch') return; e.currentTarget.setPointerCapture(e.pointerId); setDrag({ id, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, over: col.key }); }}
                onPointerMove={(e) => d && setDrag({ ...d, dx: e.clientX - d.x0, dy: e.clientY - d.y0, over: colAt(e.clientX, e.clientY) })}
                onPointerUp={drop}
                onPointerCancel={() => setDrag(null)}
              >
                {c.chip && <span className={`ld-chip ld-chip--${c.chip[0]}`}>{c.chip[1]}</span>}
                <strong>{c.title}</strong>
                <div className="ld-bar"><i style={{ width: `${done ? 100 : c.pct}%` }} /></div>
                <small>{done ? 'Completed' : c.due}</small>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

const STAGES = [
  { list: 'Backlog', title: 'Write it down.', text: 'Every piece of work starts as a card. Add it in a second and sort it out later.' },
  { list: 'To do', title: 'Give it an owner and a date.', text: 'Labels, priority, the due date and the people on it show on the card, so nobody has to open it to know.' },
  { list: 'In progress', title: 'Tick it off as you go.', text: 'Write the acceptance criteria as a checklist. The card fills up as each box is ticked.' },
  { list: 'Done', title: 'Check it before it ships.', text: 'QA ticks what passes and opens a revision for what doesn’t. When every check passes, the card moves to Done and the whole team sees it.' },
];
const STORY_FILLER: Record<number, string[]> = { 0: ['Audit the old site', 'Pick a photographer'], 1: ['Set up staging'], 2: ['Pricing page copy'], 3: ['Kick-off & brief', 'Moodboard'] };

/** Scroll-driven story: the section pins while one card travels across the four lists. */
function Story() {
  const sectionRef = useRef<HTMLElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState(0);

  useEffect(() => {
    let raf = 0;
    const smooth = (f: number) => { const t = Math.min(1, Math.max(0, (f - 0.3) / 0.4)); return t * t * (3 - 2 * t); };
    const update = () => {
      raf = 0;
      const sec = sectionRef.current, board = boardRef.current, card = cardRef.current;
      if (!sec || !board || !card) return;
      const total = sec.offsetHeight - window.innerHeight;
      const p = Math.min(1, Math.max(0, -sec.getBoundingClientRect().top / total)) * 3.4;   // 0..3.4: the last stage holds a little longer
      const i = Math.min(3, Math.floor(p)), f = i === 3 ? 0 : smooth(p - i);
      const cols = board.querySelectorAll<HTMLElement>('.sty-col');
      const x = cols[i].offsetLeft + ((cols[Math.min(3, i + 1)].offsetLeft - cols[i].offsetLeft) * f);
      card.style.transform = `translate3d(${x}px, 0, 0) rotate(${Math.sin(f * Math.PI) * 4}deg)`;
      // on narrow screens the board is wider than its frame: slide it so the card stays in view
      const frame = board.parentElement!, room = board.scrollWidth - frame.clientWidth;
      board.style.transform = room > 0 ? `translate3d(${-Math.min(room, Math.max(0, x - (frame.clientWidth - card.offsetWidth) / 2))}px, 0, 0)` : '';
      setStage(Math.min(3, Math.floor(p + 0.5)));
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => { window.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onScroll); cancelAnimationFrame(raf); };
  }, []);

  return (
    <section id="qa" ref={sectionRef} className="sty" aria-label="How a card moves from Backlog to Done">
      <div className="sty-pin">
        <div className="ld-wrap sty-grid">
          <div className="sty-copy">
            <ol className="sty-steps">
              {STAGES.map((st, n) => <li key={st.list} className={n === stage ? 'is-on' : n < stage ? 'is-past' : ''}>{st.list}</li>)}
            </ol>
            <div className="sty-texts">
              {STAGES.map((st, n) => (
                <div key={st.list} className={`sty-text${n === stage ? ' is-on' : ''}`} aria-hidden={n !== stage}>
                  <h2>{st.title}</h2>
                  <p>{st.text}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="sty-frame" aria-hidden="true">
            <div className="sty-board" ref={boardRef}>
              {STAGES.map((st, n) => (
                <div key={st.list} className={`sty-col${n === stage ? ' is-on' : ''}`}>
                  <div className="ld-col-head"><b className={['c1', 'c2', 'c4', 'c3'][n]} />{st.list} <em>{STORY_FILLER[n].length + (n === stage ? 1 : 0)}</em></div>
                  <div className="sty-slot" />
                  {STORY_FILLER[n].map((t) => <div key={t} className={`sty-filler${n === 3 ? ' is-done' : ''}`}>{t}</div>)}
                </div>
              ))}
              <div className="sty-card" ref={cardRef} data-stage={stage}>
                <div className="sty-chips"><span className="ld-chip ld-chip--blue">Frontend</span><span className="ld-chip ld-chip--amber">High</span></div>
                <strong>Homepage hero</strong>
                <div className="sty-progress"><i /></div>
                <div className="sty-meta">
                  <span className="sty-due">Dec 18</span>
                  <span className="sty-checks"><ListChecks size={11} /> {stage < 2 ? '0/4' : stage === 2 ? '3/4' : '4/4'}</span>
                  <span className="sty-ava">J</span>
                </div>
              </div>
            </div>
            <div className="sty-qa">
              <div className="ld-pop-head"><ListChecks size={13} /> Acceptance criteria <em>4/4</em></div>
              {['Hero copy approved', 'Loads under 1s', 'Mobile spacing', 'Links checked'].map((t) => (
                <div key={t} className="ld-pop-row on"><span className="ld-box"><Check size={10} strokeWidth={3} /></span>{t}</div>
              ))}
            </div>
            <div className="sty-toast"><Bell size={13} /><span><b>Jane</b> moved <b>Homepage hero</b> to Done</span></div>
          </div>
        </div>
      </div>
    </section>
  );
}

const YEAR = new Date().getFullYear();

const FEATURES = [
  { icon: Columns3, title: 'Kanban and table views', text: 'Drag cards between lists, or switch to a sortable table when you need the whole picture.' },
  { icon: ListChecks, title: 'QA checklists that talk back', text: 'Acceptance criteria live in the description. Tick them off, or request a revision with notes and new checks.' },
  { icon: CalendarDays, title: 'Deadlines you can see', text: 'Due today, overdue and upcoming work stand out on every card and in one calendar.' },
  { icon: ShieldCheck, title: 'Roles and permissions', text: 'Owners decide who can add lists, edit cards, manage labels or invite new people.' },
  { icon: Zap, title: 'Live for everyone', text: 'Moves, comments and edits show up for the whole team as they happen. No refreshing.' },
  { icon: Images, title: 'Files where the work is', text: 'Attach files to cards and browse every upload on a board in one media view.' },
];

const FAQ = [
  { q: 'Is meetasco free?', a: 'Yes. Every feature is included on the free plan, with up to 20 collaborators per board. Invite links are always unlimited.' },
  { q: 'What does Pro add?', a: 'Pro removes the collaborator limit on every board you own, including boards you create later. It costs ₱199 for 30 days and does not renew automatically.' },
  { q: 'How do I pay?', a: 'Through PayMongo’s secure checkout: card, GCash, Maya, GrabPay or QR Ph.' },
  { q: 'Can I export QA revisions?', a: 'Each checklist item’s revision history can be exported as a Word document or saved as a PDF.' },
];

const CAL_DOTS: Record<number, string[]> = { 3: ['a'], 5: ['b', 'c'], 9: ['a'], 12: ['c'], 14: ['b'], 17: ['a', 'b'], 19: ['c'], 23: ['a'], 26: ['b'] };

export default function LandingPage() {
  const { theme, toggleTheme } = useTheme();
  const [scrolled, setScrolled] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [moved, setMoved] = useState('');

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <div className="ld">
      <header className={`ld-nav${scrolled ? ' is-scrolled' : ''}`}>
        <div className="ld-wrap ld-nav-inner">
          <Link to="/" className="ld-logo" aria-label="meetasco home"><Logo /></Link>
          <nav className="ld-links" aria-label="Sections">
            <a href="#how">How it works</a>
            <a href="#features">Features</a>
            <a href="#pricing">Pricing</a>
            <a href="#faq">FAQ</a>
          </nav>
          <div className="ld-nav-cta">
            <button className="ld-icon" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <Link to="/login" className="ld-btn ld-btn--ghost">Sign in</Link>
            <Link to="/login?mode=register" className="ld-btn ld-btn--primary">Get started</Link>
          </div>
        </div>
      </header>

      <main>
        {/* ── Hero ── */}
        <section className="ld-hero ld-hero--center">
          <div className="ld-wrap ld-hero-copy">
            <h1>Plan the work.<br />Move it forward.</h1>
            <p className="ld-lead">One calm place for lists, cards, deadlines and QA checks, so everyone knows what’s next and what’s done.</p>
            <div className="ld-hero-cta">
              <a href="#how" className="ld-btn ld-btn--secondary ld-btn--lg">How it works</a>
              <Link to="/login?mode=register" className="ld-btn ld-btn--primary ld-btn--lg">Start for free</Link>
            </div>
            <p className="ld-meta">Free for up to 20 people on a board.</p>
          </div>

          {/* Product showcase on a painted backdrop */}
          <div className="ld-wrap ld-stage-wrap">
            <div className="ld-stage">
              <div className="ld-stage-art"><i className="h1" /><i className="h2" /><i className="h3" /><i className="sun" /></div>

              <div className="ld-app">
                <aside className="ld-app-rail">
                  <span className="ld-app-mark">m<b>.</b></span>
                  <span className="on"><Home size={14} /></span><span><Columns3 size={14} /></span><span><CalendarDays size={14} /></span><span><Users size={14} /></span>
                </aside>
                <div className="ld-app-main">
                  <div className="ld-app-top">
                    <strong><b className="ld-app-dot" /> Website Redesign</strong>
                    <span className="ld-app-tabs"><em className="on"><Columns3 size={11} /> Kanban</em><em><Table2 size={11} /> Table</em></span>
                    <span className="ld-app-avatars"><i style={{ background: '#7c5cff' }}>J</i><i style={{ background: '#2f6fe4' }}>A</i><i style={{ background: '#15834a' }}>M</i></span>
                    <span className="ld-app-add"><Plus size={11} /> Add task</span>
                  </div>
                  <HeroBoard onMove={setMoved} />
                </div>
              </div>

              <div className="ld-pop ld-pop--qa">
                <div className="ld-pop-head"><ListChecks size={13} /> Acceptance criteria <em>3/4</em></div>
                <div className="ld-pop-row on"><span className="ld-box"><Check size={10} strokeWidth={3} /></span>Hero copy approved</div>
                <div className="ld-pop-row on"><span className="ld-box"><Check size={10} strokeWidth={3} /></span>Loads under 1s</div>
                <div className="ld-pop-row rev"><span className="ld-box" />Mobile spacing <b><RotateCcw size={9} /> Revision</b></div>
              </div>
              <div className="ld-pop ld-pop--toast" key={moved}><Bell size={13} /><span>{moved ? <>You moved <b>{moved}</b></> : 'Drag a card to another list'}</span></div>
            </div>
          </div>
        </section>

        {/* ── How it works: one panel, three illustrated steps ── */}
        <section id="how" className="ld-section">
          <div className="ld-wrap">
            <Reveal className="ld-head ld-head--center">
              <h2>From idea to done in three steps.</h2>
            </Reveal>
            <Reveal>
              <div className="ld-panel">
                <article className="ld-panel-col">
                  <div className="ld-illu">
                    <div className="ld-mini-form">
                      <label>Board name</label>
                      <div className="ld-mini-input">Website Redesign<span className="ld-caret" /></div>
                      <div className="ld-swatches"><i style={{ background: '#FF7A19' }} className="on" /><i style={{ background: '#0F6E61' }} /><i style={{ background: '#2f6fe4' }} /><i style={{ background: '#cf2f68' }} /></div>
                      <div className="ld-mini-lists"><span>To do</span><span>In progress</span><span>Done</span></div>
                    </div>
                  </div>
                  <h3>Create a board</h3>
                  <p>Name it, pick a colour and add your lists. Default priorities are ready to go.</p>
                </article>
                <article className="ld-panel-col">
                  <div className="ld-illu">
                    <div className="ld-mini-invite">
                      <div className="ld-mini-link"><Link2 size={12} /><span>meetasco.app/invite/7f3a…</span><b><Copy size={11} /> Copy</b></div>
                      <div className="ld-mini-people">
                        <span className="ld-avs"><i style={{ background: '#7c5cff' }}>J</i><i style={{ background: '#2f6fe4' }}>A</i><i style={{ background: '#15834a' }}>M</i><i className="more">+4</i></span>
                        <small>7 of 20 collaborators</small>
                      </div>
                      <div className="ld-mini-toggle"><span>Members can invite</span><i className="on" /></div>
                    </div>
                  </div>
                  <h3>Invite your team</h3>
                  <p>Share a link. Links are unlimited, and you decide who may create them.</p>
                </article>
                <article className="ld-panel-col">
                  <div className="ld-illu">
                    <div className="ld-mini-qa">
                      <div className="ld-mini-progress"><span>2 of 3 passed</span><div><i /></div></div>
                      <div className="ld-pop-row on"><span className="ld-box"><Check size={10} strokeWidth={3} /></span>Copy approved</div>
                      <div className="ld-pop-row on"><span className="ld-box"><Check size={10} strokeWidth={3} /></span>Links checked</div>
                      <div className="ld-pop-row"><span className="ld-box ld-tick" />Works on mobile</div>
                    </div>
                  </div>
                  <h3>Ship and check</h3>
                  <p>Move work across the board and let QA tick off the acceptance criteria.</p>
                </article>
              </div>
            </Reveal>
          </div>
        </section>

        {/* ── Scroll story: one card's trip from Backlog to Done ── */}
        <Story />

        {/* ── Row: calendar ── */}
        <section className="ld-section">
          <div className="ld-wrap ld-split ld-split--flip">
            <Reveal>
              <h2>Plan by date.</h2>
              <p className="ld-h2-sub">See what’s due across every board, in one calendar.</p>
              <ul className="ld-ticks">
                <li><Check size={15} /> Every board’s deadlines in one view</li>
                <li><Check size={15} /> Up next list on your home page</li>
                <li><Check size={15} /> Jump straight to the card</li>
              </ul>
            </Reveal>
            <Reveal delay={120}>
              <div className="ld-cal" aria-hidden="true">
                <div className="ld-cal-head"><strong>December</strong><span>Week view · <b>Month</b></span></div>
                <div className="ld-cal-grid">
                  {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <span key={`h${i}`} className="dow">{d}</span>)}
                  {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                    <span key={d} className={`day${d === 9 ? ' today' : ''}`}>{d}<em>{(CAL_DOTS[d] ?? []).map((c, j) => <i key={j} className={c} />)}</em></span>
                  ))}
                </div>
                <div className="ld-cal-next">
                  <div><i className="a" /> Homepage hero <span>Tomorrow</span></div>
                  <div><i className="b" /> Set up staging <span>Dec 14</span></div>
                </div>
              </div>
            </Reveal>
          </div>
        </section>

        {/* ── Feature list ── */}
        <section id="features" className="ld-section ld-section--alt">
          <div className="ld-wrap">
            <Reveal className="ld-head">
              <h2>Everything a small team needs.</h2>
            </Reveal>
            <div className="ld-flist">
              {FEATURES.map((f, i) => (
                <Reveal key={f.title} delay={i * 50}>
                  <article className="ld-fitem">
                    <span className="ld-feature-icon"><f.icon size={18} /></span>
                    <h3>{f.title}</h3>
                    <p>{f.text}</p>
                  </article>
                </Reveal>
              ))}
            </div>
          </div>
        </section>

        {/* ── Statement ── */}
        <section className="ld-section ld-statement">
          <div className="ld-wrap">
            <Reveal>
              <p>Busy boards make busy minds. meetasco keeps the work visible and the noise out, so your team can spend the day doing the work instead of chasing it.</p>
            </Reveal>
          </div>
        </section>

        {/* ── Pricing ── */}
        <section id="pricing" className="ld-section ld-section--alt">
          <div className="ld-wrap">
            <Reveal className="ld-head ld-head--center">
              <h2>Free to start. Pay only for room.</h2>
            </Reveal>
            <div className="ld-prices">
              <Reveal>
                <div className="ld-price">
                  <h3>Free</h3>
                  <p className="ld-amount">₱0</p>
                  <ul>
                    <li><Check size={15} /> Every feature</li>
                    <li><Check size={15} /> Unlimited boards and invite links</li>
                    <li><Check size={15} /> Up to 20 collaborators per board</li>
                  </ul>
                  <Link to="/login?mode=register" className="ld-btn ld-btn--secondary ld-btn--block">Create an account</Link>
                </div>
              </Reveal>
              <Reveal delay={100}>
                <div className="ld-price ld-price--pro">
                  <h3>Pro <span><Sparkles size={11} /> Most flexible</span></h3>
                  <p className="ld-amount">₱199<small> / 30 days</small></p>
                  <ul>
                    <li><Check size={15} /> Everything in Free</li>
                    <li><InfinityIcon size={15} /> Unlimited collaborators on boards you own</li>
                    <li><Check size={15} /> No auto-renew. Top up when you need it</li>
                  </ul>
                  <Link to="/login?mode=register" className="ld-btn ld-btn--primary ld-btn--block">Get started</Link>
                </div>
              </Reveal>
            </div>
          </div>
        </section>

        {/* ── FAQ ── */}
        <section id="faq" className="ld-section">
          <div className="ld-wrap ld-faq-wrap">
            <Reveal className="ld-head">
              <h2>Questions</h2>
            </Reveal>
            <div className="ld-faq">
              {FAQ.map((f, i) => {
                const open = openFaq === i;
                return (
                  <div key={f.q} className={`ld-faq-item${open ? ' is-open' : ''}`}>
                    <button onClick={() => setOpenFaq(open ? null : i)} aria-expanded={open}>
                      {f.q}<ChevronDown size={16} />
                    </button>
                    <div className="ld-faq-a" role="region"><p>{f.a}</p></div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* ── Final CTA ── */}
        <section className="ld-section ld-section--alt">
          <div className="ld-wrap">
            <Reveal>
              <div className="ld-cta">
                <h2>Bring your next project to meetasco<span className="ld-cta-dot">.</span></h2>
                <p>Set up a board in a minute. Invite your team when you’re ready.</p>
                <div className="ld-hero-cta">
                  <Link to="/login?mode=register" className="ld-btn ld-btn--primary ld-btn--lg"><Plus size={16} /> Create your first board</Link>
                  <Link to="/login" className="ld-btn ld-btn--secondary ld-btn--lg">Sign in</Link>
                </div>
              </div>
            </Reveal>
          </div>
        </section>
      </main>

      <footer className="ld-footer">
        <div className="ld-wrap ld-footer-grid">
          <div className="ld-footer-brand">
            <Logo />
            <p>One calm place for lists, cards, deadlines and QA checks.</p>
          </div>
          <nav aria-label="Product">
            <h4>Product</h4>
            <a href="#how">How it works</a><a href="#features">Features</a><a href="#qa">QA &amp; revisions</a><a href="#pricing">Pricing</a>
          </nav>
          <nav aria-label="Account">
            <h4>Account</h4>
            <Link to="/login">Sign in</Link><Link to="/login?mode=register">Create account</Link><a href="#faq">FAQ</a>
          </nav>
        </div>
        <div className="ld-wrap ld-footer-base"><small>© {YEAR} meetasco.</small><small>Payments by PayMongo</small></div>
      </footer>
    </div>
  );
}
