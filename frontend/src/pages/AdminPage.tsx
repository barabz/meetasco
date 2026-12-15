import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { ADMIN_TABS, isAdminTab, type AdminTab } from './admin/nav';
import {
  ShieldCheck, Users, LayoutGrid, Activity, Search, Inbox, ScrollText,
  BarChart3, HardDrive, Settings, Eye,
} from 'lucide-react';
import Layout from '../components/Layout';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import {
  type AdminUser, type AdminBoard, type AdminStats, errMsg,
} from './admin/shared';
import UsersTab from './admin/UsersTab';
import BoardsTab from './admin/BoardsTab';
import RequestsTab from './admin/RequestsTab';
import AuditTab from './admin/AuditTab';
import AnalyticsTab from './admin/AnalyticsTab';
import StorageTab from './admin/StorageTab';
import SettingsTab from './admin/SettingsTab';
import FeedbackTab from './admin/FeedbackTab';
import BackupsTab from './admin/BackupsTab';
import OverviewTab from './admin/OverviewTab';
import Loader from '../components/Loader';
import '../admin.css';

type Tab = AdminTab;

export default function AdminPage() {
  const { user: me } = useAuth();
  const location = useLocation();
  const canEdit = !!me?.is_admin;   // support admins get a read-only console
  const navigate = useNavigate();
  const params = useParams<{ tab?: string }>();
  const stateTab = (location.state as { tab?: Tab } | null)?.tab;
  const tab: Tab = isAdminTab(params.tab) ? params.tab : stateTab ?? 'overview';
  const setTab = (t: Tab) => navigate(`/admin/${t}`);
  const meta = ADMIN_TABS.find((t) => t.key === tab)!;
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [boards, setBoards] = useState<AdminBoard[]>([]);
  const [loading, setLoading] = useState(true);
  // search box is per section: switching sections starts with an empty search
  const [searchBox, setSearchBox] = useState<{ tab: string; q: string }>({ tab: '', q: '' });
  const search = searchBox.tab === tab ? searchBox.q : '';
  const setSearch = (q: string) => setSearchBox({ tab, q });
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
      await api.patch(`/api/admin/users/${ownerId}`, { pro_days: 30 });
      await loadAll();
      notify(`${name} got 30 days of Pro (unlimited collaborators)`);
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
            <div className="admin-header-icon"><meta.icon size={19} /></div>
            <div>
              <span className="admin-crumb"><ShieldCheck size={12} /> Admin</span>
              <h1>{meta.title}</h1>
              <p>{meta.sub}</p>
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

        <div className="admin-tabs admin-tabs--mobile" role="tablist">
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

        {loading && (tab === 'users' || tab === 'boards') ? (
          <Loader label="Loading" />
        ) : (
          <>
            {tab === 'overview' && <OverviewTab canEdit={canEdit} boardsAtLimit={boardsAtLimit} onGrantPro={grantUnlimitedToOwner} />}

            {tab === 'users' && <UsersTab users={users} search={search} canEdit={canEdit} notify={notify} reload={loadAll} defaultLimit={defaultLimit} />}
            {tab === 'boards' && <BoardsTab boards={boards} users={users} search={search} canEdit={canEdit} notify={notify} reload={loadAll} />}
            {tab === 'requests' && <RequestsTab canEdit={canEdit} notify={notify} defaultLimit={defaultLimit} onChanged={loadAll} />}
            {tab === 'audit' && <AuditTab canEdit={canEdit} notify={notify} />}
            {tab === 'analytics' && <AnalyticsTab canEdit={canEdit} notify={notify} />}
            {tab === 'storage' && <StorageTab canEdit={canEdit} notify={notify} />}
            {tab === 'settings' && <SettingsTab canEdit={canEdit} notify={notify} />}
            {tab === 'feedback' && <FeedbackTab canEdit={canEdit} notify={notify} />}
            {tab === 'backups' && <BackupsTab canEdit={canEdit} notify={notify} />}
          </>
        )}

        {toast && <div className={`admin-toast${toast.error ? ' admin-toast--error' : ''}`}>{toast.msg}</div>}
      </div>
    </Layout>
  );
}
