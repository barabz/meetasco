/* Insight headers for each admin page (charts above the existing tables/forms). */
import { Users, UserCheck, UserPlus, Sparkles, UserX, Moon, Inbox, CheckCircle2, XCircle, Percent, Timer, LayoutGrid, Archive, UsersRound,
  Layers, AlertTriangle, Snowflake, HardDrive, FileText, Upload, User, Activity, ShieldAlert, LogIn, Wrench, Wallet, CreditCard, Server, Lock, Flame } from 'lucide-react';
import { formatDistanceToNow, parseISO } from 'date-fns';
import { AreaChart, Bars, Donut, HBars, Heatmap, Kpi, Panel, RangePills, StackBar } from './charts';
import { bytes, compact, useInsights, type Insights } from './insightsData';

const hourName = (h: number | null) => (h === null ? '—' : h === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h - 12} PM`);
const groupName = (g: string) => ({ card: 'Cards', list: 'Lists', comment: 'Comments', attachment: 'Files', member: 'Members', invite: 'Invites', board: 'Boards',
  checklist: 'Checklists', priority: 'Priorities', permissions: 'Permissions', login: 'Sign-ins', user: 'Users', settings: 'Settings', limit: 'Limit requests',
  billing: 'Billing', broadcast: 'Broadcasts', export: 'Exports' } as Record<string, string>)[g] ?? g;

function Shell({ children, d, days, setDays }: { children: (d: Insights) => React.ReactNode; d: Insights | null; days: number; setDays: (n: number) => void }) {
  return (
    <div className="ins ins--header">
      <div className="ins-toolbar"><RangePills days={days} setDays={setDays} /><span className="ins-toolbar-note">Charts cover the last {days} days</span></div>
      {d ? children(d) : <div className="ins-skeleton ins-skeleton--short">{Array.from({ length: 4 }, (_, i) => <span key={i} />)}</div>}
    </div>
  );
}

export function UsersInsights() {
  const { data, days, setDays } = useInsights();
  return (
    <Shell d={data} days={days} setDays={setDays}>{(d) => (
      <>
        <div className="ins-kpis">
          <Kpi icon={<Users size={14} />} label="Total users" value={d.users.total} sub={`${d.users.active} active`} series={d.users.cumulative} />
          <Kpi icon={<UserCheck size={14} />} label="Active (30 days)" value={d.users.active_30d} sub={`${d.users.active_7d} in the last 7 days`} />
          <Kpi icon={<UserPlus size={14} />} label="New sign-ups" value={d.users.new_in_range} cur={d.totals.signups} prev={d.prev.signups} series={d.series.signups} />
          <Kpi icon={<Sparkles size={14} />} label="On Pro" value={d.users.pro} sub={`${d.payments.conversion}% conversion`} />
          <Kpi icon={<UserX size={14} />} label="Suspended" value={d.users.suspended} tone={d.users.suspended ? 'warn' : undefined} sub="can’t sign in" />
          <Kpi icon={<Moon size={14} />} label="Never signed in" value={d.users.never_logged_in} sub={`${d.users.custom_limit} with custom limits`} />
        </div>
        <div className="ins-grid ins-grid--2-1">
          <Panel title="User growth" sub="Total accounts and daily sign-ins">
            <AreaChart height={200} labels={d.labels} series={[{ name: 'Total users', values: d.users.cumulative }, { name: 'Sign-ins', values: d.series.logins, dashed: true }]} />
          </Panel>
          <Panel title="Roles & plans">
            <Donut size={130} sub="accounts" items={[
              { name: 'Free', value: Math.max(0, d.users.total - d.users.pro - d.users.admins - d.users.support), color: 'var(--ch-6)' },
              { name: 'Pro', value: d.users.pro, color: 'var(--ch-1)' },
              { name: 'Support', value: d.users.support, color: 'var(--ch-2)' },
              { name: 'Admins', value: d.users.admins, color: 'var(--ch-4)' },
            ]} />
          </Panel>
        </div>
        <div className="ins-grid ins-grid--2">
          <Panel title="Most active people" sub="Board events in range">
            <HBars items={d.users.top.map((u) => ({ key: u.user_id, label: u.name, value: u.events }))} empty="No activity yet." />
          </Panel>
          <Panel title="Newest accounts">
            <ul className="ins-people">
              {d.users.recent.map((u) => (
                <li key={u.id}><i style={{ background: u.color }}>{u.name[0]?.toUpperCase()}</i><span><b>{u.name}</b><small>@{u.username}</small></span>
                  <em>{formatDistanceToNow(parseISO(u.created_at), { addSuffix: true })}</em></li>
              ))}
            </ul>
          </Panel>
        </div>
      </>
    )}</Shell>
  );
}

export function RequestsInsights() {
  const { data, days, setDays } = useInsights();
  return (
    <Shell d={data} days={days} setDays={setDays}>{(d) => (
      <>
        <div className="ins-kpis ins-kpis--5">
          <Kpi icon={<Inbox size={14} />} label="Pending" value={d.requests.pending} tone={d.requests.pending ? 'warn' : undefined}
            sub={d.requests.oldest_pending ? `oldest ${formatDistanceToNow(parseISO(d.requests.oldest_pending), { addSuffix: true })}` : 'all caught up'} />
          <Kpi icon={<CheckCircle2 size={14} />} label="Approved" value={d.requests.approved} sub="all time" />
          <Kpi icon={<XCircle size={14} />} label="Declined" value={d.requests.denied} sub="all time" />
          <Kpi icon={<Percent size={14} />} label="Approval rate" value={d.requests.approval_rate === null ? '—' : `${d.requests.approval_rate}%`} sub="of resolved requests" />
          <Kpi icon={<Timer size={14} />} label="Avg. response" value={d.requests.avg_hours === null ? '—' : d.requests.avg_hours < 24 ? `${d.requests.avg_hours}h` : `${(d.requests.avg_hours / 24).toFixed(1)}d`} sub="time to resolve" />
        </div>
        <div className="ins-grid ins-grid--2-1">
          <Panel title="Requests per day"><Bars values={d.requests.series} labels={d.labels} height={150} /></Panel>
          <Panel title="Outcomes">
            <Donut size={124} sub="requests" items={[
              { name: 'Pending', value: d.requests.pending, color: 'var(--ch-1)' },
              { name: 'Approved', value: d.requests.approved, color: 'var(--ch-3)' },
              { name: 'Declined', value: d.requests.denied, color: 'var(--ch-red)' },
            ]} />
          </Panel>
        </div>
      </>
    )}</Shell>
  );
}

export function BoardsInsights() {
  const { data, days, setDays } = useInsights();
  return (
    <Shell d={data} days={days} setDays={setDays}>{(d) => (
      <>
        <div className="ins-kpis">
          <Kpi icon={<LayoutGrid size={14} />} label="Live boards" value={d.boards.live} cur={d.totals.boards} prev={d.prev.boards} series={d.series.boards} sub={`${d.totals.boards} created in range`} />
          <Kpi icon={<Archive size={14} />} label="Archived" value={d.boards.archived} sub="restorable" />
          <Kpi icon={<UsersRound size={14} />} label="Avg. members" value={d.boards.avg_members} sub="per live board" />
          <Kpi icon={<Layers size={14} />} label="Avg. cards" value={d.boards.avg_cards} sub="per live board" />
          <Kpi icon={<AlertTriangle size={14} />} label="At / near limit" value={`${d.boards.at_limit} / ${d.boards.near_limit}`} tone={d.boards.at_limit ? 'warn' : undefined} sub="full · over 80%" />
          <Kpi icon={<Snowflake size={14} />} label="Quiet boards" value={d.boards.stale} sub="no activity in 14 days" />
        </div>
        <div className="ins-grid ins-grid--3">
          <Panel title="Team size" sub="Collaborators per board"><Bars dates={false} values={d.boards.size_buckets.map((b) => b.count)} labels={d.boards.size_buckets.map((b) => b.label)} height={150} color="var(--ch-2)" /></Panel>
          <Panel title="Board size" sub="Live cards per board"><Bars dates={false} values={d.boards.card_buckets.map((b) => b.count)} labels={d.boards.card_buckets.map((b) => b.label)} height={150} color="var(--ch-3)" /></Panel>
          <Panel title="Cards by stage" sub="Across every board">
            <StackBar items={d.cards.by_stage.map((x, i) => ({ name: x.name, value: x.count, color: ['var(--ch-6)', 'var(--ch-2)', 'var(--ch-1)', 'var(--ch-4)', 'var(--ch-3)'][i] }))} />
            <div className="ins-mini-stats"><span>{d.cards.overdue} overdue</span><span>{d.cards.no_deadline} without a deadline</span></div>
          </Panel>
        </div>
        <Panel title="Top boards" sub="By activity in range">
          <div className="ins-table">
            <div className="ins-tr ins-th"><span>Board</span><span>Events</span><span>Cards</span><span>Members</span><span>Done</span></div>
            {d.boards.top.map((b) => (
              <div key={b.board_id} className="ins-tr">
                <span><i className="ins-dot" style={{ background: b.color }} />{b.title}</span>
                <span>{b.events}</span><span>{b.cards}</span><span>{b.members}</span>
                <span className="ins-progress"><i style={{ width: `${b.done_pct}%` }} /><em>{b.done_pct}%</em></span>
              </div>
            ))}
          </div>
        </Panel>
      </>
    )}</Shell>
  );
}

export function StorageInsights() {
  const { data, days, setDays } = useInsights();
  return (
    <Shell d={data} days={days} setDays={setDays}>{(d) => (
      <>
        <div className="ins-kpis ins-kpis--4">
          <Kpi icon={<HardDrive size={14} />} label="Total stored" value={bytes(d.storage.total_bytes)} sub={`${d.storage.files} files`} />
          <Kpi icon={<FileText size={14} />} label="Average file" value={bytes(d.storage.avg_bytes)} sub="per attachment" />
          <Kpi icon={<Upload size={14} />} label="Uploads in range" value={d.totals.uploads} cur={d.totals.uploads} prev={d.prev.uploads} series={d.series.uploads} />
          <Kpi icon={<User size={14} />} label="Uploaders" value={d.storage.uploaders} sub="people who attached files" />
        </div>
        <div className="ins-grid ins-grid--2-1">
          <Panel title="Upload volume" sub="Data added per day">
            <AreaChart height={190} labels={d.labels} series={[{ name: 'Bytes uploaded', values: d.storage.bytes_series }]} format={bytes} />
          </Panel>
          <Panel title="By file type">
            <Donut size={130} sub="stored" format={bytes} center={bytes(d.storage.total_bytes)} items={d.storage.by_type.map((t) => ({ name: `${t.name} (${t.files})`, value: t.bytes }))} />
          </Panel>
        </div>
      </>
    )}</Shell>
  );
}

export function AuditInsights() {
  const { data, days, setDays } = useInsights();
  return (
    <Shell d={data} days={days} setDays={setDays}>{(d) => (
      <>
        <div className="ins-kpis ins-kpis--4">
          <Kpi icon={<Activity size={14} />} label="Board events" value={compact(d.totals.activity)} cur={d.totals.activity} prev={d.prev.activity} series={d.series.activity} />
          <Kpi icon={<Wrench size={14} />} label="Admin & system actions" value={d.totals.admin_actions} series={d.series.admin_actions} />
          <Kpi icon={<LogIn size={14} />} label="Sign-ins" value={d.security.logins} cur={d.totals.logins} prev={d.prev.logins} series={d.series.logins} />
          <Kpi icon={<ShieldAlert size={14} />} label="Failed sign-ins" value={d.security.failed} tone={d.security.failed ? 'warn' : undefined} sub={`${d.security.fail_rate}% of attempts`} cur={d.totals.failed_logins} prev={d.prev.failed_logins} invert />
        </div>
        <div className="ins-grid ins-grid--3">
          <Panel title="Sign-ins vs failures"><AreaChart height={170} labels={d.labels} series={[{ name: 'Sign-ins', values: d.series.logins }, { name: 'Failed', values: d.series.failed_logins, color: 'var(--ch-red)' }]} /></Panel>
          <Panel title="System log by area"><HBars items={d.security.by_group.map((g) => ({ label: groupName(g.name), value: g.count }))} empty="No system events." /></Panel>
          <Panel title="Most active admins"><HBars items={d.security.top_actors.map((a) => ({ label: `@${a.name}`, value: a.count, color: 'var(--ch-4)' }))} empty="No admin actions." /></Panel>
        </div>
      </>
    )}</Shell>
  );
}

export function AnalyticsInsights() {
  const { data, days, setDays } = useInsights();
  return (
    <Shell d={data} days={days} setDays={setDays}>{(d) => (
      <>
        <div className="ins-kpis">
          <Kpi icon={<Activity size={14} />} label="Events" value={compact(d.totals.activity)} cur={d.totals.activity} prev={d.prev.activity} series={d.series.activity} />
          <Kpi icon={<Layers size={14} />} label="Cards created" value={d.totals.cards} cur={d.totals.cards} prev={d.prev.cards} series={d.series.cards} />
          <Kpi icon={<CheckCircle2 size={14} />} label="Completed" value={d.totals.completed} cur={d.totals.completed} prev={d.prev.completed} series={d.series.completed} />
          <Kpi icon={<FileText size={14} />} label="Comments" value={d.totals.comments} cur={d.totals.comments} prev={d.prev.comments} series={d.series.comments} />
          <Kpi icon={<LogIn size={14} />} label="Sign-ins" value={d.totals.logins} cur={d.totals.logins} prev={d.prev.logins} series={d.series.logins} />
          <Kpi icon={<Flame size={14} />} label="Busiest time" value={d.activity.busiest_day ?? '—'} sub={`around ${hourName(d.activity.busiest_hour)}`} />
        </div>
        <Panel title="Activity over time" sub="Events, new cards, completions and comments">
          <AreaChart height={240} labels={d.labels} series={[
            { name: 'Events', values: d.series.activity }, { name: 'Cards created', values: d.series.cards },
            { name: 'Completed', values: d.series.completed }, { name: 'Comments', values: d.series.comments, dashed: true },
          ]} />
        </Panel>
        <div className="ins-grid ins-grid--2-1">
          <Panel title="When people work" sub="Board events by weekday and hour (your time zone)"><Heatmap grid={d.activity.heatmap} /></Panel>
          <Panel title="What people do"><Donut size={130} sub="events" items={d.activity.by_group.slice(0, 6).map((g) => ({ name: groupName(g.name), value: g.count }))} /></Panel>
        </div>
        <div className="ins-grid ins-grid--3">
          <Panel title="Top actions"><HBars items={d.activity.top_actions.map((a) => ({ label: a.name.replace(/[._]/g, ' '), value: a.count }))} empty="No events yet." /></Panel>
          <Panel title="Cards by priority"><Donut size={124} sub="live cards" items={d.cards.by_priority.map((p) => ({ name: p.name, value: p.count, color: p.color }))} /></Panel>
          <Panel title="Delivery health" sub={`${d.cards.completion_rate}% of live cards completed`}>
            <StackBar items={[
              { name: 'Done', value: d.cards.completed, color: 'var(--ch-3)' },
              { name: 'On track', value: Math.max(0, d.cards.open - d.cards.overdue), color: 'var(--ch-2)' },
              { name: 'Overdue', value: d.cards.overdue, color: 'var(--ch-red)' },
            ]} />
            <div className="ins-mini-stats"><span>{d.cards.due_week} due this week</span><span>{d.cards.unassigned} unassigned</span><span>{d.cards.archived} archived</span></div>
          </Panel>
        </div>
      </>
    )}</Shell>
  );
}

export function SettingsStatus() {
  const { data: d } = useInsights();
  if (!d) return <div className="ins-skeleton ins-skeleton--short"><span /><span /><span /></div>;
  const items = [
    { icon: <CreditCard size={15} />, label: 'Payments', value: d.payments.configured ? (d.payments.test_mode ? 'PayMongo · test mode' : 'PayMongo · live') : 'Not connected', ok: d.payments.configured },
    { icon: <Wallet size={15} />, label: 'Revenue', value: `₱${compact(d.payments.revenue_total)} all-time · ${d.payments.paid} payments`, ok: true },
    { icon: <Sparkles size={15} />, label: 'Pro plan', value: `₱${d.payments.price} / 30 days · ${d.users.pro} subscribers`, ok: true },
    { icon: <Lock size={15} />, label: 'Sign-in health', value: `${d.security.fail_rate}% failed (${d.security.failed} of ${d.security.logins + d.security.failed})`, ok: d.security.fail_rate < 20 },
    { icon: <Server size={15} />, label: 'Workspace', value: `${d.users.total} users · ${d.boards.live} boards · ${d.cards.total} cards`, ok: true },
    { icon: <HardDrive size={15} />, label: 'Storage', value: `${bytes(d.storage.total_bytes)} in ${d.storage.files} files`, ok: true },
  ];
  return (
    <Panel title="System status" sub="Live numbers that these settings affect" className="ins-status">
      <ul className="ins-status-list">
        {items.map((i) => <li key={i.label}><span className={`ins-status-ic${i.ok ? '' : ' warn'}`}>{i.icon}</span><span><small>{i.label}</small><b>{i.value}</b></span></li>)}
      </ul>
    </Panel>
  );
}
