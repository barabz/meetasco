import { useCallback, useEffect, useState } from 'react';
import { Check, X, Infinity as InfinityIcon } from 'lucide-react';
import api from '../../api/client';
import { RequestsInsights } from './InsightSections';
import { type LimitRequest, type TabProps, errMsg, initials, timeAgo } from './shared';
import Loader from '../../components/Loader';

interface Props extends TabProps {
  defaultLimit: number;
  onChanged: () => Promise<void>;
}

function RequestRow({ r, canEdit, notify, defaultLimit, done }: {
  r: LimitRequest; canEdit: boolean; notify: TabProps['notify']; defaultLimit: number; done: () => void;
}) {
  const [mode, setMode] = useState<'unlimited' | 'limit'>('unlimited');
  const [limit, setLimit] = useState(String(defaultLimit * 2));
  const [note, setNote] = useState('');
  const [denying, setDenying] = useState(false);

  const approve = async () => {
    try {
      await api.post(`/api/admin/limit-requests/${r.id}/approve`, { limit: mode === 'unlimited' ? null : Number(limit) });
      notify(mode === 'unlimited' ? `${r.user.full_name} got 30 days of Pro` : `${r.user.full_name} can now have ${limit} collaborators`);
      done();
    } catch (e) { notify(errMsg(e, 'Could not approve'), true); }
  };
  const deny = async () => {
    try { await api.post(`/api/admin/limit-requests/${r.id}/deny`, { note }); notify('Request declined'); done(); }
    catch (e) { notify(errMsg(e, 'Could not decline'), true); }
  };

  return (
    <div className={`adm-request adm-request--${r.status}`}>
      <div className="admin-avatar" style={{ background: r.user.avatar_color }}>{initials(r.user)}</div>
      <div className="adm-request-main">
        <strong>{r.user.full_name} <small>@{r.user.username}</small></strong>
        <p>{r.message || 'No message'}{r.board_title && <> · board <b>{r.board_title}</b></>}</p>
        <small className="admin-muted">{timeAgo(r.created_at)}{r.status !== 'pending' && ` · ${r.status} ${timeAgo(r.resolved_at)}`}</small>
      </div>
      {r.status === 'pending' ? (
        canEdit ? (
          <div className="adm-request-actions">
            {denying ? (
              <>
                <input className="adm-input" placeholder="Reason (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
                <button className="btn-primary btn-sm adm-danger-btn" onClick={deny}>Decline</button>
                <button className="btn-ghost btn-sm" onClick={() => setDenying(false)}>Back</button>
              </>
            ) : (
              <>
                <select className="adm-input adm-input--sm" value={mode} onChange={(e) => setMode(e.target.value as 'unlimited' | 'limit')} aria-label="Approval type">
                  <option value="unlimited">30 days Pro (free)</option>
                  <option value="limit">Set limit</option>
                </select>
                {mode === 'limit' && <input className="adm-input adm-input--sm" type="number" min={1} value={limit} onChange={(e) => setLimit(e.target.value)} aria-label="New limit" />}
                <button className="btn-primary btn-sm" onClick={approve}>
                  {mode === 'unlimited' ? <InfinityIcon size={13} /> : <Check size={13} />} Approve
                </button>
                <button className="btn-ghost btn-sm admin-danger" onClick={() => setDenying(true)}><X size={13} /> Decline</button>
              </>
            )}
          </div>
        ) : <span className="admin-status">Pending</span>
      ) : (
        <span className={`admin-status${r.status === 'denied' ? ' admin-status--off' : ''}`}>{r.status}</span>
      )}
    </div>
  );
}

export default function RequestsTab({ canEdit, notify, defaultLimit, onChanged }: Props) {
  const [filter, setFilter] = useState<'pending' | 'all'>('pending');
  const [rows, setRows] = useState<LimitRequest[] | null>(null);

  const load = useCallback(async () => {
    const { data } = await api.get<LimitRequest[]>(`/api/admin/limit-requests${filter === 'pending' ? '?status=pending' : ''}`);
    setRows(data);
  }, [filter]);
  useEffect(() => { load(); }, [load]);

  return (
    <>
    <RequestsInsights />
    <div className="admin-section">
      <div className="adm-toolbar">
        <div className="adm-pills" role="group" aria-label="Filter requests">
          <button className={`adm-pill${filter === 'pending' ? ' is-on' : ''}`} onClick={() => setFilter('pending')}>Pending</button>
          <button className={`adm-pill${filter === 'all' ? ' is-on' : ''}`} onClick={() => setFilter('all')}>All</button>
        </div>
      </div>
      <p className="admin-section-sub">
        Owners ask here when their board hits its collaborator limit. Approve with a free month of Pro (unlimited collaborators), or a higher fixed limit. Owners can also just pay for Pro themselves on the Billing page.
      </p>
      {rows === null ? <Loader label="Loading requests" /> : rows.length === 0 ? (
        <p className="admin-empty">{filter === 'pending' ? 'No pending requests.' : 'No requests yet.'}</p>
      ) : (
        <div className="adm-requests">
          {rows.map((r) => (
            <RequestRow key={r.id} r={r} canEdit={canEdit} notify={notify} defaultLimit={defaultLimit}
              done={async () => { await Promise.all([load(), onChanged()]); }} />
          ))}
        </div>
      )}
    </div>
    </>
  );
}
