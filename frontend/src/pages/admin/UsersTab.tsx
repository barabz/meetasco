import { Fragment, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronDown, ChevronRight, KeyRound, UserX, UserCheck, LogOut, Eye, Trash2, Download, Save, Hourglass,
} from 'lucide-react';
import api from '../../api/client';
import { UsersInsights } from './InsightSections';
import { useAuth } from '../../context/AuthContext';
import type { User } from '../../types';
import {
  type AdminUser, type TabProps, Toggle, LimitLabel, errMsg, initials, timeAgo, downloadExport,
} from './shared';
import { askConfirm } from '../../utils/dialog';

interface Props extends TabProps {
  users: AdminUser[];
  search: string;
  defaultLimit: number;
  reload: () => Promise<void>;
}

interface HistoryEvent { at: string; action: string; details: string }

const EVENT_LABEL: Record<string, string> = {
  login: 'Signed in',
  'login.failed': 'Failed sign-in',
  'login.blocked': 'Blocked (suspended)',
  'user.registered': 'Registered',
};

function roleOf(u: AdminUser) {
  if (u.is_admin) return { label: 'System admin', cls: 'system' };
  if (u.is_support) return { label: 'Support (read-only)', cls: 'support' };
  if (u.owned_boards > 0) return { label: 'Board owner', cls: 'board' };
  return { label: 'Member', cls: 'member' };
}

