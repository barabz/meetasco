import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, ClipboardList, CheckCircle2, Circle, AlertTriangle, CalendarDays } from 'lucide-react';
import { format, formatDistanceToNow } from 'date-fns';
import api from '../api/client';
import Layout from '../components/Layout';
import Loader from '../components/Loader';

interface Task {
  id: number; title: string; board_id: number; board_title: string; board_color: string; list: string;
  deadline: string | null; created_at: string; updated_at: string; is_completed: boolean;
  priority: { name: string; color: string } | null;
}
type Tab = 'open' | 'done' | 'overdue' | 'all';

const wall = (iso: string) => new Date(iso.replace(/(Z|[+-]\d{2}:?\d{2})$/, ''));

/** Every card you're assigned to, open and finished, across your boards. */
export default function TasksHistoryPage() {
  const navigate = useNavigate();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [tab, setTab] = useState<Tab>('open');
  const [q, setQ] = useState('');

  useEffect(() => { api.get<Task[]>('/api/me/tasks').then(({ data }) => setTasks(data)).catch(() => setTasks([])); }, []);

  const [now] = useState(() => Date.now());
  const isOverdue = (t: Task) => !t.is_completed && !!t.deadline && wall(t.deadline).getTime() < now;
  const counts = useMemo(() => {
    const all = tasks ?? [];
    return { open: all.filter((t) => !t.is_completed).length, done: all.filter((t) => t.is_completed).length, overdue: all.filter(isOverdue).length, all: all.length };
  }, [tasks]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (tasks ?? [])
      .filter((t) => tab === 'all' || (tab === 'open' ? !t.is_completed : tab === 'done' ? t.is_completed : isOverdue(t)))
      .filter((t) => !term || t.title.toLowerCase().includes(term) || t.board_title.toLowerCase().includes(term))
      .sort((a, b) => tab === 'open' || tab === 'overdue'
        ? (a.deadline ? wall(a.deadline).getTime() : Infinity) - (b.deadline ? wall(b.deadline).getTime() : Infinity)
        : wall(b.updated_at).getTime() - wall(a.updated_at).getTime());
  }, [tasks, tab, q]); // eslint-disable-line react-hooks/exhaustive-deps

  const TABS: { key: Tab; label: string }[] = [
    { key: 'open', label: 'Open' }, { key: 'overdue', label: 'Overdue' }, { key: 'done', label: 'Done' }, { key: 'all', label: 'All' },
  ];

  return (
    <Layout>
      <div className="st-page">
        <header className="st-head">
          <h1>Tasks history</h1>
          <p>Every card you’re assigned to, what’s still open and what you’ve finished.</p>
        </header>

        <div className="th-stats">
          <div className="th-stat"><b>{tasks ? counts.open : '–'}</b><span>Open</span></div>
          <div className="th-stat th-stat--bad"><b>{tasks ? counts.overdue : '–'}</b><span>Overdue</span></div>
          <div className="th-stat th-stat--ok"><b>{tasks ? counts.done : '–'}</b><span>Done</span></div>
          <div className="th-stat"><b>{tasks ? (counts.all ? Math.round((counts.done / counts.all) * 100) : 0) : '–'}%</b><span>Completion</span></div>
        </div>

        <div className="th-bar">
          <div className="afb-seg" role="tablist" aria-label="Show">
            {TABS.map((t) => (
              <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'on' : ''} onClick={() => setTab(t.key)}>
                {t.label}<i>{tasks ? counts[t.key] : 0}</i>
              </button>
            ))}
          </div>
          <label className="afb-search">
            <Search size={14} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tasks or boards…" aria-label="Search tasks" />
          </label>
        </div>

        {tasks === null ? <Loader label="Loading your tasks" /> : shown.length === 0 ? (
          <div className="st-card st-empty"><ClipboardList size={22} /><p>{tasks.length === 0 ? 'You’re not assigned to any cards yet.' : 'Nothing here.'}</p></div>
        ) : (
          <ul className="th-list">
            {shown.map((t) => {
              const late = isOverdue(t);
              return (
                <li key={t.id}>
                  <button className={`th-row${t.is_completed ? ' is-done' : ''}`} onClick={() => navigate(`/boards/${t.board_id}`, { state: { openCardId: t.id } })}>
                    {t.is_completed ? <CheckCircle2 size={17} className="th-ic th-ic--done" /> : late ? <AlertTriangle size={17} className="th-ic th-ic--late" /> : <Circle size={17} className="th-ic" />}
                    <span className="th-main">
                      <strong>{t.title}</strong>
                      <small><i style={{ background: t.board_color }} />{t.board_title} · {t.list}</small>
                    </span>
                    {t.priority && <span className="th-prio" style={{ color: t.priority.color }}>{t.priority.name}</span>}
                    <span className={`th-date${late ? ' late' : ''}`}>
                      {t.is_completed
                        ? <>Done {formatDistanceToNow(wall(t.updated_at), { addSuffix: true })}</>
                        : t.deadline ? <><CalendarDays size={13} /> {late ? 'Overdue · ' : ''}{format(wall(t.deadline), 'MMM d')}</> : <span className="th-none">No due date</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Layout>
  );
}
