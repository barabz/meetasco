import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, AtSign, UserPlus, MessageSquare, Clock, AlertTriangle, Megaphone, Gauge, Crown, GitMerge, MessageSquareHeart } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow, parseISO } from 'date-fns';
import type { AppNotification } from '../types';
import api from '../api/client';

const ICONS: Record<string, React.ReactNode> = {
  assigned: <UserPlus size={14} />,
  mention: <AtSign size={14} />,
  comment: <MessageSquare size={14} />,
  due_soon: <Clock size={14} />,
  overdue: <AlertTriangle size={14} />,
  announcement: <Megaphone size={14} />,
  limit_request: <Gauge size={14} />,
  duplicate_found: <GitMerge size={14} />,
  duplicate_merged: <GitMerge size={14} />,
  feedback_update: <MessageSquareHeart size={14} />,
  limit_approved: <Gauge size={14} />,
  limit_denied: <Gauge size={14} />,
  ownership: <Crown size={14} />,
};

export default function NotificationBell() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AppNotification[]>([]);
  const wrapRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get<AppNotification[]>('/api/notifications');
      setItems(data);
    } catch { /* keep the previous list */ }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const unread = items.filter((n) => !n.is_read).length;

  const markAll = async () => {
    setItems((prev) => prev.map((n) => ({ ...n, is_read: true })));
    await api.post('/api/notifications/read-all');
  };

  const openItem = async (n: AppNotification) => {
    setOpen(false);
    if (!n.is_read) {
      setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, is_read: true } : x)));
      api.post(`/api/notifications/${n.id}/read`).catch(() => undefined);
    }
    if (n.type === 'limit_request') { navigate('/admin', { state: { tab: 'requests' } }); return; }
    if (n.type === 'feedback_update') { navigate('/feedback'); return; }
    if (n.type === 'duplicate_found' && n.board_id) { navigate(`/boards/${n.board_id}`, { state: { openTool: 'duplicates' } }); return; }
    if (n.board_id) navigate(`/boards/${n.board_id}`, { state: { openCardId: n.card_id } });
  };

  return (
    <div className="notif-wrap" ref={wrapRef}>
      <button
        className="theme-toggle-btn notif-btn"
        onClick={() => { setOpen((v) => !v); if (!open) load(); }}
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
      >
        <Bell size={16} />
        {unread > 0 && <span className="notif-badge">{unread > 9 ? '9+' : unread}</span>}
      </button>

      {open && (
        <div className="notif-panel" role="dialog" aria-label="Notifications">
          <div className="notif-head">
            <strong>Notifications</strong>
            <button className="notif-markall" onClick={markAll} disabled={unread === 0}>
              <CheckCheck size={13} /> Mark all read
            </button>
          </div>
          <div className="notif-list">
            {items.length === 0 && <p className="panel-empty">You're all caught up.</p>}
            {items.map((n) => (
              <button key={n.id} className={`notif-item${n.is_read ? '' : ' is-unread'}`} onClick={() => openItem(n)}>
                <span className={`notif-icon notif-icon--${n.type}`}>{ICONS[n.type] ?? <Bell size={14} />}</span>
                <span className="notif-text">
                  <span>{n.message}</span>
                  <time>{formatDistanceToNow(parseISO(n.created_at), { addSuffix: true })}</time>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