function ManagePanel({ u, users, canEdit, notify, reload, defaultLimit, isMe }: {
  u: AdminUser; users: AdminUser[]; canEdit: boolean; isMe: boolean; defaultLimit: number;
  notify: TabProps['notify']; reload: () => Promise<void>;
}) {
  const { startImpersonation } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState(u.full_name);
  const [email, setEmail] = useState(u.email);
  const [limit, setLimit] = useState(u.collaborator_limit != null ? String(u.collaborator_limit) : '');
  const [pw, setPw] = useState('');
  const [history, setHistory] = useState<HistoryEvent[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [transferTo, setTransferTo] = useState('');

  const patch = async (body: Record<string, unknown>, msg: string) => {
    try {
      await api.patch(`/api/admin/users/${u.id}`, body);
      await reload();
      notify(msg);
    } catch (e) { notify(errMsg(e, 'Update failed'), true); }
  };

  const loadHistory = async () => {
    const { data } = await api.get<{ events: HistoryEvent[] }>(`/api/admin/users/${u.id}/history`);
    setHistory(data.events);
  };

  const viewAs = async () => {
    try {
      const { data } = await api.post<{ access_token: string; user: User }>(`/api/admin/users/${u.id}/impersonate`);
      startImpersonation(data.access_token, data.user);
      navigate('/');
    } catch (e) { notify(errMsg(e, 'Could not start view-as'), true); }
  };

  const signOut = async () => {
    if (!(await askConfirm(`Sign @${u.username} out of every device?`))) return;
    try { await api.post(`/api/admin/users/${u.id}/sign-out`); notify(`@${u.username} was signed out everywhere`); }
    catch (e) { notify(errMsg(e, 'Sign-out failed'), true); }
  };

  const resetPw = async () => {
    try {
      await api.post(`/api/admin/users/${u.id}/reset-password`, { password: pw });
      setPw('');
      notify(`Password reset for @${u.username} (their sessions were ended)`);
    } catch (e) { notify(errMsg(e, 'Reset failed'), true); }
  };

  const removeUser = async () => {
    const qs = transferTo ? `?transfer_to=${transferTo}` : '';
    const text = u.owned_boards > 0 && !transferTo
      ? `Delete @${u.username} AND their ${u.owned_boards} board(s)? This cannot be undone.`
      : `Delete @${u.username}? This cannot be undone.`;
    if (!(await askConfirm(text))) return;
    try {
      await api.delete(`/api/admin/users/${u.id}${qs}`);
      await reload();
      notify(`Deleted @${u.username}`);
    } catch (e) { notify(errMsg(e, 'Delete failed'), true); }
  };

  const saveLimit = () => {
    const n = limit.trim() === '' ? null : Number(limit);
    if (n !== null && (!Number.isInteger(n) || n < 1)) { notify('Enter a whole number of 1 or more', true); return; }
    patch({ collaborator_limit: n }, n === null ? `@${u.username} is back to the default (${defaultLimit})` : `@${u.username} can now have ${n} collaborators per board`);
  };

  return (
    <div className="adm-manage">
      <div className="adm-manage-col">
        <h4>Profile</h4>
        <label>Full name<input className="adm-input" value={name} onChange={(e) => setName(e.target.value)} disabled={!canEdit} /></label>
        <label>Email<input className="adm-input" value={email} onChange={(e) => setEmail(e.target.value)} disabled={!canEdit} /></label>
        {canEdit && (
          <button className="btn-primary btn-sm" disabled={name === u.full_name && email === u.email}
            onClick={() => patch({ full_name: name, email }, 'Profile saved')}>
            <Save size={13} /> Save profile
          </button>
        )}

        <h4>Collaborator limit</h4>
        <p className="adm-hint">
          Maximum collaborators per board this person owns (invite links are always unlimited). {u.is_admin || isPro(u)
            ? 'Pro is active, so this number is ignored.'
            : `Leave blank to use the default (${defaultLimit}).`}
        </p>
        <div className="adm-inline">
          <input className="adm-input adm-input--sm" type="number" min={1} placeholder={`${defaultLimit}`} value={limit}
            onChange={(e) => setLimit(e.target.value)} disabled={!canEdit} />
          {canEdit && <button className="btn-ghost btn-sm" onClick={saveLimit}>Apply</button>}
        </div>
      </div>

      <div className="adm-manage-col">
        <h4>Access</h4>
        <div className="adm-switch-row">
          <span>System admin <small>Full control of the workspace</small></span>
          <Toggle label={`System admin for ${u.username}`} on={!!u.is_admin} disabled={!canEdit || isMe}
            onChange={() => patch({ is_admin: !u.is_admin }, u.is_admin ? `@${u.username} is no longer an admin` : `@${u.username} is now a system admin`)} />
        </div>
        <div className="adm-switch-row">
          <span>Support admin <small>Can view the console but change nothing</small></span>
          <Toggle label={`Support admin for ${u.username}`} on={!!u.is_support} disabled={!canEdit || !!u.is_admin}
            onChange={() => patch({ is_support: !u.is_support }, u.is_support ? `@${u.username} lost support access` : `@${u.username} is now a read-only support admin`)} />
        </div>
        <div className="adm-switch-row">
          <span>Pro plan <small>{u.is_admin ? 'Admins already have every Pro feature'
            : isPro(u) ? (isOpenEndedPro(u)
              ? 'Unlimited collaborators · on until you turn it off'
              : `Unlimited collaborators · paid until ${new Date(u.pro_until!).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`)
            : 'Unlimited collaborators on boards they own'}</small></span>
          <Toggle label={`Pro plan for ${u.username}`} on={!!u.is_admin || isPro(u)} disabled={!canEdit || !!u.is_admin}
            onChange={() => (isPro(u)
              ? patch({ clear_pro: true }, `Pro turned off for @${u.username}`)
              : patch({ pro_days: 3650 }, `Pro turned on for @${u.username}`))} />
        </div>
        {!u.is_admin && (
          <div className="adm-switch-row adm-trial-row">
            <span>30-day Pro trial <small>{isPro(u)
              ? 'Already on Pro'
              : 'Pro for 30 days. Afterwards, boards with more than the free limit are read-only until people are removed.'}</small></span>
            {canEdit && (
              <button className="btn-ghost btn-sm" disabled={isPro(u)}
                onClick={() => { void askConfirm(`Give @${u.username} a 30-day Pro trial?`).then((ok) => { if (ok) patch({ start_trial: true }, `@${u.username} has a 30-day Pro trial`); }); }}>
                <Hourglass size={13} /> Start trial
              </button>
            )}
          </div>
        )}

        {canEdit && (
          <>
            <h4>Security</h4>
            <form className="adm-inline" onSubmit={(e) => { e.preventDefault(); resetPw(); }}>
              <input className="adm-input" type="password" placeholder="New password" value={pw} onChange={(e) => setPw(e.target.value)} />
              <button className="btn-ghost btn-sm" type="submit" disabled={!pw}><KeyRound size={13} /> Reset</button>
            </form>
            <div className="adm-btn-row">
              <button className="btn-ghost btn-sm" onClick={signOut}><LogOut size={13} /> Sign out everywhere</button>
              {!isMe && !u.is_admin && !u.is_support && u.is_active !== false && (
                <button className="btn-ghost btn-sm" onClick={viewAs}><Eye size={13} /> View as user</button>
              )}
              {!isMe && (u.is_active === false ? (
                <button className="btn-ghost btn-sm" onClick={() => patch({ is_active: true }, `@${u.username} reactivated`)}><UserCheck size={13} /> Reactivate</button>
              ) : (
                <button className="btn-ghost btn-sm admin-danger" onClick={() => { void askConfirm(`Suspend @${u.username}? They'll be signed out and blocked.`).then((ok) => { if (ok) patch({ is_active: false }, `@${u.username} suspended`); }); }}><UserX size={13} /> Suspend</button>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="adm-manage-col">
        <h4>Sign-in history</h4>
        {history === null ? (
          <button className="btn-ghost btn-sm" onClick={loadHistory}>Load history</button>
        ) : history.length === 0 ? (
          <p className="adm-hint">No sign-ins recorded yet.</p>
        ) : (
          <ul className="adm-history">
            {history.slice(0, 8).map((h, i) => (
              <li key={i} className={h.action.startsWith('login.') ? 'is-bad' : ''}>
                <span>{EVENT_LABEL[h.action] ?? h.action}</span><time>{timeAgo(h.at)}</time>
              </li>
            ))}
          </ul>
        )}

        {canEdit && !isMe && (
          <>
            <h4 className="adm-danger-title">Danger zone</h4>
            {!deleting ? (
              <button className="btn-ghost btn-sm admin-danger" onClick={() => setDeleting(true)}><Trash2 size={13} /> Delete account…</button>
            ) : (
              <div className="adm-danger-box">
                {u.owned_boards > 0 && (
                  <label>Their {u.owned_boards} board(s)
                    <select className="adm-input" value={transferTo} onChange={(e) => setTransferTo(e.target.value)}>
                      <option value="">Delete the boards too</option>
                      {users.filter((x) => x.id !== u.id && x.is_active !== false).map((x) => (
                        <option key={x.id} value={x.id}>Transfer to {x.full_name} (@{x.username})</option>
                      ))}
                    </select>
                  </label>
                )}
                <div className="adm-btn-row">
                  <button className="btn-primary btn-sm adm-danger-btn" onClick={removeUser}>Delete permanently</button>
                  <button className="btn-ghost btn-sm" onClick={() => setDeleting(false)}>Cancel</button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const isPro = (u: { pro_until?: string | null }) => !!u.pro_until && new Date(u.pro_until) > new Date();
/** Pro switched on by an admin (set years ahead) rather than a paid 30-day plan. */
const isOpenEndedPro = (u: { pro_until?: string | null }) => !!u.pro_until && new Date(u.pro_until).getTime() - new Date().getTime() > 3 * 365 * 86400000;

export default function UsersTab({ users, search, canEdit, notify, reload, defaultLimit }: Props) {
  const { user: me } = useAuth();
  const [open, setOpen] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkLimit, setBulkLimit] = useState('');

  const q = search.trim().toLowerCase();
  const rows = useMemo(() => users.filter((u) =>
    !q || u.full_name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)
  ), [users, q]);

  const toggleSel = (id: number) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allSelected = rows.length > 0 && rows.every((u) => selected.has(u.id));

  const bulk = async (action: string, label: string, limit?: number) => {
    if (selected.size === 0) return;
    if ((action === 'suspend' || action === 'sign_out') && !(await askConfirm(`${label} for ${selected.size} user(s)?`))) return;
    try {
      const { data } = await api.post<{ updated: number; skipped: number[] }>('/api/admin/users/bulk', { ids: [...selected], action, limit });
      await reload();
      setSelected(new Set());
      notify(`${label}: ${data.updated} user(s)${data.skipped.length ? `, ${data.skipped.length} skipped` : ''}`);
    } catch (e) { notify(errMsg(e, 'Bulk action failed'), true); }
  };

  return (
    <>
    <UsersInsights />
    <div className="admin-table-wrap">
      <div className="adm-toolbar">
        <span className="admin-muted">{rows.length} user{rows.length === 1 ? '' : 's'}</span>
        <span className="adm-spacer" />
        <button className="btn-ghost btn-sm" onClick={() => downloadExport('/api/admin/export/users?fmt=csv', 'users.csv')}><Download size={13} /> CSV</button>
        <button className="btn-ghost btn-sm" onClick={() => downloadExport('/api/admin/export/users?fmt=json', 'users.json')}><Download size={13} /> JSON</button>
      </div>

      {canEdit && selected.size > 0 && (
        <div className="adm-bulk" role="toolbar" aria-label="Bulk actions">
          <strong>{selected.size} selected</strong>
          <button className="btn-ghost btn-sm" onClick={() => bulk('grant_pro', 'Gave 30 days of Pro')}>Give 30 days Pro</button>
          <button className="btn-ghost btn-sm" onClick={() => bulk('revoke_pro', 'Revoked Pro')}>Revoke Pro</button>
          <span className="adm-inline">
            <input className="adm-input adm-input--sm" type="number" min={1} placeholder="Limit" value={bulkLimit} onChange={(e) => setBulkLimit(e.target.value)} />
            <button className="btn-ghost btn-sm" disabled={!bulkLimit} onClick={() => bulk('set_limit', 'Set limit', Number(bulkLimit))}>Set limit</button>
          </span>
          <button className="btn-ghost btn-sm" onClick={() => bulk('clear_limit', 'Reset to default limit')}>Default limit</button>
          <button className="btn-ghost btn-sm" onClick={() => bulk('activate', 'Reactivated')}>Reactivate</button>
          <button className="btn-ghost btn-sm" onClick={() => bulk('sign_out', 'Signed out')}>Sign out</button>
          <button className="btn-ghost btn-sm admin-danger" onClick={() => bulk('suspend', 'Suspended')}>Suspend</button>
          <button className="btn-ghost btn-sm" onClick={() => setSelected(new Set())}>Clear</button>
        </div>
      )}

      <table className="admin-table">
        <thead>
          <tr>
            {canEdit && <th className="adm-check"><input type="checkbox" aria-label="Select all users" checked={allSelected}
              onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((u) => u.id)))} /></th>}
            <th>User</th>
            <th>Role</th>
            <th>Boards</th>
            <th>Last active</th>
            <th>Collab limit</th>
            <th>Plan</th>
            <th>Status</th>
            <th aria-label="Manage" />
          </tr>
        </thead>
        <tbody>
          {rows.map((u) => {
            const isMe = u.id === me?.id;
            const role = roleOf(u);
            const expanded = open === u.id;
            return (
              <Fragment key={u.id}>
                <tr className={u.is_active === false ? 'admin-row--suspended' : undefined}>
                  {canEdit && <td className="adm-check"><input type="checkbox" aria-label={`Select ${u.username}`} checked={selected.has(u.id)} onChange={() => toggleSel(u.id)} /></td>}
                  <td>
                    <div className="admin-user">
                      <div className="admin-avatar" style={{ background: u.avatar_color }}>{initials(u)}</div>
                      <div>
                        <strong>{u.full_name}{isMe && <span className="admin-you">you</span>}</strong>
                        <small>@{u.username} · {u.email}</small>
                      </div>
                    </div>
                  </td>
                  <td><span className={`admin-role admin-role--${role.cls}`}>{role.label}</span></td>
                  <td className="admin-muted">{u.owned_boards} owned · {u.joined_boards} joined</td>
                  <td className="admin-muted">{timeAgo(u.last_login_at)}</td>
                  <td><LimitLabel u={u} /></td>
                  <td>
                    <div className="adm-plan">
                      {u.is_admin ? <span className="plan-pill plan-pill--admin">Admin</span>
                        : isPro(u) ? <span className="plan-pill plan-pill--pro" title={`Until ${new Date(u.pro_until!).toLocaleDateString()}`}>Pro</span>
                        : <span className="plan-pill">Free</span>}
                    </div>
                  </td>
                  <td>
                    <span className={`admin-status${u.is_active === false ? ' admin-status--off' : ''}`}>{u.is_active === false ? 'Suspended' : 'Active'}</span>
                  </td>
                  <td>
                    <div className="admin-actions">
                      <button className="btn-ghost btn-sm" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : u.id)}>
                        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Manage
                      </button>
                    </div>
                  </td>
                </tr>
                {expanded && (
                  <tr className="admin-subrow">
                    <td colSpan={canEdit ? 9 : 8}>
                      <ManagePanel u={u} users={users} canEdit={canEdit} isMe={isMe} notify={notify} reload={reload} defaultLimit={defaultLimit} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 && <p className="admin-empty">No users match "{search}".</p>}
    </div>
    </>
  );
}
