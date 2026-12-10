import { Infinity as InfinityIcon } from 'lucide-react';
import { formatDistanceToNow, parseISO } from 'date-fns';
import api from '../../api/client';
import type { User } from '../../types';

export interface AdminUser extends User {
  owned_boards: number;
  joined_boards: number;
  effective_limit: number | null;
  last_login_at: string | null;
}

export interface AdminBoard {
  id: number;
  title: string;
  color: string;
  owner: User;
  collaborators: number;
  collaborator_limit: number | null;
  lists: number;
  cards: number;
  created_at: string;
  is_archived: boolean;
  is_demo?: boolean;
}

export interface AdminStats {
  users: number;
  active_users: number;
  suspended_users: number;
  admins: number;
  support_admins: number;
  unlimited_users: number;
  boards: number;
  archived_boards: number;
  cards: number;
  completed_cards: number;
  overdue_cards: number;
  active_invites: number;
  boards_at_limit: number;
  pending_requests: number;
  storage_bytes: number;
  default_limit: number;
}

export interface LimitRequest {
  id: number;
  status: 'pending' | 'approved' | 'denied';
  message: string;
  created_at: string;
  resolved_at: string | null;
  board_id: number | null;
  board_title: string;
  user: User;
}

/** Props every admin tab receives. */
export interface TabProps {
  /** false for read-only support admins */
  canEdit: boolean;
  notify: (msg: string, error?: boolean) => void;
}

export function errMsg(e: unknown, fallback: string) {
  return (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail || fallback;
}

export function initials(u: Pick<User, 'full_name' | 'username'>) {
  const name = u.full_name?.trim() || u.username;
  return name.split(/\s+/).map((w) => w[0] ?? '').join('').slice(0, 2).toUpperCase();
}

export function timeAgo(iso: string | null | undefined) {
  if (!iso) return 'Never';
  return formatDistanceToNow(parseISO(iso), { addSuffix: true });
}

export function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export async function downloadExport(path: string, filename: string) {
  const res = await api.get(path, { responseType: 'blob' });
  const url = URL.createObjectURL(res.data as Blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: () => void; disabled?: boolean; label: string }) {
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

export function QuotaBar({ used, limit }: { used: number; limit: number | null }) {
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

export function LimitLabel({ u }: { u: AdminUser }) {
  if (u.effective_limit === null) return <span className="admin-quota admin-quota--unlimited"><InfinityIcon size={13} /> Unlimited</span>;
  const custom = u.collaborator_limit != null;
  return <span className="admin-muted">{u.effective_limit} {custom ? <em className="adm-tag">custom</em> : <em className="adm-tag adm-tag--dim">default</em>}</span>;
}
