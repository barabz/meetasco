import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LayoutGrid, CalendarClock, AlertTriangle, CheckCircle2, ArrowRight } from 'lucide-react';
import api from '../api/client';
import CountUp from './CountUp';
import { wallDate } from '../utils/dates';

interface DeadlineItem {
  card_id: number; title: string; deadline: string; board_id: number;
  board_title: string; board_color: string; list_title: string; is_completed: boolean;
}

const DAY = 86400000;
const startOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };

export default function HomeDashboard({ boardCount, ownCount }: { boardCount: number; ownCount: number }) {
  const navigate = useNavigate();
  const [items, setItems] = useState<DeadlineItem[] | null>(null);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => { api.get<DeadlineItem[]>('/api/deadlines').then((r) => setItems(r.data)).catch(() => setItems([])); }, []);

  const stats = useMemo(() => {
    const list = items ?? [];
    const today = startOfDay();
    const now = Date.now();
    const open = list.filter((i) => !i.is_completed);
    const overdue = open.filter((i) => wallDate(i.deadline).getTime() < now);
    const week = open.filter((i) => { const t = wallDate(i.deadline).getTime(); return t >= now && t < today + 7 * DAY; });
    const done = list.filter((i) => i.is_completed).length;
    const rate = list.length ? Math.round((done / list.length) * 100) : 0;
    // 14-day load: cards due each day from today
    const days = Array.from({ length: 14 }, (_, i) => {
      const s = today + i * DAY;
      const due = list.filter((x) => { const t = wallDate(x.deadline).getTime(); return t >= s && t < s + DAY; });
      return { date: new Date(s), open: due.filter((x) => !x.is_completed).length, done: due.filter((x) => x.is_completed).length };
    });
    const upcoming = [...open].sort((a, b) => +wallDate(a.deadline) - +wallDate(b.deadline)).slice(0, 5);
    return { overdue: overdue.length, week: week.length, rate, done, total: list.length, days, upcoming };
  }, [items]);

  const max = Math.max(1, ...stats.days.map((d) => d.open + d.done));
  const fmt = (d: Date) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const rel = (iso: string) => {
    const diff = Math.round((startOfDay(new Date(iso)) - startOfDay()) / DAY);
    return diff < 0 ? `${-diff}d late` : diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : `in ${diff}d`;
  };

  const kpis = [
    { icon: LayoutGrid, label: 'Boards', value: boardCount, chip: `${ownCount} yours`, tone: 'neutral' },
    { icon: CalendarClock, label: 'Due this week', value: stats.week, chip: 'next 7 days', tone: 'info' },
    { icon: AlertTriangle, label: 'Overdue', value: stats.overdue, chip: stats.overdue ? 'needs attention' : 'all clear', tone: stats.overdue ? 'bad' : 'good' },
    { icon: CheckCircle2, label: 'Completed', value: stats.rate, suffix: '%', chip: `${stats.done}/${stats.total} with deadlines`, tone: 'good' },
  ] as const;

  return (
    <div className="dash">
      <div className="kpi-grid">
        {kpis.map((k, i) => (
          <div key={k.label} className="kpi" style={{ animationDelay: `${i * 60}ms` }}>
            <span className="kpi-label"><k.icon size={15} /> {k.label}</span>
            <div className="kpi-row">
              <strong className="kpi-value">{items ? <CountUp value={k.value} suffix={'suffix' in k ? k.suffix : ''} /> : '–'}</strong>
              <span className={`chip chip--${k.tone}`}>{k.chip}</span>
            </div>
          </div>
        ))}
      </div>

      <div className="dash-grid">
        <section className="panel dash-chart">
          <header className="panel-head">
            <div>
              <h3>Deadline load</h3>
              <p className="panel-sub">Cards due over the next 14 days</p>
            </div>
            <div className="legend"><span><i className="lg-open" /> Open</span><span><i className="lg-done" /> Done</span></div>
          </header>
          <div className="bars" onMouseLeave={() => setHover(null)}>
            {stats.days.map((d, i) => (
              <div key={i} className={`bar-col${hover === i ? ' is-hover' : ''}`} onMouseEnter={() => setHover(i)}>
                <div className="bar-stack" style={{ height: `${((d.open + d.done) / max) * 100}%`, animationDelay: `${i * 35}ms` }}>
                  {d.done > 0 && <span className="bar-done" style={{ flexGrow: d.done }} />}
                  {d.open > 0 && <span className="bar-open" style={{ flexGrow: d.open }} />}
                </div>
                {hover === i && <div className="bar-tip">{fmt(d.date)} · {d.open} open{d.done ? `, ${d.done} done` : ''}</div>}
                <span className="bar-x">{i % 2 === 0 ? d.date.getDate() : ''}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="panel dash-upcoming">
          <header className="panel-head">
            <div><h3>Up next</h3><p className="panel-sub">Your nearest open deadlines</p></div>
            <button className="btn-ghost btn-sm" onClick={() => navigate('/calendar')}>Calendar <ArrowRight size={13} /></button>
          </header>
          {items && stats.upcoming.length === 0 && <p className="panel-empty">Nothing due. Enjoy the calm.</p>}
          <ul className="upnext">
            {stats.upcoming.map((u, i) => {
              const late = wallDate(u.deadline).getTime() < Date.now();
              return (
                <li key={u.card_id} style={{ animationDelay: `${120 + i * 50}ms` }}>
                  <button onClick={() => navigate(`/boards/${u.board_id}`, { state: { openCardId: u.card_id } })}>
                    <span className="upnext-dot" style={{ background: u.board_color }} />
                    <span className="upnext-main">
                      <strong>{u.title}</strong>
                      <small>{u.board_title} · {u.list_title}</small>
                    </span>
                    <span className={`chip ${late ? 'chip--bad' : 'chip--info'}`}>{rel(u.deadline)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </div>
  );
}
