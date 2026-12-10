import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bug, Lightbulb, MessageCircle, Search, Inbox, Save, Mail, Link2 } from 'lucide-react';
import { format, formatDistanceToNow } from 'date-fns';
import api from '../../api/client';
import { renderMarkdown } from '../../utils/markdown';
import { type TabProps, errMsg } from './shared';
import Loader from '../../components/Loader';

type Status = 'new' | 'reviewing' | 'planned' | 'resolved' | 'closed';
type Kind = 'bug' | 'suggestion' | 'other';
interface Item {
  id: number; kind: Kind; title: string; description: string; status: Status; admin_note: string | null;
  page_url: string | null; created_at: string; updated_at: string;
  user: { id: number; full_name: string; username: string; email: string; avatar_color: string } | null;
}
interface Resp { items: Item[]; counts: Record<Status, number>; kinds: Record<Kind, number> }

const STATUSES: { key: Status; label: string }[] = [
  { key: 'new', label: 'New' }, { key: 'reviewing', label: 'Reviewing' }, { key: 'planned', label: 'Planned' },
  { key: 'resolved', label: 'Resolved' }, { key: 'closed', label: 'Closed' },
];
const KIND_META: Record<Kind, { label: string; icon: typeof Bug }> = {
  bug: { label: 'Bug', icon: Bug }, suggestion: { label: 'Suggestion', icon: Lightbulb }, other: { label: 'Other', icon: MessageCircle },
};

