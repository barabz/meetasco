import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight, Columns3, ListChecks, CalendarDays, ShieldCheck, Zap, Images, Check, RotateCcw,
  Plus, Moon, Sun, ChevronDown, Infinity as InfinityIcon, Table2, Link2, Copy, Bell, Home, Users,
  FileText, Flag, Paperclip, MessageSquare, Sparkles,
} from 'lucide-react';
import Logo from '../components/Logo';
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

const YEAR = new Date().getFullYear();

const CAPABILITIES = [
  { icon: Columns3, label: 'Kanban' }, { icon: Table2, label: 'Table view' }, { icon: CalendarDays, label: 'Calendar' },
  { icon: ListChecks, label: 'QA checklists' }, { icon: RotateCcw, label: 'Revisions' }, { icon: Zap, label: 'Live updates' },
  { icon: ShieldCheck, label: 'Roles & permissions' }, { icon: Images, label: 'Files & media' }, { icon: FileText, label: 'Word & PDF export' },
];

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
            <a href="#qa" className="ld-news"><span>New</span> QA revisions with Word &amp; PDF export <ArrowRight size={13} /></a>
            <h1>Plan the work.<br /><span>Move it forward.</span></h1>
            <p className="ld-lead">One calm place for lists, cards, deadlines and QA checks, so everyone knows what’s next and what’s done.</p>
            <div className="ld-hero-cta">
              <a href="#how" className="ld-btn ld-btn--secondary ld-btn--lg">How it works</a>
              <Link to="/login?mode=register" className="ld-btn ld-btn--primary ld-btn--lg">Start for free <ArrowRight size={16} /></Link>
            </div>
            <p className="ld-meta"><span>Free for up to 20 collaborators</span><i /><span>No card needed</span><i /><span>Works in your browser</span></p>
          </div>

          {/* Product showcase on a painted backdrop */}
          <div className="ld-wrap ld-stage-wrap">
            <div className="ld-stage" aria-hidden="true">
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
                  <div className="ld-board ld-board--4">
                    <div className="ld-col">
                      <div className="ld-col-head"><b className="c1" />Backlog <em>2</em></div>
                      <div className="ld-card"><span className="ld-chip ld-chip--pink">Design</span><strong>Moodboard for refresh</strong><div className="ld-bar"><i style={{ width: '0%' }} /></div><small>Dec 18</small></div>
                      <div className="ld-card"><strong>Write release notes</strong><div className="ld-bar"><i style={{ width: '30%' }} /></div><small>Dec 20</small></div>
                    </div>
                    <div className="ld-col">
                      <div className="ld-col-head"><b className="c2" />To do <em>1</em></div>
                      <div className="ld-card"><span className="ld-chip ld-chip--amber">Backend</span><strong>Set up staging</strong><div className="ld-bar"><i style={{ width: '25%' }} /></div><small>Dec 14</small></div>
                    </div>
                    <div className="ld-col">
                      <div className="ld-col-head"><b className="c4" />In progress <em>1</em></div>
                      <div className="ld-card ld-card--moving"><span className="ld-chip ld-chip--blue">Frontend</span><strong>Homepage hero</strong><div className="ld-bar"><i className="ld-bar-fill" /></div><small>Tomorrow</small></div>
                      <div className="ld-slot" />
                    </div>
                    <div className="ld-col">
                      <div className="ld-col-head"><b className="c3" />Done <em>1</em></div>
                      <div className="ld-card ld-card--done"><strong>Kick-off &amp; brief</strong><div className="ld-bar"><i style={{ width: '100%' }} /></div><small>Completed</small></div>
                      <div className="ld-landing" />
                    </div>
                  </div>
                </div>
              </div>

              <div className="ld-pop ld-pop--qa">
                <div className="ld-pop-head"><ListChecks size={13} /> Acceptance criteria <em>3/4</em></div>
                <div className="ld-pop-row on"><span className="ld-box"><Check size={10} strokeWidth={3} /></span>Hero copy approved</div>
                <div className="ld-pop-row on"><span className="ld-box"><Check size={10} strokeWidth={3} /></span>Loads under 1s</div>
                <div className="ld-pop-row rev"><span className="ld-box" />Mobile spacing <b><RotateCcw size={9} /> Revision</b></div>
              </div>
              <div className="ld-pop ld-pop--toast"><Bell size={13} /><span><b>Jane</b> moved <b>Homepage hero</b> to Done</span></div>
            </div>
          </div>
        </section>

        {/* ── Capability strip ── */}
        <section className="ld-strip" aria-label="What’s included">
          <div className="ld-wrap">
            <p>Everything a small team needs, in one board</p>
            <ul>{CAPABILITIES.map((c) => <li key={c.label}><c.icon size={15} /> {c.label}</li>)}</ul>
          </div>
        </section>

        {/* ── How it works: one panel, three illustrated steps ── */}
        <section id="how" className="ld-section">
          <div className="ld-wrap">
            <Reveal className="ld-head ld-head--center">
              <h2>From idea to done, <span>in three steps.</span></h2>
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
                  <ul className="ld-checks"><li><Check size={14} /> Unlimited boards</li><li><Check size={14} /> Labels and priorities</li><li><Check size={14} /> Kanban or table</li></ul>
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
                  <ul className="ld-checks"><li><Check size={14} /> Unlimited invite links</li><li><Check size={14} /> Owner, admin and member roles</li><li><Check size={14} /> Changes show up live</li></ul>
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
                  <ul className="ld-checks"><li><Check size={14} /> Checklists in the description</li><li><Check size={14} /> Revisions with history</li><li><Check size={14} /> Progress on every card</li></ul>
                </article>
              </div>
            </Reveal>
          </div>
        </section>

        {/* ── Row: card detail ── */}
        <section className="ld-section ld-section--alt">
          <div className="ld-wrap ld-split">
            <Reveal>
              <h2>Every card, at a glance.<br /><span>Labels, priority, due date, checks and people, without opening it.</span></h2>
              <ul className="ld-ticks">
                <li><Check size={15} /> Overdue and due-today dates stand out</li>
                <li><Check size={15} /> Progress counts every checkbox</li>
                <li><Check size={15} /> Filter by person, label, priority or date</li>
              </ul>
            </Reveal>
            <Reveal delay={120}>
              <div className="ld-cards-fan" aria-hidden="true">
                <div className="ld-bigcard back"><strong>Set up staging</strong><small>Backlog</small></div>
                <div className="ld-bigcard mid"><strong>Write release notes</strong><small>To do</small></div>
                <div className="ld-bigcard front">
                  <div className="ld-bigcard-top"><span className="ld-chip ld-chip--pink"><Flag size={9} /> High</span><span className="ld-chip ld-chip--blue">Frontend</span></div>
                  <strong>Homepage hero</strong>
                  <p>New headline, product shot and two calls to action.</p>
                  <div className="ld-bar"><i style={{ width: '66%' }} /></div>
                  <div className="ld-bigcard-foot"><span>66% complete</span><span className="ld-due"><CalendarDays size={11} /> Tomorrow</span><span><Paperclip size={11} /> 3</span><span><MessageSquare size={11} /> 5</span><span className="ld-avs sm"><i style={{ background: '#7c5cff' }}>J</i><i style={{ background: '#2f6fe4' }}>A</i></span></div>
                </div>
              </div>
            </Reveal>
          </div>
        </section>

        {/* ── QA band (deep pine) ── */}
        <section id="qa" className="ld-section ld-section--pine" aria-label="Built for QA">
          <div className="ld-wrap ld-split">
            <Reveal>
              <h2>Review work without the back-and-forth.</h2>
              <p className="ld-lead">Write acceptance criteria as a checklist in the card. QA ticks what passes and opens a revision on what doesn’t, with its own notes and checks. Export the history to Word or PDF when you need a record.</p>
              <ul className="ld-ticks">
                <li><Check size={15} /> Type <kbd>[]</kbd> + space to add a checkbox</li>
                <li><Check size={15} /> Red badge until every revision check passes</li>
                <li><Check size={15} /> One-click export to Word or PDF</li>
              </ul>
            </Reveal>
            <Reveal delay={120}>
              <div className="ld-qa" aria-hidden="true">
                <div className="ld-qa-head"><span>Acceptance criteria</span><em>2/4 checked</em></div>
                <div className="ld-qa-bar"><i /></div>
                <div className="ld-qa-row is-on"><span className="ld-box"><Check size={11} strokeWidth={3} /></span>Queries are optimised</div>
                <div className="ld-qa-row is-rev"><span className="ld-box" />Duplicate requests removed <b><RotateCcw size={10} /> Revision</b></div>
                <div className="ld-qa-sub"><span className="ld-box ld-box--sm ld-tick" />Reuse the cached board list</div>
                <div className="ld-qa-row is-on"><span className="ld-box"><Check size={11} strokeWidth={3} /></span>Pages load faster</div>
                <div className="ld-qa-row"><span className="ld-box" />No untyped data</div>
                <div className="ld-qa-export"><FileText size={13} /> Export <span>Word</span><span>PDF</span></div>
              </div>
            </Reveal>
          </div>
        </section>

        {/* ── Row: calendar ── */}
        <section className="ld-section">
          <div className="ld-wrap ld-split ld-split--flip">
            <Reveal>
              <h2>Plan by date.<br /><span>See what’s due across every board, in one calendar.</span></h2>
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
              <h2>Everything a small team needs.<br /><span>Nothing it doesn’t.</span></h2>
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
              <p>Busy boards make busy minds. <span>meetasco keeps the work visible and the noise out, so your team can spend the day doing the work instead of chasing it.</span></p>
            </Reveal>
          </div>
        </section>

        {/* ── Pricing ── */}
        <section id="pricing" className="ld-section ld-section--alt">
          <div className="ld-wrap">
            <Reveal className="ld-head ld-head--center">
              <h2>Free to start. <span>Pay only for room.</span></h2>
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
                  <Link to="/login?mode=register" className="ld-btn ld-btn--primary ld-btn--block">Get started <ArrowRight size={15} /></Link>
                </div>
              </Reveal>
            </div>
          </div>
        </section>

        {/* ── FAQ ── */}
        <section id="faq" className="ld-section">
          <div className="ld-wrap ld-faq-wrap">
            <Reveal className="ld-head">
              <h2>Questions, <span>answered.</span></h2>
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
