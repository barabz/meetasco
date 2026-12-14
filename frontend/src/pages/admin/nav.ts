import { Activity, Users, LayoutGrid, Inbox, ScrollText, BarChart3, HardDrive, Settings, MessageSquareHeart, DatabaseBackup } from 'lucide-react';

export type AdminTab = 'overview' | 'users' | 'boards' | 'requests' | 'feedback' | 'audit' | 'analytics' | 'storage' | 'backups' | 'settings';

/** Admin sections, in sidebar order: overview → people → content → insight → system. */
export const ADMIN_TABS: { key: AdminTab; label: string; icon: typeof Activity; title: string; sub: string }[] = [
  { key: 'overview', label: 'Overview', icon: Activity, title: 'Overview', sub: 'Health of the workspace at a glance.' },
  { key: 'users', label: 'Users', icon: Users, title: 'Users', sub: 'Accounts, roles, plans and collaborator limits.' },
  { key: 'requests', label: 'Requests', icon: Inbox, title: 'Limit requests', sub: 'Owners asking for more room on their boards.' },
  { key: 'feedback', label: 'Feedback', icon: MessageSquareHeart, title: 'User feedback', sub: 'Bug reports and suggestions sent from the Feedback page.' },
  { key: 'boards', label: 'Boards', icon: LayoutGrid, title: 'Boards', sub: 'Every board, its owner, members and capacity.' },
  { key: 'storage', label: 'Storage', icon: HardDrive, title: 'Storage', sub: 'Attachments by board and uploader.' },
  { key: 'analytics', label: 'Analytics', icon: BarChart3, title: 'Analytics', sub: 'Activity, sign-ins and growth over time.' },
  { key: 'audit', label: 'Audit log', icon: ScrollText, title: 'Audit log', sub: 'Who did what, and when.' },
  { key: 'backups', label: 'Backups', icon: DatabaseBackup, title: 'Backups', sub: 'Full copies of the database you can download or restore.' },
  { key: 'settings', label: 'Settings', icon: Settings, title: 'Settings', sub: 'Limits, pricing, announcements and defaults.' },
];

export const isAdminTab = (t: string | undefined): t is AdminTab => !!t && ADMIN_TABS.some((x) => x.key === t);
