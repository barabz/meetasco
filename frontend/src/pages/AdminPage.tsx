import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  ShieldCheck, Users, LayoutGrid, Activity, Search, KeyRound, Trash2,
  ChevronDown, ChevronRight, Infinity as InfinityIcon, UserX, UserCheck, X,
} from 'lucide-react';
import Layout from '../components/Layout';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import type { User } from '../types';

interface AdminUser extends User {
  owned_boards: number;
  joined_boards: number;
}

interface AdminBoard {
  id: number;
  title: string;
  color: string;
  owner: User;
  collaborators: number;
  collaborator_limit: number | null;
  lists: number;
  cards: number;
  created_at: string;
}

interface AdminStats {
  users: number;
  active_users: number;
  suspended_users: number;
  admins: number;
  unlimited_users: number;
  boards: number;
  cards: number;
  completed_cards: number;
  overdue_cards: number;
  active_invites: number;
  boards_at_limit: number;
}

interface BoardMember {
  user: User;
  role: string;
}

type Tab = 'overview' | 'users' | 'boards';

function errMsg(e: unknown, fallback: string) {
  return (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail || fallback;
}

function initials(u: User) {
  const name = u.full_name?.trim() || u.username;
  return name.split(/\s+/).map((w) => w[0] ?? '').join('').slice(0, 2).toUpperCase();
}

function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: () => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`admin-toggle${on ? ' admin-toggle--on' : ''}`}
      onClick={onChange}
      disabled={disabled}
    >
      <span />
    </button>
  );
}

function QuotaBar({ used, limit }: { used: number; limit: number | null }) {
  if (limit === null) {
    return <span className="admin-quota admin-quota--unlimited"><InfinityIcon size={13} /> {used} · unlimited</span>;
  }
  const full = used >= limit;
  return (
    <span className={`admin-quota${full ? ' admin-quota--full' : ''}`}>
      <span className="admin-quota-bar"><span style={{ width: `${Math.min(100, (used / limit) * 100)}%` }} /></span>
      {used}/{limit}
    </span>
  );
}

