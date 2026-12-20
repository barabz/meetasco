import { Fragment, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronDown, ChevronRight, Trash2, X, Infinity as InfinityIcon, ExternalLink, Archive, RotateCcw, Crown, Download, UserPlus,
} from 'lucide-react';
import api from '../../api/client';
import { BoardsInsights } from './InsightSections';
import type { User } from '../../types';
import {
  type AdminBoard, type AdminUser, type TabProps, QuotaBar, errMsg, initials, downloadExport, Toggle,
} from './shared';
import Loader from '../../components/Loader';
import { askConfirm } from '../../utils/dialog';

interface Props extends TabProps {
  boards: AdminBoard[];
  users: AdminUser[];
  search: string;
  reload: () => Promise<void>;
}

interface Member { user: User; role: string }
type Filter = 'all' | 'active' | 'archived' | 'full';

function MembersPanel({ board, users, canEdit, notify, reload }: {
  board: AdminBoard; users: AdminUser[]; canEdit: boolean; notify: TabProps['notify']; reload: () => Promise<void>;
}) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [addId, setAddId] = useState('');
  const [addRole, setAddRole] = useState('member');
  const [newOwner, setNewOwner] = useState('');

  const load = async () => {
    const { data } = await api.get<Member[]>(`/api/admin/boards/${board.id}/members`);
    setMembers(data);
  };
  useEffect(() => { load(); }, [board.id]);  // eslint-disable-line react-hooks/exhaustive-deps
  if (members === null) return <Loader size="sm" label="Loading members" />;

  const run = async (fn: () => Promise<unknown>, msg: string) => {
    try { await fn(); await Promise.all([load(), reload()]); notify(msg); }
    catch (e) { notify(errMsg(e, 'Action failed'), true); }
  };

  const candidates = users.filter((u) => u.is_active !== false && !members.some((m) => m.user.id === u.id));
  const transferable = users.filter((u) => u.is_active !== false && u.id !== board.owner.id);

  return (
    <div className="adm-members">
      <div className="adm-switch-row adm-demo-row">
        <span>Demo for everyone <small>Every account sees this board in their list. People who aren’t members can look but not change anything.</small></span>
        <Toggle label={`Show ${board.title} to everyone as a demo`} on={!!board.is_demo} disabled={!canEdit || board.is_archived}
          onChange={() => run(() => api.put(`/api/admin/boards/${board.id}/demo`, { is_demo: !board.is_demo }),
            board.is_demo ? `"${board.title}" is no longer a demo board` : `"${board.title}" is now shown to everyone as a demo`)} />
      </div>
      <div className="admin-member-chips">
        {members.map((m) => (
          <span key={m.user.id} className="admin-member-chip">
            <span className="admin-avatar admin-avatar--xs" style={{ background: m.user.avatar_color }}>{initials(m.user)}</span>
            {m.user.full_name}
            {m.role === 'owner' || !canEdit ? <em>{m.role}</em> : (
              <select className="adm-role-select" value={m.role} aria-label={`Role of ${m.user.full_name}`}
                onChange={(e) => run(() => api.put(`/api/admin/boards/${board.id}/members/${m.user.id}`, { role: e.target.value }), `${m.user.full_name} is now ${e.target.value}`)}>
                <option value="admin">admin</option>
                <option value="member">member</option>
              </select>
            )}
            {canEdit && m.role !== 'owner' && (
              <button title={`Remove ${m.user.full_name}`} onClick={() => { void askConfirm(`Remove ${m.user.full_name} from "${board.title}"?`).then((ok) => { if (ok) run(() => api.delete(`/api/admin/boards/${board.id}/members/${m.user.id}`), `Removed ${m.user.full_name}`); }); }}><X size={12} /></button>
            )}
          </span>
        ))}
      </div>

      {canEdit && (
        <div className="adm-members-actions">
          <div className="adm-inline">
            <select className="adm-input" value={addId} onChange={(e) => setAddId(e.target.value)} aria-label="User to add">
              <option value="">Add a member…</option>
              {candidates.map((u) => <option key={u.id} value={u.id}>{u.full_name} (@{u.username})</option>)}
            </select>
            <select className="adm-input adm-input--sm" value={addRole} onChange={(e) => setAddRole(e.target.value)} aria-label="Role">
              <option value="member">member</option>
              <option value="admin">admin</option>
            </select>
            <button className="btn-ghost btn-sm" disabled={!addId}
              onClick={() => run(async () => { await api.post(`/api/admin/boards/${board.id}/members`, { user_id: Number(addId), role: addRole }); setAddId(''); }, 'Member added')}>
              <UserPlus size={13} /> Add
            </button>
          </div>
          <div className="adm-inline">
            <select className="adm-input" value={newOwner} onChange={(e) => setNewOwner(e.target.value)} aria-label="New owner">
              <option value="">Transfer ownership to…</option>
              {transferable.map((u) => <option key={u.id} value={u.id}>{u.full_name} (@{u.username})</option>)}
            </select>
            <button className="btn-ghost btn-sm" disabled={!newOwner}
              onClick={() => { void askConfirm(`Make this user the owner of "${board.title}"? ${board.owner.full_name} stays on as an admin.`).then((ok) => { if (ok) run(async () => { await api.post(`/api/admin/boards/${board.id}/transfer`, { user_id: Number(newOwner) }); setNewOwner(''); }, 'Ownership transferred'); }); }}>
              <Crown size={13} /> Transfer
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function BoardsTab({ boards, users, search, canEdit, notify, reload }: Props) {
  const navigate = useNavigate();
  const [open, setOpen] = useState<number | null>(null);
  const [filter, setFilter] = useState<Filter>('all');

  const q = search.trim().toLowerCase();
  const isFull = (b: AdminBoard) => b.collaborator_limit !== null && b.collaborators >= b.collaborator_limit;
  const rows = useMemo(() => boards.filter((b) => {
    if (filter === 'active' && b.is_archived) return false;
    if (filter === 'archived' && !b.is_archived) return false;
    if (filter === 'full' && !isFull(b)) return false;
    return !q || b.title.toLowerCase().includes(q) || b.owner.full_name.toLowerCase().includes(q) || b.owner.username.toLowerCase().includes(q);
  }), [boards, q, filter]);

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try { await fn(); await reload(); notify(msg); }
    catch (e) { notify(errMsg(e, 'Action failed'), true); }
  };

  const grantUnlimited = (b: AdminBoard) =>
    act(() => api.patch(`/api/admin/users/${b.owner.id}`, { pro_days: 30 }), `${b.owner.full_name} got 30 days of Pro (unlimited collaborators)`);

  return (
    <>
    <BoardsInsights />
    <div className="admin-table-wrap">
      <div className="adm-toolbar">
        <div className="adm-pills" role="group" aria-label="Filter boards">
          {([['all', 'All'], ['active', 'Active'], ['archived', 'Archived'], ['full', 'At limit']] as const).map(([k, label]) => (
            <button key={k} className={`adm-pill${filter === k ? ' is-on' : ''}`} onClick={() => setFilter(k)}>{label}</button>
          ))}
        </div>
        <span className="adm-spacer" />
        <button className="btn-ghost btn-sm" onClick={() => downloadExport('/api/admin/export/boards?fmt=csv', 'boards.csv')}><Download size={13} /> CSV</button>
        <button className="btn-ghost btn-sm" onClick={() => downloadExport('/api/admin/export/boards?fmt=json', 'boards.json')}><Download size={13} /> JSON</button>
      </div>

      <table className="admin-table">
        <thead>
          <tr>
            <th>Board</th><th>Owner</th><th>Collaborators</th><th>Lists / cards</th><th>Created</th><th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => {
            const expanded = open === b.id;
            return (
              <Fragment key={b.id}>
                <tr className={b.is_archived ? 'admin-row--suspended' : undefined}>
                  <td>
                    <button className="admin-board-name" onClick={() => setOpen(expanded ? null : b.id)} aria-expanded={expanded}>
                      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      <span className="admin-dot" style={{ background: b.color }} />
                      <strong>{b.title}</strong>
                      {b.is_archived && <em className="adm-tag">archived</em>}
                      {b.is_demo && <em className="adm-tag adm-tag--demo">demo</em>}
                    </button>
                  </td>
                  <td>
                    <div className="admin-user admin-user--sm">
                      <div className="admin-avatar" style={{ background: b.owner.avatar_color }}>{initials(b.owner)}</div>
                      <span>{b.owner.full_name}</span>
                    </div>
                  </td>
                  <td><QuotaBar used={b.collaborators} limit={b.collaborator_limit} /></td>
                  <td className="admin-muted">{b.lists} / {b.cards}</td>
                  <td className="admin-muted">{new Date(b.created_at).toLocaleDateString()}</td>
                  <td>
                    <div className="admin-actions">
                      {canEdit && isFull(b) && (
                        <button className="btn-ghost btn-sm" onClick={() => grantUnlimited(b)}><InfinityIcon size={14} /> Give Pro</button>
                      )}
                      {!b.is_archived && (
                        <button className="btn-ghost btn-sm" onClick={() => navigate(`/boards/${b.id}`)} title="Open this board as admin"><ExternalLink size={14} /> Open</button>
                      )}
                      {canEdit && (b.is_archived ? (
                        <button className="btn-ghost btn-sm" onClick={() => act(() => api.post(`/api/admin/boards/${b.id}/restore`), `Restored ${b.title}`)}><RotateCcw size={14} /> Restore</button>
                      ) : (
                        <button className="btn-ghost btn-sm" onClick={() => { void askConfirm(`Archive "${b.title}"?`).then((ok) => { if (ok) act(() => api.post(`/api/admin/boards/${b.id}/archive`), `Archived ${b.title}`); }); }}><Archive size={14} /> Archive</button>
                      ))}
                      {canEdit && (
                        <button className="btn-ghost btn-sm admin-danger" onClick={() => { void askConfirm(`Permanently delete "${b.title}" and all its lists, cards and files? This cannot be undone.`).then((ok) => { if (ok) act(() => api.delete(`/api/admin/boards/${b.id}`), `Deleted ${b.title}`); }); }}>
                          <Trash2 size={14} /> Delete
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
                {expanded && (
                  <tr className="admin-subrow">
                    <td colSpan={6}><MembersPanel board={b} users={users} canEdit={canEdit} notify={notify} reload={reload} /></td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 && <p className="admin-empty">No boards match.</p>}
    </div>
    </>
  );
}
