import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Search, Check, CalendarDays, Clock, X } from 'lucide-react';
import api from '../api/client';
import Layout from '../components/Layout';
import Loader from '../components/Loader';

interface Person { id: number; full_name: string; avatar_color: string }
interface DeadlineItem {
  card_id: number;
  title: string;
  deadline: string;
  start_date: string | null;
  board_id: number;
  board_title: string;
  board_color: string;
  list_title: string;
  is_completed: boolean;
  priority: { name: string; color: string } | null;
  members: Person[];
}
type View = 'day' | 'week' | 'month';
interface Ev extends DeadlineItem { start: Date; end: Date; allDay: boolean }

const HOUR_H = 64;
const GMT = (() => { const m = -new Date().getTimezoneOffset(); const h = Math.trunc(m / 60), r = Math.abs(m % 60); return `GMT ${h >= 0 ? '+' : '−'}${String(Math.abs(h)).padStart(2, '0')}${r ? ':' + String(r).padStart(2, '0') : ''}`; })();                 // px per hour in the time grid
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const sod = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const mondayOf = (d: Date) => addDays(sod(d), -((d.getDay() + 6) % 7));
const fmtTime = (d: Date) => d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
const hourLabel = (h: number) => (h === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h - 12} PM`);

/** Deadlines are entered as wall-clock times; ignore any timezone tag the API adds. */
const wall = (iso: string) => new Date(iso.replace(/(Z|[+-]\d{2}:?\d{2})$/, ''));

/** A card becomes an event ending at its deadline; it starts at its start date (same day) or 1h earlier. */
function toEvent(d: DeadlineItem): Ev {
  const end = wall(d.deadline);
  const allDay = end.getHours() === 0 && end.getMinutes() === 0;
  let start = new Date(end.getTime() - 60 * 60 * 1000);
  if (d.start_date) {
    const s = wall(d.start_date);
    if (sameDay(s, end) && s < end && !(s.getHours() === 0 && s.getMinutes() === 0)) start = s;
  }
  if (start.getDate() !== end.getDate()) start = sod(end);
  return { ...d, start, end, allDay };
}

function Avatars({ people, max = 2 }: { people: Person[]; max?: number }) {
  if (!people.length) return null;
  return (
    <span className="cal-avs">
      {people.slice(0, max).map((p) => <i key={p.id} style={{ background: p.avatar_color }} title={p.full_name}>{p.full_name[0]?.toUpperCase()}</i>)}
      {people.length > max && <i className="more">+{people.length - max}</i>}
    </span>
  );
}

export default function CalendarPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<DeadlineItem[] | null>(null);
  const [view, setView] = useState<View>(() => (localStorage.getItem('taskboard_cal_view') as View) || 'week');
  const [cursor, setCursor] = useState(() => sod(new Date()));
  const [miniMonth, setMiniMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [q, setQ] = useState('');
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [showDone, setShowDone] = useState(true);
  const [now, setNow] = useState(() => new Date());
  const gridRef = useRef<HTMLDivElement>(null);

  useEffect(() => { api.get<DeadlineItem[]>('/api/deadlines').then((r) => setItems(r.data)).catch(() => setItems([])); }, []);
  useEffect(() => { localStorage.setItem('taskboard_cal_view', view); }, [view]);
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t); }, []);
  // open the time grid around the working day
  useEffect(() => { if (view !== 'month' && gridRef.current) gridRef.current.scrollTop = HOUR_H * 7.5; }, [view, items]);

  const boards = useMemo(() => {
    const m = new Map<number, { id: number; title: string; color: string; count: number }>();
    for (const d of items ?? []) {
      const b = m.get(d.board_id) ?? { id: d.board_id, title: d.board_title, color: d.board_color, count: 0 };
      b.count++; m.set(d.board_id, b);
    }
    return [...m.values()].sort((a, b) => a.title.localeCompare(b.title));
  }, [items]);

  const people = useMemo(() => {
    const m = new Map<number, Person>();
    for (const d of items ?? []) for (const p of d.members ?? []) m.set(p.id, p);
    return [...m.values()];
  }, [items]);

  const events = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (items ?? [])
      .filter((d) => !hidden.has(d.board_id) && (showDone || !d.is_completed)
        && (!term || d.title.toLowerCase().includes(term) || d.board_title.toLowerCase().includes(term)))
      .map(toEvent);
  }, [items, hidden, showDone, q]);

  const days = useMemo(() => {
    if (view === 'day') return [cursor];
    const m = mondayOf(cursor);
    return Array.from({ length: 7 }, (_, i) => addDays(m, i));
  }, [view, cursor]);

  const step = (dir: number) => {
    const next = view === 'month' ? new Date(cursor.getFullYear(), cursor.getMonth() + dir, 1) : addDays(cursor, dir * (view === 'week' ? 7 : 1));
    setCursor(next);
    setMiniMonth(new Date(next.getFullYear(), next.getMonth(), 1));
  };
  const goToday = () => { const t = sod(new Date()); setCursor(t); setMiniMonth(new Date(t.getFullYear(), t.getMonth(), 1)); };
  const pick = (d: Date) => { setCursor(d); if (view === 'month') setMiniMonth(new Date(d.getFullYear(), d.getMonth(), 1)); };
  const open = (e: Ev) => navigate(`/boards/${e.board_id}`, { state: { openCardId: e.card_id } });

  const title = view === 'month'
    ? `${MONTHS[cursor.getMonth()]} ${cursor.getFullYear()}`
    : view === 'day'
      ? cursor.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      : (() => { const a = days[0], b = days[6]; return a.getMonth() === b.getMonth() ? `${a.getDate()} – ${b.getDate()} ${MONTHS[a.getMonth()]}, ${a.getFullYear()}` : `${a.getDate()} ${MONTHS[a.getMonth()].slice(0, 3)} – ${b.getDate()} ${MONTHS[b.getMonth()].slice(0, 3)}, ${b.getFullYear()}`; })();

  // mini month grid (Mon-first)
  const miniDays = useMemo(() => {
    const start = mondayOf(miniMonth);
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [miniMonth]);
  const weekStart = mondayOf(cursor);
  const dueOn = (d: Date) => events.filter((e) => sameDay(e.end, d));

  const upcoming = useMemo(() => [...events].filter((e) => !e.is_completed && e.end >= now).sort((a, b) => +a.end - +b.end).slice(0, 4), [events, now]);

  return (
    <Layout>
      <div className="cal2">
        {/* ── Left panel ── */}
        <aside className="cal2-side">
          <button className="cal2-today" onClick={goToday}><CalendarDays size={15} /> Jump to today</button>

          <section className="cal2-mini">
            <header>
              <strong>{MONTHS[miniMonth.getMonth()]} {miniMonth.getFullYear()}</strong>
              <span>
                <button onClick={() => setMiniMonth(new Date(miniMonth.getFullYear(), miniMonth.getMonth() - 1, 1))} aria-label="Previous month"><ChevronLeft size={14} /></button>
                <button onClick={() => setMiniMonth(new Date(miniMonth.getFullYear(), miniMonth.getMonth() + 1, 1))} aria-label="Next month"><ChevronRight size={14} /></button>
              </span>
            </header>
            <div className="cal2-mini-grid">
              {DOW.map((d) => <span key={d} className="dow">{d[0]}</span>)}
              {miniDays.map((d, i) => {
                const inWeek = view === 'week' && d >= weekStart && d < addDays(weekStart, 7);
                const cls = [
                  'd',
                  d.getMonth() !== miniMonth.getMonth() ? 'out' : '',
                  inWeek ? 'wk' : '',
                  inWeek && d.getDay() === 1 ? 'wk-s' : '',
                  inWeek && d.getDay() === 0 ? 'wk-e' : '',
                  sameDay(d, cursor) ? 'sel' : '',
                  sameDay(d, now) ? 'now' : '',
                ].join(' ');
                return (
                  <button key={i} className={cls} onClick={() => pick(d)} aria-label={d.toDateString()}>
                    <span className="dn">{d.getDate()}</span>{dueOn(d).length > 0 && <i />}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="cal2-group">
            <header><strong>My boards</strong><small>{boards.length}</small></header>
            {boards.length === 0 && <p className="cal2-empty">No deadlines yet.</p>}
            {boards.map((b) => {
              const on = !hidden.has(b.id);
              return (
                <label key={b.id} className="cal2-check">
                  <span className="cal2-dot" style={{ background: b.color }} />
                  <span className="cal2-check-name">{b.title}</span>
                  <small>{b.count}</small>
                  <input type="checkbox" checked={on} onChange={() => setHidden((h) => { const n = new Set(h); if (n.has(b.id)) n.delete(b.id); else n.add(b.id); return n; })} />
                  <i className={`cal2-box${on ? ' on' : ''}`} style={on ? { background: b.color, borderColor: b.color } : undefined}>{on && <Check size={11} strokeWidth={3} />}</i>
                </label>
              );
            })}
            <label className="cal2-check cal2-check--muted">
              <span className="cal2-check-name">Show completed</span>
              <input type="checkbox" checked={showDone} onChange={() => setShowDone((v) => !v)} />
              <i className={`cal2-box${showDone ? ' on' : ''}`}>{showDone && <Check size={11} strokeWidth={3} />}</i>
            </label>
          </section>

          <section className="cal2-group cal2-next">
            <header><strong>Up next</strong></header>
            {upcoming.length === 0 && <p className="cal2-empty">Nothing due. Enjoy the calm.</p>}
            {upcoming.map((e) => (
              <button key={e.card_id} onClick={() => open(e)}>
                <span className="cal2-dot" style={{ background: e.board_color }} />
                <span><strong>{e.title}</strong><small>{e.end.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · {fmtTime(e.end)}</small></span>
              </button>
            ))}
          </section>
        </aside>

        {/* ── Main ── */}
        <section className="cal2-main">
          <header className="cal2-head">
            <div className="cal2-title">
              <h1>{title}</h1>
              <span className="cal2-nav">
                <button onClick={() => step(-1)} aria-label="Previous"><ChevronLeft size={16} /></button>
                <button onClick={() => step(1)} aria-label="Next"><ChevronRight size={16} /></button>
              </span>
            </div>
            <div className="cal2-seg" role="tablist" aria-label="Calendar view">
              {(['day', 'week', 'month'] as View[]).map((v) => (
                <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>{v[0].toUpperCase() + v.slice(1)}</button>
              ))}
            </div>
          </header>
          <div className="cal2-tools">
            <div className="cal2-search">
              <Search size={15} />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search cards or boards" aria-label="Search calendar" />
              {q && <button onClick={() => setQ('')} aria-label="Clear"><X size={13} /></button>}
            </div>
            <span className="cal2-people"><Avatars people={people} max={4} /></span>
          </div>

          {items === null ? <Loader label="Loading calendar" className="cal2-loading" /> : view === 'month' ? (
            <div className="cal2-month">
              {DOW.map((d) => <span key={d} className="dow">{d}</span>)}
              {Array.from({ length: 42 }, (_, i) => addDays(mondayOf(new Date(cursor.getFullYear(), cursor.getMonth(), 1)), i)).map((d, i) => {
                const list = dueOn(d);
                return (
                  <div key={i} className={`mday${d.getMonth() !== cursor.getMonth() ? ' out' : ''}${sameDay(d, now) ? ' now' : ''}`} onDoubleClick={() => { setCursor(d); setView('day'); }}>
                    <span className="mnum">{d.getDate()}</span>
                    {list.slice(0, 3).map((e) => (
                      <button key={e.card_id} className={`mchip${e.is_completed ? ' done' : ''}`} style={{ '--ec': e.board_color } as React.CSSProperties} onClick={() => open(e)} title={`${e.title} · ${e.board_title}`}>
                        <i />{!e.allDay && <time>{fmtTime(e.end).replace(':00', '')}</time>}<span>{e.title}</span>
                      </button>
                    ))}
                    {list.length > 3 && <button className="mmore" onClick={() => { setCursor(d); setView('day'); }}>+{list.length - 3} more</button>}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className={`cal2-week cal2-week--${view}`}>
              <div className="cal2-week-head" style={{ gridTemplateColumns: `64px repeat(${days.length}, 1fr)` }}>
                <span className="gmt">{GMT}</span>
                {days.map((d) => (
                  <span key={+d} className={`wd${sameDay(d, now) ? ' now' : ''}${sameDay(d, cursor) && view === 'week' ? ' sel' : ''}`} onClick={() => setCursor(d)}>
                    {DOW[(d.getDay() + 6) % 7]} <b>{d.getDate()}</b>
                  </span>
                ))}
              </div>
              {/* all-day / date-only deadlines */}
              <div className="cal2-allday" style={{ gridTemplateColumns: `64px repeat(${days.length}, 1fr)` }}>
                <span className="gmt">All day</span>
                {days.map((d) => (
                  <div key={+d} className="ad-cell">
                    {events.filter((e) => e.allDay && sameDay(e.end, d)).map((e) => (
                      <button key={e.card_id} className={`mchip${e.is_completed ? ' done' : ''}`} style={{ '--ec': e.board_color } as React.CSSProperties} onClick={() => open(e)} title={e.title}><i /><span>{e.title}</span></button>
                    ))}
                  </div>
                ))}
              </div>
              <div className="cal2-grid" ref={gridRef}>
                <div className="cal2-grid-inner" style={{ gridTemplateColumns: `64px repeat(${days.length}, 1fr)`, height: HOUR_H * 24 }}>
                  <div className="gutter">{Array.from({ length: 24 }, (_, h) => <span key={h} style={{ top: h * HOUR_H }}>{h ? hourLabel(h) : ''}</span>)}</div>
                  {days.map((d) => {
                    const list = events.filter((e) => !e.allDay && sameDay(e.end, d)).sort((a, b) => +a.start - +b.start);
                    // simple overlap lanes
                    const lanes: Ev[][] = [];
                    const lane = new Map<number, number>();
                    for (const e of list) {
                      let i = lanes.findIndex((l) => l[l.length - 1].end <= e.start);
                      if (i === -1) { lanes.push([e]); i = lanes.length - 1; } else lanes[i].push(e);
                      lane.set(e.card_id, i);
                    }
                    const n = Math.max(1, lanes.length);
                    return (
                      <div key={+d} className={`col${sameDay(d, now) ? ' now' : ''}`}>
                        {list.map((e) => {
                          const top = (e.start.getHours() + e.start.getMinutes() / 60) * HOUR_H;
                          const h = Math.max(44, ((+e.end - +e.start) / 3_600_000) * HOUR_H - 4);
                          const li = lane.get(e.card_id) ?? 0;
                          const overdue = !e.is_completed && e.end < now;
                          return (
                            <button key={e.card_id} className={`ev${e.is_completed ? ' done' : ''}${overdue ? ' late' : ''}`}
                              style={{ top: top + 2, height: h, left: `calc(${(li / n) * 100}% + 4px)`, width: `calc(${100 / n}% - 8px)`, '--ec': e.board_color } as React.CSSProperties}
                              onClick={() => open(e)} title={`${e.title} · ${e.board_title}`}>
                              <strong>{e.title}</strong>
                              <small><Clock size={10} /> {fmtTime(e.start)} – {fmtTime(e.end)}</small>
                              {h > 70 && <span className="ev-foot"><Avatars people={e.members} />{e.priority && <em style={{ '--pc': e.priority.color } as React.CSSProperties}>{e.priority.name}</em>}</span>}
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                  {days.some((d) => sameDay(d, now)) && (
                    <div className="nowline" style={{ top: (now.getHours() + now.getMinutes() / 60) * HOUR_H }}>
                      <span>{fmtTime(now)}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </Layout>
  );
}