export default function AdminPage() {
  const { user: me } = useAuth();
  const [tab, setTab] = useState<Tab>('overview');
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [boards, setBoards] = useState<AdminBoard[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);
  const [resetFor, setResetFor] = useState<number | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [expandedBoard, setExpandedBoard] = useState<number | null>(null);
  const [boardMembers, setBoardMembers] = useState<Record<number, BoardMember[]>>({});

  const notify = (msg: string, error = false) => {
    setToast({ msg, error });
    setTimeout(() => setToast(null), 2600);
  };

  const loadAll = async () => {
    const [s, u, b] = await Promise.all([
      api.get('/api/admin/stats'),
      api.get('/api/admin/users'),
      api.get('/api/admin/boards'),
    ]);
    setStats(s.data);
    setUsers(u.data);
    setBoards(b.data);
  };

  useEffect(() => {
    loadAll().finally(() => setLoading(false));
  }, []);

  const updateUser = async (u: AdminUser, changes: Partial<Pick<User, 'is_admin' | 'unlimited_invites' | 'is_active'>>, msg: string) => {
    try {
      const { data } = await api.patch(`/api/admin/users/${u.id}`, changes);
      setUsers((list) => list.map((x) => (x.id === data.id ? data : x)));
      notify(msg);
      loadAll();
    } catch (e) {
      notify(errMsg(e, 'Update failed'), true);
    }
  };

  const grantUnlimitedToOwner = async (ownerId: number) => {
    const owner = users.find((u) => u.id === ownerId);
    if (!owner) return;
    setBoards((list) => list.map((b) => (b.owner.id === ownerId ? { ...b, collaborator_limit: null } : b)));
    await updateUser(owner, { unlimited_invites: true }, `${owner.full_name} can now invite unlimited collaborators`);
  };

  const submitReset = async (u: AdminUser) => {
    try {
      await api.post(`/api/admin/users/${u.id}/reset-password`, { password: newPassword });
      setResetFor(null);
      setNewPassword('');
      notify(`Password reset for @${u.username}`);
    } catch (e) {
      notify(errMsg(e, 'Reset failed'), true);
    }
  };

  const toggleBoardMembers = async (boardId: number) => {
    if (expandedBoard === boardId) { setExpandedBoard(null); return; }
    setExpandedBoard(boardId);
    const { data } = await api.get(`/api/admin/boards/${boardId}/members`);
    setBoardMembers((m) => ({ ...m, [boardId]: data }));
  };

  const removeMember = async (board: AdminBoard, member: BoardMember) => {
    if (!confirm(`Remove ${member.user.full_name} from "${board.title}"?`)) return;
    try {
      await api.delete(`/api/admin/boards/${board.id}/members/${member.user.id}`);
      setBoardMembers((m) => ({ ...m, [board.id]: m[board.id].filter((x) => x.user.id !== member.user.id) }));
      await loadAll();
      notify(`Removed ${member.user.full_name} from ${board.title}`);
    } catch (e) {
      notify(errMsg(e, 'Remove failed'), true);
    }
  };

  const deleteBoard = async (board: AdminBoard) => {
    if (!confirm(`Permanently delete "${board.title}" and all its lists and cards? This cannot be undone.`)) return;
    try {
      await api.delete(`/api/admin/boards/${board.id}`);
      await loadAll();
      notify(`Deleted ${board.title}`);
    } catch (e) {
      notify(errMsg(e, 'Delete failed'), true);
    }
  };

  const q = search.trim().toLowerCase();
  const filteredUsers = useMemo(() => users.filter((u) =>
    !q || u.full_name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)
  ), [users, q]);
  const filteredBoards = useMemo(() => boards.filter((b) =>
    !q || b.title.toLowerCase().includes(q) || b.owner.full_name.toLowerCase().includes(q) || b.owner.username.toLowerCase().includes(q)
  ), [boards, q]);
  const boardsAtLimit = boards.filter((b) => b.collaborator_limit !== null && b.collaborators >= b.collaborator_limit);

  const roleOf = (u: AdminUser) =>
    u.is_admin ? 'System admin' : u.owned_boards > 0 ? 'Board owner' : 'Member';

  return (
    <Layout>
      <div className="admin-page">
        <div className="admin-header">
          <div className="admin-header-title">
            <div className="admin-header-icon"><ShieldCheck size={20} /></div>
            <div>
              <h1>Admin console</h1>
              <p>Manage users, invite permissions and boards across the workspace.</p>
            </div>
          </div>
          {tab !== 'overview' && (
            <div className="admin-search">
              <Search size={14} />
              <input
                placeholder={tab === 'users' ? 'Search users…' : 'Search boards or owners…'}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          )}
        </div>

        <div className="admin-tabs" role="tablist">
          {([
            ['overview', 'Overview', Activity],
            ['users', `Users${users.length ? ` (${users.length})` : ''}`, Users],
            ['boards', `Boards${boards.length ? ` (${boards.length})` : ''}`, LayoutGrid],
          ] as const).map(([key, label, Icon]) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              className={`admin-tab${tab === key ? ' admin-tab--active' : ''}`}
              onClick={() => { setTab(key); setSearch(''); }}
            >
              <Icon size={15} /> {label}
            </button>
          ))}
        </div>

        {loading ? (
          <p className="admin-empty">Loading…</p>
        ) : (
          <>
            {tab === 'overview' && stats && (
              <div className="admin-overview">
                <div className="admin-stats">
                  <div className="admin-stat"><span>Users</span><strong>{stats.users}</strong><small>{stats.active_users} active · {stats.suspended_users} suspended</small></div>
                  <div className="admin-stat"><span>System admins</span><strong>{stats.admins}</strong><small>Full workspace control</small></div>
                  <div className="admin-stat"><span>Unlimited invites</span><strong>{stats.unlimited_users}</strong><small>Others capped at 2 collaborators</small></div>
                  <div className="admin-stat"><span>Boards</span><strong>{stats.boards}</strong><small>{stats.boards_at_limit} at collaborator limit</small></div>
                  <div className="admin-stat"><span>Cards</span><strong>{stats.cards}</strong><small>{stats.completed_cards} completed</small></div>
                  <div className={`admin-stat${stats.overdue_cards ? ' admin-stat--warn' : ''}`}><span>Overdue cards</span><strong>{stats.overdue_cards}</strong><small>Past deadline, not done</small></div>
                  <div className="admin-stat"><span>Active invite links</span><strong>{stats.active_invites}</strong><small>Across all boards</small></div>
                </div>

                <section className="admin-section">
                  <h2>Boards at their collaborator limit</h2>
                  <p className="admin-section-sub">These owners can't add more people until you grant them unlimited invites.</p>
                  {boardsAtLimit.length === 0 ? (
                    <p className="admin-empty">No boards are at their limit.</p>
                  ) : (
                    <div className="admin-list">
                      {boardsAtLimit.map((b) => (
                        <div key={b.id} className="admin-list-row">
                          <span className="admin-dot" style={{ background: b.color }} />
                          <div className="admin-list-main">
                            <strong>{b.title}</strong>
                            <small>Owner: {b.owner.full_name} (@{b.owner.username})</small>
                          </div>
                          <QuotaBar used={b.collaborators} limit={b.collaborator_limit} />
                          <button className="btn-primary btn-sm" onClick={() => grantUnlimitedToOwner(b.owner.id)}>
                            <InfinityIcon size={14} /> Grant unlimited
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            )}

            {tab === 'users' && (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>User</th>
                      <th>Role</th>
                      <th>Boards</th>
                      <th>Unlimited<br />invites</th>
                      <th>System<br />admin</th>
                      <th>Status</th>
                      <th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredUsers.map((u) => {
                      const isMe = u.id === me?.id;
                      return (
                        <tr key={u.id} className={u.is_active === false ? 'admin-row--suspended' : undefined}>
                          <td>
                            <div className="admin-user">
                              <div className="admin-avatar" style={{ background: u.avatar_color }}>{initials(u)}</div>
                              <div>
                                <strong>{u.full_name}{isMe && <span className="admin-you">you</span>}</strong>
                                <small>@{u.username} · {u.email}</small>
                              </div>
                            </div>
                          </td>
                          <td><span className={`admin-role admin-role--${roleOf(u).split(' ')[0].toLowerCase()}`}>{roleOf(u)}</span></td>
                          <td className="admin-muted">{u.owned_boards} owned · {u.joined_boards} joined</td>
                          <td>
                            <Toggle
                              label={`Unlimited invites for ${u.username}`}
                              on={!!u.unlimited_invites || !!u.is_admin}
                              disabled={!!u.is_admin}
                              onChange={() => updateUser(u, { unlimited_invites: !u.unlimited_invites },
                                u.unlimited_invites ? `@${u.username} is back to 2 collaborators per board` : `@${u.username} can now invite unlimited collaborators`)}
                            />
                          </td>
                          <td>
                            <Toggle
                              label={`System admin for ${u.username}`}
                              on={!!u.is_admin}
                              disabled={isMe}
                              onChange={() => updateUser(u, { is_admin: !u.is_admin },
                                u.is_admin ? `@${u.username} is no longer an admin` : `@${u.username} is now a system admin`)}
                            />
                          </td>
                          <td>
                            <span className={`admin-status${u.is_active === false ? ' admin-status--off' : ''}`}>
                              {u.is_active === false ? 'Suspended' : 'Active'}
                            </span>
                          </td>
                          <td>
                            <div className="admin-actions">
                              {resetFor === u.id ? (
                                <form className="admin-reset" onSubmit={(e) => { e.preventDefault(); submitReset(u); }}>
                                  <input
                                    type="password"
                                    autoFocus
                                    placeholder="New password (6+ chars)"
                                    value={newPassword}
                                    onChange={(e) => setNewPassword(e.target.value)}
                                  />
                                  <button className="btn-primary btn-sm" type="submit" disabled={newPassword.length < 6}>Save</button>
                                  <button className="btn-ghost btn-icon" type="button" onClick={() => { setResetFor(null); setNewPassword(''); }}><X size={14} /></button>
                                </form>
                              ) : (
                                <>
                                  <button className="btn-ghost btn-sm" title="Reset password" onClick={() => { setResetFor(u.id); setNewPassword(''); }}>
                                    <KeyRound size={14} /> Reset
                                  </button>
                                  {!isMe && (
                                    u.is_active === false ? (
                                      <button className="btn-ghost btn-sm" onClick={() => updateUser(u, { is_active: true }, `@${u.username} reactivated`)}>
                                        <UserCheck size={14} /> Reactivate
                                      </button>
                                    ) : (
                                      <button className="btn-ghost btn-sm admin-danger" onClick={() => confirm(`Suspend @${u.username}? They won't be able to sign in.`) && updateUser(u, { is_active: false }, `@${u.username} suspended`)}>
                                        <UserX size={14} /> Suspend
                                      </button>
                                    )
                                  )}
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {filteredUsers.length === 0 && <p className="admin-empty">No users match "{search}".</p>}
              </div>
            )}

            {tab === 'boards' && (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Board</th>
                      <th>Owner</th>
                      <th>Collaborators</th>
                      <th>Lists / cards</th>
                      <th>Created</th>
                      <th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredBoards.map((b) => {
                      const full = b.collaborator_limit !== null && b.collaborators >= b.collaborator_limit;
                      const open = expandedBoard === b.id;
                      return (
                        <Fragment key={b.id}>
                          <tr>
                            <td>
                              <button className="admin-board-name" onClick={() => toggleBoardMembers(b.id)}>
                                {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                <span className="admin-dot" style={{ background: b.color }} />
                                <strong>{b.title}</strong>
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
                                {full && (
                                  <button className="btn-ghost btn-sm" onClick={() => grantUnlimitedToOwner(b.owner.id)}>
                                    <InfinityIcon size={14} /> Unlimited
                                  </button>
                                )}
                                <button className="btn-ghost btn-sm admin-danger" onClick={() => deleteBoard(b)}>
                                  <Trash2 size={14} /> Delete
                                </button>
                              </div>
                            </td>
                          </tr>
                          {open && (
                            <tr className="admin-subrow">
                              <td colSpan={6}>
                                {!boardMembers[b.id] ? (
                                  <span className="admin-muted">Loading members…</span>
                                ) : (
                                  <div className="admin-member-chips">
                                    {boardMembers[b.id].map((m) => (
                                      <span key={m.user.id} className="admin-member-chip">
                                        <span className="admin-avatar admin-avatar--xs" style={{ background: m.user.avatar_color }}>{initials(m.user)}</span>
                                        {m.user.full_name}
                                        <em>{m.role}</em>
                                        {m.role !== 'owner' && (
                                          <button title={`Remove ${m.user.full_name}`} onClick={() => removeMember(b, m)}><X size={12} /></button>
                                        )}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
                {filteredBoards.length === 0 && <p className="admin-empty">No boards match "{search}".</p>}
              </div>
            )}
          </>
        )}

        {toast && <div className={`admin-toast${toast.error ? ' admin-toast--error' : ''}`}>{toast.msg}</div>}
      </div>
    </Layout>
  );
}
