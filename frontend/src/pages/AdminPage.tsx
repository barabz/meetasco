import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  ShieldCheck, Users, LayoutGrid, Activity, Search, Infinity as InfinityIcon, Inbox, ScrollText,
  BarChart3, HardDrive, Settings, Eye,
} from 'lucide-react';
import Layout from '../components/Layout';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import {
  type AdminUser, type AdminBoard, type AdminStats, QuotaBar, errMsg, fmtBytes,
} from './admin/shared';
import UsersTab from './admin/UsersTab';
import BoardsTab from './admin/BoardsTab';
import RequestsTab from './admin/RequestsTab';
import AuditTab from './admin/AuditTab';
import AnalyticsTab from './admin/AnalyticsTab';
import StorageTab from './admin/StorageTab';
import SettingsTab from './admin/SettingsTab';

type Tab = 'overview' | 'users' | 'boards' | 'requests' | 'audit' | 'analytics' | 'storage' | 'settings';

export default function AdminPage() {
  const { user: me } = useAuth();
  const location = useLocation();
  const canEdit = !!me?.is_admin;   // support admins get a read-only console
  const [tab, setTab] = useState<Tab>((location.state as { tab?: Tab } | null)?.tab ?? 'overview');
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [boards, setBoards] = useState<AdminBoard[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);

  const notify = useCallback((msg: string, error = false) => {
    setToast({ msg, error });
    setTimeout(() => setToast(null), 2800);
  }, []);

  const loadAll = useCallback(async () => {
    const [s, u, b] = await Promise.all([
      api.get('/api/admin/stats'),
      api.get('/api/admin/users'),
      api.get('/api/admin/boards'),
    ]);
    setStats(s.data);
    setUsers(u.data);
    setBoards(b.data);
  }, []);

  useEffect(() => { loadAll().finally(() => setLoading(false)); }, [loadAll]);

  const grantUnlimitedToOwner = async (ownerId: number, name: string) => {
    try {
      await api.patch(`/api/admin/users/${ownerId}`, { unlimited_invites: true });
      await loadAll();
      notify(`${name} can now have unlimited collaborators`);
    } catch (e) { notify(errMsg(e, 'Update failed'), true); }
  };

  const boardsAtLimit = boards.filter((b) => !b.is_archived && b.collaborator_limit !== null && b.collaborators >= b.collaborator_limit);
  const defaultLimit = stats?.default_limit ?? 20;
  const pending = stats?.pending_requests ?? 0;

  const tabs: [Tab, string, typeof Activity, number?][] = [
    ['overview', 'Overview', Activity],
    ['users', `Users${users.length ? ` (${users.length})` : ''}`, Users],
    ['boards', `Boards${boards.length ? ` (${boards.length})` : ''}`, LayoutGrid],
    ['requests', 'Requests', Inbox, pending],
    ['audit', 'Audit log', ScrollText],
    ['analytics', 'Analytics', BarChart3],
    ['storage', 'Storage', HardDrive],
    ['settings', 'Settings', Settings],
  ];

  return (
    <Layout>
      <div className="admin-page">
        <div className="admin-header">
          <div className="admin-header-title">
            <div className="admin-header-icon"><ShieldCheck size={20} /></div>
            <div>
              <h1>Admin console</h1>
              <p>Manage users, limits, boards and system settings across the workspace.</p>
            </div>
          </div>
          {(tab === 'users' || tab === 'boards') && (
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

        {!canEdit && (
          <div className="adm-readonly" role="note"><Eye size={14} /> You have read-only support access. You can look around and export, but not change anything.</div>
        )}

        <div className="admin-tabs" role="tablist">
          {tabs.map(([key, label, Icon, badge]) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              className={`admin-tab${tab === key ? ' admin-tab--active' : ''}`}
              onClick={() => { setTab(key); setSearch(''); }}
            >
              <Icon size={15} /> {label}
              {!!badge && <span className="adm-badge">{badge}</span>}
            </button>
          ))}
        </div>

        {loading ? (
          <p className="admin-empty">Loading…</p>
        ) : (
          <>
            {tab === 'overview' && stats && (
              <div className="admin-overview">
                {pending > 0 && (
                  <button className="adm-alert" onClick={() => setTab('requests')}>
                    <Inbox size={16} />
                    <span><strong>{pending} collaborator-limit request{pending === 1 ? '' : 's'}</strong> waiting for review</span>
                    <em>Review →</em>
                  </button>
                )}
                <div className="admin-stats">
                  <div className="admin-stat"><span>Users</span><strong>{stats.users}</strong><small>{stats.active_users} active · {stats.suspended_users} suspended</small></div>
                  <div className="admin-stat"><span>Admins</span><strong>{stats.admins}</strong><small>{stats.support_admins} read-only support</small></div>
                  <div className="admin-stat"><span>Unlimited invites</span><strong>{stats.unlimited_users}</strong><small>Everyone else is capped at {stats.default_limit} unless customised</small></div>
                  <div className="admin-stat"><span>Boards</span><strong>{stats.boards}</strong><small>{stats.boards_at_limit} at limit · {stats.archived_boards} archived</small></div>
                  <div className="admin-stat"><span>Cards</span><strong>{stats.cards}</strong><small>{stats.completed_cards} completed</small></div>
                  <div className={`admin-stat${stats.overdue_cards ? ' admin-stat--warn' : ''}`}><span>Overdue cards</span><strong>{stats.overdue_cards}</strong><small>Past deadline, not done</small></div>
                  <div className="admin-stat"><span>Active invite links</span><strong>{stats.active_invites}</strong><small>Across all boards</small></div>
                  <div className="admin-stat"><span>Storage used</span><strong>{fmtBytes(stats.storage_bytes)}</strong><small>Attachments</small></div>
                </div>

                <section className="admin-section">
                  <h2>Boards at their collaborator limit</h2>
                  <p className="admin-section-sub">Invites and members share one limit. These owners can't add anyone else until you raise it.</p>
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
                          {canEdit && (
                            <button className="btn-primary btn-sm" onClick={() => grantUnlimitedToOwner(b.owner.id, b.owner.full_name)}>
                              <InfinityIcon size={14} /> Grant unlimited
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            )}

            {tab === 'users' && <UsersTab users={users} search={search} canEdit={canEdit} notify={notify} reload={loadAll} defaultLimit={defaultLimit} />}
            {tab === 'boards' && <BoardsTab boards={boards} users={users} search={search} canEdit={canEdit} notify={notify} reload={loadAll} />}
            {tab === 'requests' && <RequestsTab canEdit={canEdit} notify={notify} defaultLimit={defaultLimit} onChanged={loadAll} />}
            {tab === 'audit' && <AuditTab canEdit={canEdit} notify={notify} />}
            {tab === 'analytics' && <AnalyticsTab canEdit={canEdit} notify={notify} />}
            {tab === 'storage' && <StorageTab canEdit={canEdit} notify={notify} />}
            {tab === 'settings' && <SettingsTab canEdit={canEdit} notify={notify} />}
          </>
        )}

        {toast && <div className={`admin-toast${toast.error ? ' admin-toast--error' : ''}`}>{toast.msg}</div>}
      </div>
    </Layout>
  );
}
