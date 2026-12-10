import { useNavigate } from 'react-router-dom';
import { Users, Activity, CheckCircle2, LayoutGrid, Wallet, HardDrive, Inbox, AlertTriangle, Infinity as InfinityIcon, RefreshCw, ShieldAlert, Clock } from 'lucide-react';
import { formatDistanceToNow, parseISO } from 'date-fns';
import { type AdminBoard, QuotaBar } from './shared';
import { AreaChart, Donut, HBars, Kpi, Panel, RangePills, StackBar } from './charts';
import { bytes, useInsights, compact } from './insightsData';

interface Props {
  canEdit: boolean;
  boardsAtLimit: AdminBoard[];
  onGrantPro: (ownerId: number, name: string) => void;
}

const ago = (iso: string) => formatDistanceToNow(parseISO(iso), { addSuffix: true });
const actionLabel = (a: string) => a.replace(/[._]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export default function OverviewTab({ canEdit, boardsAtLimit, onGrantPro }: Props) {
  const navigate = useNavigate();
  const { data: d, days, setDays, error, refresh } = useInsights();

  if (error) return <p className="admin-empty">Couldn’t load insights. <button className="btn-ghost btn-sm" onClick={refresh}>Try again</button></p>;
  if (!d) return <div className="ins-skeleton">{Array.from({ length: 6 }, (_, i) => <span key={i} />)}</div>;

  const s = d.series, t = d.totals, p = d.prev;
  return (
    <div className="ins">
      <div className="ins-toolbar">
        <RangePills days={days} setDays={setDays} />
        <span className="ins-toolbar-note">Compared with the previous {days} days</span>
        <button className="btn-ghost btn-sm" onClick={refresh}><RefreshCw size={13} /> Refresh</button>
      </div>

      {d.requests.pending > 0 && (
        <button className="adm-alert" onClick={() => navigate('/admin/requests')}>
          <Inbox size={16} />
          <span><strong>{d.requests.pending} collaborator-limit request{d.requests.pending === 1 ? '' : 's'}</strong> waiting for review</span>
          <em>Review →</em>
        </button>
      )}

      <div className="ins-kpis">
        <Kpi icon={<Users size={14} />} label="Users" value={d.users.total} sub={`${d.users.new_in_range} new · ${d.users.active_7d} active this week`} cur={t.signups} prev={p.signups} series={d.users.cumulative} />
        <Kpi icon={<Activity size={14} />} label="Board activity" value={compact(t.activity)} sub="events in range" cur={t.activity} prev={p.activity} series={s.activity} />
        <Kpi icon={<CheckCircle2 size={14} />} label="Cards completed" value={t.completed} sub={`${d.cards.completion_rate}% of all cards done`} cur={t.completed} prev={p.completed} series={s.completed} />
        <Kpi icon={<LayoutGrid size={14} />} label="Boards" value={d.boards.live} sub={`${t.boards} new · ${d.boards.archived} archived`} cur={t.boards} prev={p.boards} series={s.boards} />
        <Kpi icon={<Wallet size={14} />} label="Revenue" value={`₱${compact(t.revenue)}`} sub={`${d.users.pro} Pro · ₱${compact(d.payments.revenue_total)} all-time`} cur={t.revenue} prev={p.revenue} series={s.revenue} />
        <Kpi icon={<HardDrive size={14} />} label="Storage" value={bytes(d.storage.total_bytes)} sub={`${d.storage.files} files`} cur={t.uploads} prev={p.uploads} series={s.uploads} />
      </div>

      <div className="ins-grid ins-grid--2-1">
        <Panel title="Workspace activity" sub="Board events, cards created and cards completed per day">
          <AreaChart labels={d.labels} series={[
            { name: 'Activity', values: s.activity },
            { name: 'Cards created', values: s.cards },
            { name: 'Completed', values: s.completed, dashed: true },
          ]} />
        </Panel>
        <Panel title="Cards right now" sub={`${d.cards.total} live cards`}>
          <Donut center={`${d.cards.completion_rate}%`} sub="done" items={[
            { name: 'Open', value: d.cards.open - d.cards.overdue, color: 'var(--ch-2)' },
            { name: 'Overdue', value: d.cards.overdue, color: 'var(--ch-red)' },
            { name: 'Completed', value: d.cards.completed, color: 'var(--ch-3)' },
          ]} />
          <div className="ins-mini-stats">
            <span><Clock size={12} /> {d.cards.due_week} due this week</span>
            <span><AlertTriangle size={12} /> {d.cards.unassigned} unassigned</span>
          </div>
        </Panel>
      </div>

      <div className="ins-grid ins-grid--3">
        <Panel title="Where the work sits" sub="Live cards by list stage">
          <StackBar items={d.cards.by_stage.map((x, i) => ({ name: x.name, value: x.count, color: ['var(--ch-6)', 'var(--ch-2)', 'var(--ch-1)', 'var(--ch-4)', 'var(--ch-3)'][i] }))} />
          <div className="ins-sep" />
          <HBars items={d.cards.by_priority.map((x) => ({ label: x.name, value: x.count, color: x.color }))} />
        </Panel>
        <Panel title="Plans" sub={`${d.payments.conversion}% of users on Pro`}>
          <Donut size={130} sub="users" items={[
            { name: 'Free', value: Math.max(0, d.users.total - d.users.pro - d.users.admins), color: 'var(--ch-6)' },
            { name: 'Pro', value: d.users.pro, color: 'var(--ch-1)' },
            { name: 'Admins', value: d.users.admins, color: 'var(--ch-4)' },
          ]} />
        </Panel>
        <Panel title="Most active boards" sub="Events in range" action={<button className="btn-ghost btn-xs" onClick={() => navigate('/admin/boards')}>All boards</button>}>
          <HBars items={d.boards.top.map((b) => ({ key: b.board_id, label: <><i className="ins-dot" style={{ background: b.color }} />{b.title}</>, value: b.events, sub: `${b.cards} cards · ${b.members} members · ${b.done_pct}% done` }))} empty="No board activity yet." />
        </Panel>
      </div>

      <div className="ins-grid ins-grid--2">
        <Panel title="Recent admin & security events" action={<button className="btn-ghost btn-xs" onClick={() => navigate('/admin/audit')}>Audit log</button>}>
          {d.security.recent.length === 0 ? <p className="ins-empty">No events in this range.</p> : (
            <ul className="ins-feed">
              {d.security.recent.map((e, i) => (
                <li key={i} className={/failed|blocked|deleted/.test(e.action) ? 'bad' : ''}>
                  <span className="ins-feed-dot">{/failed|blocked/.test(e.action) ? <ShieldAlert size={12} /> : <Activity size={12} />}</span>
                  <span className="ins-feed-main"><b>{actionLabel(e.action)}</b><small>{e.actor ? `@${e.actor}` : 'system'} · {ago(e.at)}</small></span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="Boards at their collaborator limit" sub="Owners can’t add anyone else until they go Pro or you raise the limit.">
          {boardsAtLimit.length === 0 ? <p className="ins-empty">No boards are at their limit. {d.boards.near_limit > 0 && `${d.boards.near_limit} are close.`}</p> : (
            <div className="admin-list">
              {boardsAtLimit.map((b) => (
                <div key={b.id} className="admin-list-row">
                  <span className="admin-dot" style={{ background: b.color }} />
                  <div className="admin-list-main"><strong>{b.title}</strong><small>Owner: {b.owner.full_name} (@{b.owner.username})</small></div>
                  <QuotaBar used={b.collaborators} limit={b.collaborator_limit} />
                  {canEdit && <button className="btn-primary btn-sm" onClick={() => onGrantPro(b.owner.id, b.owner.full_name)}><InfinityIcon size={14} /> Give 30 days Pro</button>}
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
