import { useState, useEffect } from 'react';
import { ChevronLeft, ChevronRight, Clock, AlertCircle, Calendar } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import api from '../api/client';
import Layout from '../components/Layout';

interface DeadlineItem {
  card_id: number;
  title: string;
  deadline: string;
  board_id: number;
  board_title: string;
  board_color: string;
  list_title: string;
  is_completed: boolean;
}

function getDaysInMonth(year: number, month: number) {
  return new Date(year, month + 1, 0).getDate();
}

function getFirstDayOfMonth(year: number, month: number) {
  return new Date(year, month, 1).getDay();
}

const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DAY_NAMES = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

function formatDeadline(iso: string) {
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    + ' · ' + d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
}

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export default function CalendarPage() {
  const navigate = useNavigate();
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth());
  const [deadlines, setDeadlines] = useState<DeadlineItem[]>([]);
  const [selected, setSelected] = useState<number | null>(null);

  useEffect(() => {
    api.get('/api/deadlines').then(({ data }) => setDeadlines(data));
  }, []);

  const prevMonth = () => {
    if (month === 0) { setMonth(11); setYear((y) => y - 1); }
    else setMonth((m) => m - 1);
    setSelected(null);
  };

  const nextMonth = () => {
    if (month === 11) { setMonth(0); setYear((y) => y + 1); }
    else setMonth((m) => m + 1);
    setSelected(null);
  };

  const daysInMonth = getDaysInMonth(year, month);
  const firstDay = getFirstDayOfMonth(year, month);

  const deadlinesByDay: Record<number, DeadlineItem[]> = {};
  deadlines.forEach((d) => {
    const date = new Date(d.deadline);
    if (date.getFullYear() === year && date.getMonth() === month) {
      const day = date.getDate();
      if (!deadlinesByDay[day]) deadlinesByDay[day] = [];
      deadlinesByDay[day].push(d);
    }
  });

  const isToday = (day: number) =>
    day === today.getDate() && month === today.getMonth() && year === today.getFullYear();

  // Right panel: group all deadlines (not just current month) into sections
  const todayStart = startOfDay(today);
  const tomorrowStart = new Date(todayStart.getTime() + 86400000);
  const weekEnd = new Date(todayStart.getTime() + 7 * 86400000);

  const pending = deadlines.filter((d) => !d.is_completed);
  const overdue = pending.filter((d) => new Date(d.deadline) < today);
  const dueToday = pending.filter((d) => {
    const dd = new Date(d.deadline);
    return dd >= todayStart && dd < tomorrowStart;
  });
  const upcoming = pending.filter((d) => {
    const dd = new Date(d.deadline);
    return dd >= tomorrowStart && dd < weekEnd;
  });
  const later = pending.filter((d) => new Date(d.deadline) >= weekEnd);

  const handleCardClick = (item: DeadlineItem) => {
    navigate(`/boards/${item.board_id}`, { state: { openCardId: item.card_id } });
  };

  const selectedItems = selected ? (deadlinesByDay[selected] ?? []) : [];

  return (
    <Layout>
      <div className="calendar-page">
        <div className="calendar-header">
          <h1 className="calendar-title">Calendar</h1>
          <p className="calendar-subtitle">Card deadlines across all boards</p>
        </div>

        <div className="calendar-layout">
          {/* ── Left: calendar grid ── */}
          <div className="calendar-container">
            {/* Month nav */}
            <div className="cal-nav">
              <button className="cal-nav-btn" onClick={prevMonth}><ChevronLeft size={18} /></button>
              <span className="cal-month-label">{MONTH_NAMES[month]} {year}</span>
              <button className="cal-nav-btn" onClick={nextMonth}><ChevronRight size={18} /></button>
            </div>

            {/* Day headers */}
            <div className="cal-grid">
              {DAY_NAMES.map((d) => (
                <div key={d} className="cal-day-name">{d}</div>
              ))}

              {Array.from({ length: firstDay }).map((_, i) => (
                <div key={`empty-${i}`} className="cal-cell cal-cell--empty" />
              ))}

              {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => {
                const items = deadlinesByDay[day] ?? [];
                const hasOverdue = items.some((d) => !d.is_completed && new Date(d.deadline) < today);
                return (
                  <div
                    key={day}
                    className={[
                      'cal-cell',
                      isToday(day) ? 'cal-cell--today' : '',
                      selected === day ? 'cal-cell--selected' : '',
                      items.length ? 'cal-cell--has-events' : '',
                    ].join(' ')}
                    onClick={() => setSelected(selected === day ? null : day)}
                  >
                    <span className={`cal-day-num${hasOverdue ? ' cal-day-overdue' : ''}`}>{day}</span>
                    <div className="cal-dots">
                      {items.slice(0, 3).map((item) => (
                        <span key={item.card_id} className="cal-dot" style={{ background: item.board_color }} />
                      ))}
                      {items.length > 3 && <span className="cal-dot-more">+{items.length - 3}</span>}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Selected day panel */}
            {selected && (
              <div className="cal-day-panel">
                <h3 className="cal-day-panel-title">
                  {MONTH_NAMES[month]} {selected}, {year}
                  <span className="cal-day-panel-count">{selectedItems.length} deadline{selectedItems.length !== 1 ? 's' : ''}</span>
                </h3>
                {selectedItems.length === 0 ? (
                  <p className="cal-day-panel-empty">No deadlines this day.</p>
                ) : (
                  <div className="cal-day-items">
                    {selectedItems.map((item) => (
                      <div
                        key={item.card_id}
                        className={`cal-day-item${item.is_completed ? ' cal-day-item--done' : ''}`}
                        onClick={() => handleCardClick(item)}
                      >
                        <span className="cal-day-item-dot" style={{ background: item.board_color }} />
                        <div className="cal-day-item-info">
                          <span className="cal-day-item-title">{item.title}</span>
                          <span className="cal-day-item-meta">{item.board_title} · {item.list_title}</span>
                        </div>
                        {item.is_completed && <span className="cal-day-item-badge">Done</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* ── Right: upcoming deadlines panel ── */}
          <aside className="cal-sidebar">
            <div className="cal-sidebar-header">
              <Calendar size={16} />
              <span>Upcoming Deadlines</span>
            </div>

            {pending.length === 0 ? (
              <p className="cal-sidebar-empty">No pending deadlines.</p>
            ) : (
              <div className="cal-sidebar-sections">

                {overdue.length > 0 && (
                  <div className="cal-sidebar-section">
                    <div className="cal-sidebar-section-label cal-sidebar-section-label--overdue">
                      <AlertCircle size={12} /> Overdue
                    </div>
                    {overdue.sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime()).map((item) => (
                      <DeadlineCard key={item.card_id} item={item} onClick={handleCardClick} overdue />
                    ))}
                  </div>
                )}

                {dueToday.length > 0 && (
                  <div className="cal-sidebar-section">
                    <div className="cal-sidebar-section-label cal-sidebar-section-label--today">
                      <Clock size={12} /> Today
                    </div>
                    {dueToday.sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime()).map((item) => (
                      <DeadlineCard key={item.card_id} item={item} onClick={handleCardClick} />
                    ))}
                  </div>
                )}

                {upcoming.length > 0 && (
                  <div className="cal-sidebar-section">
                    <div className="cal-sidebar-section-label">
                      <Clock size={12} /> Next 7 days
                    </div>
                    {upcoming.sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime()).map((item) => (
                      <DeadlineCard key={item.card_id} item={item} onClick={handleCardClick} />
                    ))}
                  </div>
                )}

                {later.length > 0 && (
                  <div className="cal-sidebar-section">
                    <div className="cal-sidebar-section-label">
                      <Calendar size={12} /> Later
                    </div>
                    {later.sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime()).map((item) => (
                      <DeadlineCard key={item.card_id} item={item} onClick={handleCardClick} />
                    ))}
                  </div>
                )}
              </div>
            )}
          </aside>
        </div>
      </div>
    </Layout>
  );
}

function DeadlineCard({ item, onClick, overdue }: { item: DeadlineItem; onClick: (item: DeadlineItem) => void; overdue?: boolean }) {
  const d = new Date(item.deadline);
  const dateStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const timeStr = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

  return (
    <button
      className={`cal-deadline-card${overdue ? ' cal-deadline-card--overdue' : ''}`}
      onClick={() => onClick(item)}
    >
      <div className="cal-deadline-accent" style={{ background: item.board_color }} />
      <div className="cal-deadline-body">
        <span className="cal-deadline-title">{item.title}</span>
        <span className="cal-deadline-meta">{item.board_title} · {item.list_title}</span>
        <span className={`cal-deadline-time${overdue ? ' cal-deadline-time--overdue' : ''}`}>
          {dateStr} at {timeStr}
        </span>
      </div>
    </button>
  );
}
