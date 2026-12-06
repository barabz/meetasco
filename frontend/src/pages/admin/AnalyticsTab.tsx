import { useEffect, useState } from 'react';
import { format, parseISO } from 'date-fns';
import api from '../../api/client';
import type { TabProps } from './shared';

interface Analytics {
  days: number;
  labels: string[];
  series: Record<'signups' | 'logins' | 'boards' | 'cards' | 'activity', number[]>;
  top_boards: { board_id: number; title: string; events: number }[];
  top_users: { user_id: number; name: string; events: number }[];
  active_last_7d: number;
}

const CHARTS: { key: keyof Analytics['series']; title: string }[] = [
  { key: 'activity', title: 'Board activity' },
  { key: 'logins', title: 'Sign-ins' },
  { key: 'signups', title: 'New users' },
  { key: 'boards', title: 'Boards created' },
  { key: 'cards', title: 'Cards created' },
];

/** Dependency-free bar chart. */
function BarChart({ values, labels }: { values: number[]; labels: string[] }) {
  const W = 320, H = 96, pad = 2;
  const max = Math.max(1, ...values);
  const bw = (W - pad * (values.length - 1)) / values.length;
  const [hover, setHover] = useState<number | null>(null);
  return (
    <div className="adm-chart-body">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Daily counts">
        <defs>
          <linearGradient id="admBarGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f0b27a" /><stop offset="100%" stopColor="#d97757" />
          </linearGradient>
        </defs>
        {values.map((v, i) => {
          const h = v === 0 ? 1 : Math.max(3, (v / max) * (H - 6));
          return (
            <rect key={i} x={i * (bw + pad)} y={H - h} width={bw} height={h} rx={1.5}
              className={`adm-bar${hover === i ? ' is-hover' : ''}${v === 0 ? ' is-zero' : ''}`}
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <title>{`${format(parseISO(labels[i]), 'MMM d')}: ${v}`}</title>
            </rect>
          );
        })}
      </svg>
      <div className="adm-chart-axis">
        <span>{format(parseISO(labels[0]), 'MMM d')}</span>
        <span>{hover !== null ? `${format(parseISO(labels[hover]), 'MMM d')}: ${values[hover]}` : `peak ${max}`}</span>
        <span>{format(parseISO(labels[labels.length - 1]), 'MMM d')}</span>
      </div>
    </div>
  );
}

export default function AnalyticsTab({ notify }: TabProps) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Analytics | null>(null);

  useEffect(() => {
    setData(null);
    api.get<Analytics>(`/api/admin/analytics?days=${days}`).then((r) => setData(r.data)).catch(() => notify('Could not load analytics', true));
  }, [days, notify]);

  return (
    <div className="admin-section">
      <div className="adm-toolbar">
        <div className="adm-pills" role="group" aria-label="Range">
          {[14, 30, 90].map((d) => <button key={d} className={`adm-pill${days === d ? ' is-on' : ''}`} onClick={() => setDays(d)}>{d} days</button>)}
        </div>
        {data && <span className="admin-muted adm-spacer-left">{data.active_last_7d} user{data.active_last_7d === 1 ? '' : 's'} signed in during the last 7 days</span>}
      </div>

      {!data ? <p className="admin-empty">Loading…</p> : (
        <>
          <div className="adm-charts">
            {CHARTS.map((c) => {
              const total = data.series[c.key].reduce((a, b) => a + b, 0);
              return (
                <section key={c.key} className="adm-chart">
                  <header><h3>{c.title}</h3><strong>{total}</strong></header>
                  <BarChart values={data.series[c.key]} labels={data.labels} />
                </section>
              );
            })}
          </div>

          <div className="adm-two-col">
            <section className="adm-chart">
              <header><h3>Most active boards</h3></header>
              {data.top_boards.length === 0 ? <p className="admin-muted">No activity in this range.</p> : (
                <ol className="adm-rank">{data.top_boards.map((b) => <li key={b.board_id}><span>{b.title}</span><strong>{b.events}</strong></li>)}</ol>
              )}
            </section>
            <section className="adm-chart">
              <header><h3>Most active people</h3></header>
              {data.top_users.length === 0 ? <p className="admin-muted">No activity in this range.</p> : (
                <ol className="adm-rank">{data.top_users.map((u) => <li key={u.user_id}><span>{u.name}</span><strong>{u.events}</strong></li>)}</ol>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