export default function FeedbackTab({ canEdit, notify }: TabProps) {
  const [data, setData] = useState<Resp | null>(null);
  const [status, setStatus] = useState<Status | 'all' | 'open'>('open');
  const [kind, setKind] = useState<Kind | 'all'>('all');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    api.get<Resp>('/api/admin/feedback', { params: { kind } })
      .then(({ data: d }) => setData(d)).catch((e) => notify(errMsg(e, 'Could not load feedback'), true));
  }, [kind, notify]);
  useEffect(() => { load(); }, [load]);

  const items = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (data?.items ?? []).filter((f) =>
      (status === 'all' || (status === 'open' ? !['resolved', 'closed'].includes(f.status) : f.status === status)) &&
      (!term || f.title.toLowerCase().includes(term) || f.description.toLowerCase().includes(term)
        || (f.user?.full_name.toLowerCase().includes(term) ?? false)));
  }, [data, status, q]);

  const current = items.find((f) => f.id === selected) ?? items[0] ?? null;
  const currentId = current?.id ?? null;
  const currentNote = current?.admin_note ?? '';
  // keep the reply box in step with whichever item is open
  const [noteFor, setNoteFor] = useState<number | null>(null);
  if (currentId !== noteFor) { setNoteFor(currentId); setNote(currentNote); }

  const update = async (body: { status?: Status; admin_note?: string }, msg: string) => {
    if (!current) return;
    setSaving(true);
    try {
      const { data: upd } = await api.patch<Item>(`/api/admin/feedback/${current.id}`, body);
      setData((d) => d && {
        ...d,
        items: d.items.map((x) => (x.id === upd.id ? upd : x)),
        counts: body.status && body.status !== current.status
          ? { ...d.counts, [current.status]: d.counts[current.status] - 1, [body.status]: d.counts[body.status] + 1 } : d.counts,
      });
      notify(msg);
    } catch (e) { notify(errMsg(e, 'Update failed'), true); }
    finally { setSaving(false); }
  };

  const total = data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : 0;
  const openCount = data ? data.counts.new + data.counts.reviewing + data.counts.planned : 0;

  return (
    <div className="afb">
      {/* summary */}
      <div className="afb-stats">
        <div className="afb-stat afb-stat--new"><b>{data?.counts.new ?? '–'}</b><span>New</span></div>
        <div className="afb-stat"><b>{openCount}</b><span>Open</span></div>
        <div className="afb-stat"><b>{data?.kinds.bug ?? '–'}</b><span>Bugs</span></div>
        <div className="afb-stat"><b>{data?.kinds.suggestion ?? '–'}</b><span>Suggestions</span></div>
        <div className="afb-stat"><b>{total}</b><span>All time</span></div>
      </div>

      {/* filters */}
      <div className="afb-filters">
        <div className="afb-seg" role="group" aria-label="Filter by status">
          {([{ key: 'open', label: 'Open' }, ...STATUSES, { key: 'all', label: 'All' }] as { key: Status | 'all' | 'open'; label: string }[]).map((s) => (
            <button key={s.key} className={status === s.key ? 'on' : ''} onClick={() => setStatus(s.key)}>
              {s.label}
              {data && s.key in data.counts && <i>{data.counts[s.key as Status]}</i>}
            </button>
          ))}
        </div>
        <select className="adm-input afb-kind" value={kind} onChange={(e) => setKind(e.target.value as Kind | 'all')} aria-label="Filter by type">
          <option value="all">All types</option>
          <option value="bug">Bugs</option>
          <option value="suggestion">Suggestions</option>
          <option value="other">Other</option>
        </select>
        <label className="afb-search">
          <Search size={14} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title, text or person…" aria-label="Search feedback" />
        </label>
      </div>

      {!data ? <Loader label="Loading feedback" /> : items.length === 0 ? (
        <div className="afb-empty"><Inbox size={24} /><p>No feedback here.</p></div>
      ) : (
        <div className="afb-panes">
          <ul className="afb-list" role="listbox" aria-label="Feedback">
            {items.map((f) => {
              const K = KIND_META[f.kind];
              return (
                <li key={f.id}>
                  <button role="option" aria-selected={current?.id === f.id} className={`afb-row${current?.id === f.id ? ' on' : ''}${f.status === 'new' ? ' is-new' : ''}`} onClick={() => setSelected(f.id)}>
                    <K.icon size={15} className={`fb-kind-ic fb-kind-ic--${f.kind}`} />
                    <span className="afb-row-main">
                      <strong>{f.title}</strong>
                      <small>{f.user?.full_name ?? 'Deleted user'} · {formatDistanceToNow(new Date(f.created_at), { addSuffix: true })}</small>
                    </span>
                    <span className={`fb-status fb-status--${f.status}`}>{STATUSES.find((s) => s.key === f.status)?.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>

          {current && (
            <article className="afb-detail">
              <header className="afb-detail-head">
                <span className={`afb-kind-pill afb-kind-pill--${current.kind}`}>{KIND_META[current.kind].label}</span>
                <h3>{current.title}</h3>
                <div className="afb-meta">
                  {current.user ? (
                    <span className="afb-who">
                      <i style={{ background: current.user.avatar_color }}>{current.user.full_name[0]}</i>
                      {current.user.full_name} <small>@{current.user.username}</small>
                    </span>
                  ) : <span>Deleted user</span>}
                  {current.user && <a href={`mailto:${current.user.email}`}><Mail size={13} /> {current.user.email}</a>}
                  <span title={format(new Date(current.created_at), 'PPpp')}>{format(new Date(current.created_at), 'MMM d, yyyy · h:mm a')}</span>
                  {current.page_url && <span className="afb-page" title={current.page_url}><Link2 size={13} /> came from {current.page_url.replace(/^https?:\/\/[^/]+/, '') || '/'}</span>}
                </div>
              </header>

              <div className="md-view afb-body" dangerouslySetInnerHTML={{ __html: renderMarkdown(current.description) }}
                onClick={(e) => { const t = e.target as HTMLElement; if (t.tagName === 'IMG') window.open((t as HTMLImageElement).src, '_blank', 'noopener'); }} />

              <footer className="afb-actions">
                <div className="afb-status-pick" role="group" aria-label="Status">
                  {STATUSES.map((s) => (
                    <button key={s.key} disabled={!canEdit || saving} className={`fb-status fb-status--${s.key}${current.status === s.key ? ' on' : ''}`}
                      onClick={() => current.status !== s.key && update({ status: s.key }, `Marked as ${s.label.toLowerCase()}${current.user ? '; the sender was notified' : ''}`)}>
                      {s.label}
                    </button>
                  ))}
                </div>
                <label className="afb-note">
                  <span>Reply to the sender <small>shown on their Feedback page</small></span>
                  <textarea className="adm-input" rows={3} maxLength={2000} value={note} disabled={!canEdit}
                    placeholder="e.g. Thanks! This is fixed in the next update." onChange={(e) => setNote(e.target.value)} />
                </label>
                {canEdit && (
                  <button className="btn-primary btn-sm" disabled={saving || note.trim() === (current.admin_note ?? '')}
                    onClick={() => update({ admin_note: note }, 'Reply saved')}>
                    <Save size={14} /> Save reply
                  </button>
                )}
              </footer>
            </article>
          )}
        </div>
      )}
    </div>
  );
}
