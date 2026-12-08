import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { Link2, X, Copy, Check, Plus, Trash2, Settings, Flag, History, Archive, Images, Columns3, Table2, Pencil, ArrowUpDown, ArchiveX } from 'lucide-react';
import type { Board, Card, User, BoardPermission, UserPerms, Priority, Activity } from '../types';
import api from '../api/client';
import Layout from '../components/Layout';
import KanbanBoard from '../components/KanbanBoard';
import BoardTable from '../components/BoardTable';
import CardModal from '../components/CardModal';
import PermissionsModal from '../components/PermissionsModal';
import PriorityManager from '../components/PriorityManager';
import ActivityFeed from '../components/ActivityFeed';
import ArchivePanel from '../components/ArchivePanel';
import MediaPanel from '../components/MediaPanel';
import BoardToolbar, { emptyFilters, buildCardFilter, filtersActive } from '../components/BoardToolbar';
import type { BoardFilters } from '../components/BoardToolbar';
import { trackBoardView } from './HomePage';
import { useWebSocket } from '../hooks/useWebSocket';
import type { WsMessage } from '../hooks/useWebSocket';

interface BoardInvite {
  id: number;
  token: string;
  max_uses: number | null;
  uses_count: number;
  expires_at: string | null;
  is_active: boolean;
  created_at: string;
}

type SortBy = 'manual' | 'due' | 'priority' | 'title' | 'newest';

interface BoardMember {
  user: User;
  role: string;
}

const FULL_PERMS: UserPerms = {
  can_add_list: true,
  can_delete_list: true,
  can_add_card: true,
  can_delete_card: true,
  can_edit_card: true,
  can_assign_members: true,
  can_manage_labels: true,
  can_manage_members: true,
};

const AVATAR_COLORS = ['#D97757', '#5A90A8', '#7B8C60', '#B85040', '#C46644', '#8B7355'];

function avatarColor(userId: number) {
  return AVATAR_COLORS[userId % AVATAR_COLORS.length];
}

function userInitials(user: User) {
  const name = user.full_name?.trim() || user.username || '';
  return name.split(/[\s_-]/).map(w => w[0] ?? '').join('').slice(0, 2).toUpperCase() || '?';
}

export default function BoardDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [board, setBoard] = useState<Board | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [boardMembers, setBoardMembers] = useState<BoardMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<'kanban' | 'table'>(() => (localStorage.getItem('taskboard_view') === 'table' ? 'table' : 'kanban'));
  const [sortBy, setSortBy] = useState<SortBy>('manual');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [addingTask, setAddingTask] = useState(false);
  const changeView = (v: 'kanban' | 'table') => { setView(v); localStorage.setItem('taskboard_view', v); };
  const [selectedCard, setSelectedCard] = useState<Card | null>(null);
  const [invitePanelOpen, setInvitePanelOpen] = useState(false);
  const [permsPanelOpen, setPermsPanelOpen] = useState(false);
  const [activeMemberId, setActiveMemberId] = useState<number | null>(null);
  const [invites, setInvites] = useState<BoardInvite[]>([]);
  const [quota, setQuota] = useState<{ used: number; limit: number | null } | null>(null);
  const [inviteError, setInviteError] = useState('');
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<BoardPermission[]>([]);
  const [myRole, setMyRole] = useState<string>('member');
  const [filters, setFilters] = useState<BoardFilters>(emptyFilters);
  const [tool, setTool] = useState<'priorities' | 'activity' | 'archive' | 'media' | null>(null);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);

  const inviteRef = useRef<HTMLDivElement>(null);
  const permsRef = useRef<HTMLDivElement>(null);
  const avatarsRef = useRef<HTMLDivElement>(null);

  const currentUser: User | null = (() => {
    try { return JSON.parse(localStorage.getItem('taskboard_user') || 'null'); } catch { return null; }
  })();

  const isOwner = board ? board.owner_id === currentUser?.id : false;

  const userPerms: UserPerms = (() => {
    if (!currentUser || currentUser.is_admin) return FULL_PERMS;
    if (myRole === 'owner' || myRole === 'admin') return FULL_PERMS;
    const perm = permissions.find(p => p.role === 'member');
    if (!perm) return FULL_PERMS;
    return {
      can_add_list: perm.can_add_list,
      can_delete_list: perm.can_delete_list,
      can_add_card: perm.can_add_card,
      can_delete_card: perm.can_delete_card,
      can_edit_card: perm.can_edit_card,
      can_assign_members: perm.can_assign_members,
      can_manage_labels: perm.can_manage_labels,
      can_manage_members: perm.can_manage_members,
    };
  })();

  useEffect(() => {
    const openCardId = (location.state as { openCardId?: number } | null)?.openCardId ?? null;
    if (openCardId) window.history.replaceState({}, '');

    Promise.all([
      api.get(`/api/boards/${id}`),
      api.get('/api/users'),
      api.get(`/api/boards/${id}/members`),
      api.get(`/api/boards/${id}/permissions`),
    ]).then(([boardRes, usersRes, membersRes, permsRes]) => {
      const b: Board = boardRes.data;
      setBoard(b);
      setUsers(usersRes.data);
      setBoardMembers(membersRes.data);
      setLoading(false);
      trackBoardView(b.id, b.title, b.color);
      const me = membersRes.data.find((m: BoardMember) => m.user.id === currentUser?.id);
      if (me) setMyRole(me.role);
      setPermissions(permsRes.data);
      if (openCardId !== null) {
        const card = b.lists.flatMap((l) => l.cards).find((c) => c.id === openCardId);
        if (card) setSelectedCard(card);
      }
    }).catch(() => navigate('/'));
  }, [id, navigate]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (invitePanelOpen && inviteRef.current && !inviteRef.current.contains(e.target as Node)) {
        setInvitePanelOpen(false);
      }
      if (permsPanelOpen && permsRef.current && !permsRef.current.contains(e.target as Node)) {
        setPermsPanelOpen(false);
      }
      if (tool && toolsRef.current && !toolsRef.current.contains(e.target as Node)) {
        setTool(null);
      }
      if (activeMemberId !== null && avatarsRef.current && !avatarsRef.current.contains(e.target as Node)) {
        setActiveMemberId(null);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [invitePanelOpen, permsPanelOpen, activeMemberId, tool]);

  const handleWsMessage = useCallback((msg: WsMessage) => {
    setBoard((b) => {
      if (!b) return b;
      switch (msg.type) {
        case 'board_updated': {
          const d = msg.data as Board;
          return { ...b, title: d.title, description: d.description, color: d.color };
        }
        case 'list_created': {
          const d = msg.data as { id: number; title: string; position: number; board_id: number; cards: Card[]; created_at: string };
          if (b.lists.find(l => l.id === d.id)) return b;
          return { ...b, lists: [...b.lists, { ...d, cards: [] }] };
        }
        case 'list_updated': {
          const d = msg.data as { id: number; title: string; position: number };
          return { ...b, lists: b.lists.map(l => l.id === d.id ? { ...l, title: d.title, position: d.position } : l) };
        }
        case 'list_deleted': {
          return { ...b, lists: b.lists.filter(l => l.id !== (msg.list_id as number)) };
        }
        case 'lists_reordered': {
          const ids = msg.list_ids as number[];
          const ordered = ids.map((lid, i) => {
            const l = b.lists.find(x => x.id === lid);
            return l ? { ...l, position: i } : null;
          }).filter(Boolean) as typeof b.lists;
          return { ...b, lists: ordered };
        }
        case 'card_created': {
          const d = msg.data as Card;
          return {
            ...b,
            lists: b.lists.map(l => l.id === d.list_id && !l.cards.find(c => c.id === d.id)
              ? { ...l, cards: [...l.cards, d] }
              : l
            ),
          };
        }
        case 'card_updated': {
          const d = msg.data as Card;
          return {
            ...b,
            lists: b.lists.map(l => ({
              ...l,
              cards: l.cards
                .filter(c => !(c.id === d.id && l.id !== d.list_id))
                .map(c => c.id === d.id ? d : c)
                .concat(l.id === d.list_id && !l.cards.find(c => c.id === d.id) ? [d] : []),
            })),
          };
        }
        case 'card_deleted': {
          const cardId = msg.card_id as number;
          return { ...b, lists: b.lists.map(l => ({ ...l, cards: l.cards.filter(c => c.id !== cardId) })) };
        }
        case 'cards_reordered': {
          const listId = msg.list_id as number;
          const ids = msg.card_ids as number[];
          const allCards = b.lists.flatMap(l => l.cards);
          return {
            ...b,
            lists: b.lists.map(l => {
              if (l.id !== listId) {
                return { ...l, cards: l.cards.filter(c => !ids.includes(c.id)) };
              }
              const ordered = ids.map((cid, i) => {
                const c = allCards.find(x => x.id === cid);
                return c ? { ...c, position: i, list_id: listId } : null;
              }).filter(Boolean) as Card[];
              return { ...l, cards: ordered };
            }),
          };
        }
        case 'label_created': {
          const d = msg.data as typeof b.labels[0];
          if (b.labels.find(l => l.id === d.id)) return b;
          return { ...b, labels: [...b.labels, d] };
        }
        case 'label_updated': {
          const d = msg.data as typeof b.labels[0];
          return { ...b, labels: b.labels.map(l => l.id === d.id ? d : l) };
        }
        case 'priority_created': {
          const d = msg.data as Priority;
          if (b.priorities?.find(p => p.id === d.id)) return b;
          return { ...b, priorities: [...(b.priorities ?? []), d] };
        }
        case 'priority_updated': {
          const d = msg.data as Priority;
          return {
            ...b,
            priorities: (b.priorities ?? []).map(p => p.id === d.id ? d : p),
            lists: b.lists.map(l => ({ ...l, cards: l.cards.map(c => c.priority_id === d.id ? { ...c, priority: d } : c) })),
          };
        }
        case 'priority_deleted': {
          const pid = msg.priority_id as number;
          return {
            ...b,
            priorities: (b.priorities ?? []).filter(p => p.id !== pid),
            lists: b.lists.map(l => ({ ...l, cards: l.cards.map(c => c.priority_id === pid ? { ...c, priority_id: null, priority: null } : c) })),
          };
        }
        case 'label_deleted': {
          const labelId = msg.label_id as number;
          return { ...b, labels: b.labels.filter(l => l.id !== labelId) };
        }
        default:
          return b;
      }
    });

    if (msg.type === 'permissions_updated') {
      const d = msg.data as BoardPermission;
      setPermissions(prev => prev.map(p => p.role === d.role ? d : p));
    }

    if (msg.type === 'card_updated' || msg.type === 'card_deleted') {
      setSelectedCard(prev => {
        if (!prev) return prev;
        if (msg.type === 'card_deleted' && (msg.card_id as number) === prev.id) return null;
        if (msg.type === 'card_updated') {
          const d = msg.data as Card;
          if (d.id === prev.id) return d;
        }
        return prev;
      });
    }
  }, []);

  useWebSocket(board?.id, handleWsMessage);

  const handleCardUpdated = (updated: Card) => {
    setBoard((b) => {
      if (!b) return b;
      return {
        ...b,
        lists: b.lists.map((l) => ({
          ...l,
          cards: l.cards
            .filter((c) => !(c.id === updated.id && l.id !== updated.list_id))
            .map((c) => (c.id === updated.id ? updated : c))
            .concat(l.id === updated.list_id && !l.cards.find((c) => c.id === updated.id) ? [updated] : []),
        })),
      };
    });
    setSelectedCard(updated);
  };

  const openInvitePanel = async () => {
    const opening = !invitePanelOpen;
    setInvitePanelOpen(opening);
    if (opening) {
      setInviteError('');
      const [inv, q] = await Promise.all([
        api.get(`/api/boards/${id}/invites`),
        api.get(`/api/boards/${id}/collaborator-quota`),
      ]);
      setInvites(inv.data);
      setQuota(q.data);
    }
  };

  const createInvite = async () => {
    setInviteError('');
    try {
      const r = await api.post(`/api/boards/${id}/invites`, {});
      setInvites((prev) => [...prev, r.data]);
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      setInviteError(msg || 'Could not create invite link.');
    }
  };

  const boardFull = quota !== null && quota.limit !== null && quota.used >= quota.limit;

  const [requestState, setRequestState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const requestMoreRoom = async () => {
    setRequestState('sending');
    try {
      await api.post('/api/limit-requests', { board_id: Number(id), message: `Board is at its limit of ${quota?.limit} collaborators.` });
      setRequestState('sent');
    } catch (e) {
      const status = (e as { response?: { status?: number } })?.response?.status;
      if (status === 409) setRequestState('sent');
      else { setRequestState('idle'); setInviteError((e as { response?: { data?: { detail?: string } } })?.response?.data?.detail || 'Could not send the request.'); }
    }
  };

  const revokeInvite = async (inviteId: number) => {
    await api.delete(`/api/boards/${id}/invites/${inviteId}`);
    setInvites((prev) => prev.map((inv) => inv.id === inviteId ? { ...inv, is_active: false } : inv));
  };

  const copyInviteLink = (token: string) => {
    const url = `${window.location.origin}/invite/${token}`;
    navigator.clipboard.writeText(url);
    setCopiedToken(token);
    setTimeout(() => setCopiedToken(null), 2000);
  };

  const reloadBoard = async () => {
    const { data } = await api.get<Board>(`/api/boards/${id}`);
    setBoard(data);
  };

  const openTool = async (t: 'priorities' | 'activity' | 'archive' | 'media') => {
    const next = tool === t ? null : t;
    setTool(next);
    if (next === 'activity') {
      setActivityLoading(true);
      try {
        const { data } = await api.get<Activity[]>(`/api/boards/${id}/activity?limit=150`);
        setActivity(data);
      } finally { setActivityLoading(false); }
    }
  };

  const archiveBoard = async () => {
    if (!board || !confirm(`Archive "${board.title}"? It will be hidden from your boards, and you can restore it later.`)) return;
    await api.post(`/api/boards/${board.id}/archive`);
    navigate('/');
  };

  const handleCardArchived = (cardId: number) => {
    setBoard((b) => b ? { ...b, lists: b.lists.map((l) => ({ ...l, cards: l.cards.filter((c) => c.id !== cardId) })) } : b);
    setSelectedCard(null);
  };

  const handleCardDeleted = (cardId: number) => {
    setBoard((b) => {
      if (!b) return b;
      return { ...b, lists: b.lists.map((l) => ({ ...l, cards: l.cards.filter((c) => c.id !== cardId) })) };
    });
    setSelectedCard(null);
  };

  if (loading) {
    return (
      <Layout collapseSidebar boardsPanel>
        <div className="loading-state">Loading board...</div>
      </Layout>
    );
  }

  if (!board) return null;

  const activeMember = boardMembers.find(m => m.user.id === activeMemberId);
  const activeMemberCards = activeMemberId !== null
    ? board.lists.flatMap(l =>
        l.cards.filter(c => c.members?.some((a: User) => a.id === activeMemberId))
      )
    : [];

  const cardFilter = buildCardFilter(filters, currentUser?.id);
  const taskTotal = board.lists.reduce((n, l) => n + l.cards.length, 0);
  const deadlines = board.lists.flatMap((l) => l.cards).filter((c) => c.deadline).map((c) => new Date(c.deadline!).getTime());
  const fmtDay = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'long', day: '2-digit', year: 'numeric' });
  const timeline = deadlines.length ? `${fmtDay(Math.min(...deadlines))} – ${fmtDay(Math.max(...deadlines))}` : '';
  const prioPos = (c: Card) => c.priority?.position ?? 999;
  const cardSort: ((a: Card, b: Card) => number) | undefined =
    sortBy === 'due' ? (a, b) => (a.deadline ? +new Date(a.deadline) : Infinity) - (b.deadline ? +new Date(b.deadline) : Infinity)
    : sortBy === 'priority' ? (a, b) => prioPos(a) - prioPos(b)
    : sortBy === 'title' ? (a, b) => a.title.localeCompare(b.title)
    : sortBy === 'newest' ? (a, b) => +new Date(b.created_at) - +new Date(a.created_at)
    : undefined;

  const saveTitle = async () => {
    const t = titleDraft.trim();
    setEditingTitle(false);
    if (!t || t === board.title) return;
    try {
      const { data } = await api.put(`/api/boards/${board.id}`, { title: t });
      setBoard((b) => (b ? { ...b, title: data.title } : b));
    } catch { /* keep old title */ }
  };

  const addNewTask = async () => {
    const first = [...board.lists].sort((a, b) => a.position - b.position)[0];
    if (!first) return;
    setAddingTask(true);
    try {
      const { data } = await api.post<Card>(`/api/lists/${first.id}/cards`, { title: 'New task' });
      setBoard((b) => (b ? { ...b, lists: b.lists.map((l) => (l.id === first.id ? { ...l, cards: [...l.cards.filter((c) => c.id !== data.id), data] } : l)) } : b));
      setSelectedCard(data);
    } finally { setAddingTask(false); }
  };

  return (
    <Layout collapseSidebar boardsPanel>
      <div className="board-page" style={{ '--board-color': board.color } as React.CSSProperties}>
        <div className="board-page-header">
          <div className="board-page-title-row">
            <div className="board-title-block">
              <div className="board-title-line">
                <span className="board-dot" style={{ background: board.color }} />
                {editingTitle ? (
                  <input className="board-title-input" autoFocus value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onBlur={saveTitle}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveTitle(); if (e.key === 'Escape') setEditingTitle(false); }}
                    aria-label="Board title" />
                ) : (
                  <h1 className="board-page-title">{board.title}</h1>
                )}
                {isOwner && !editingTitle && (
                  <button className="board-title-edit" onClick={() => { setTitleDraft(board.title); setEditingTitle(true); }} aria-label="Rename board" title="Rename board">
                    <Pencil size={15} />
                  </button>
                )}
              </div>
              <p className="board-meta">
                {timeline && <span><em>Timeline</em> {timeline}</span>}
                <span><em>Owner</em> {board.owner?.full_name || board.owner?.username}</span>
                <span><em>Tasks</em> {taskTotal}</span>
                {board.description && <span className="board-meta-desc">{board.description}</span>}
              </p>
            </div>

            {/* Stacked member avatars */}
            <div className="board-member-avatars" ref={avatarsRef}>
              {boardMembers.slice(0, 6).map((m) => (
                <div
                  key={m.user.id}
                  className={`member-avatar${activeMemberId === m.user.id ? ' member-avatar--active' : ''}`}
                  style={{ background: avatarColor(m.user.id) }}
                  title={m.user.full_name || m.user.username}
                  onClick={() => setActiveMemberId(activeMemberId === m.user.id ? null : m.user.id)}
                >
                  {userInitials(m.user)}
                </div>
              ))}
              {boardMembers.length > 6 && (
                <div className="member-avatar member-avatar--overflow">+{boardMembers.length - 6}</div>
              )}

              {activeMemberId !== null && activeMember && (
                <div className="board-panel member-task-panel">
                  <div className="board-panel-header">
                    <span className="board-panel-title">{activeMember.user.full_name || activeMember.user.username}'s cards</span>
                    <button className="btn-ghost btn-icon" onClick={() => setActiveMemberId(null)}>
                      <X size={14} />
                    </button>
                  </div>
                  <div className="board-panel-body">
                    {activeMemberCards.length === 0 ? (
                      <p className="panel-empty">No cards assigned on this board.</p>
                    ) : (
                      activeMemberCards.map(card => (
                        <button
                          key={card.id}
                          className="panel-card-row"
                          onClick={() => { setSelectedCard(card); setActiveMemberId(null); }}
                        >
                          <span className="panel-card-title">{card.title}</span>
                          {card.deadline && (
                            <span className="panel-card-deadline">
                              {new Date(card.deadline).toLocaleDateString()}
                            </span>
                          )}
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Invite panel */}
            <div className="board-header-action" ref={inviteRef}>
              <button
                className={`board-members-link${invitePanelOpen ? ' board-members-link--active' : ''}`}
                onClick={openInvitePanel}
                title="Invite"
              >
                <Link2 size={16} /><span className="sr-only">Invite</span>
              </button>
              {invitePanelOpen && (
                <div className="board-panel invite-panel">
                  <div className="board-panel-header">
                    <span className="board-panel-title">Invite links</span>
                    <button className="btn-ghost btn-icon" onClick={() => setInvitePanelOpen(false)}>
                      <X size={14} />
                    </button>
                  </div>
                  {quota && (
                    <div className={`collab-quota${boardFull ? ' collab-quota--full' : ''}`}>
                      <div className="collab-quota-row">
                        <span>Collaborators</span>
                        <strong>{quota.limit === null ? `${quota.used} · Unlimited` : `${quota.used} / ${quota.limit}`}</strong>
                      </div>
                      {quota.limit !== null && (
                        <div className="collab-quota-bar">
                          <div style={{ width: `${Math.min(100, (quota.used / quota.limit) * 100)}%` }} />
                        </div>
                      )}
                      {boardFull && (
                        <div className="collab-quota-note">
                          <p>Limit reached. Invites and members share one limit; a system admin can raise it.</p>
                          {isOwner && (
                            requestState === 'sent'
                              ? <span className="collab-request-sent">Request sent. You'll be notified.</span>
                              : <button className="btn-primary btn-sm" onClick={requestMoreRoom} disabled={requestState === 'sending'}>
                                  {requestState === 'sending' ? 'Sending…' : 'Request more room'}
                                </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  <div className="board-panel-body">
                    {inviteError && <p className="invite-panel-error">{inviteError}</p>}
                    {invites.length === 0 && (
                      <p className="panel-empty">No invite links yet. Create one to share access to this board.</p>
                    )}
                    {invites.map((inv) => (
                      <div key={inv.id} className={`invite-row${!inv.is_active ? ' invite-row--revoked' : ''}`}>
                        <div className="invite-row-info">
                          <code className="invite-token">{`${window.location.origin}/invite/${inv.token}`}</code>
                          <span className="invite-row-meta">
                            {inv.max_uses !== null ? `${inv.uses_count}/${inv.max_uses} uses` : `${inv.uses_count} uses`}
                            {!inv.is_active && ' · revoked'}
                          </span>
                        </div>
                        <div className="invite-row-actions">
                          {inv.is_active && (
                            <>
                              <button
                                className="btn-ghost btn-icon btn-sm"
                                onClick={() => copyInviteLink(inv.token)}
                                title="Copy link"
                              >
                                {copiedToken === inv.token ? <Check size={14} /> : <Copy size={14} />}
                              </button>
                              <button
                                className="btn-ghost btn-icon btn-sm btn-danger"
                                onClick={() => revokeInvite(inv.id)}
                                title="Revoke"
                              >
                                <Trash2 size={14} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="board-panel-footer">
                    <button
                      className="btn-primary btn-sm"
                      onClick={createInvite}
                      disabled={boardFull || invites.some(inv => inv.is_active)}
                      title={boardFull ? 'Collaborator limit reached' : invites.some(inv => inv.is_active) ? 'Revoke the existing link first' : undefined}
                    >
                      <Plus size={14} /> New invite link
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Board tools: priorities / activity / archive */}
            <div className="board-header-action board-tools" ref={toolsRef}>
              <button className={`board-members-link${tool === 'priorities' ? ' board-members-link--active' : ''}`} onClick={() => openTool('priorities')} title="Priorities">
                <Flag size={16} /><span className="sr-only">Priorities</span>
              </button>
              <button className={`board-members-link${tool === 'activity' ? ' board-members-link--active' : ''}`} onClick={() => openTool('activity')} title="Activity">
                <History size={16} /><span className="sr-only">Activity</span>
              </button>
              <button className={`board-members-link${tool === 'media' ? ' board-members-link--active' : ''}`} onClick={() => openTool('media')} title="Media">
                <Images size={16} /><span className="sr-only">Media</span>
              </button>
              <button className={`board-members-link${tool === 'archive' ? ' board-members-link--active' : ''}`} onClick={() => openTool('archive')} title="Archived items">
                <Archive size={16} /><span className="sr-only">Archived items</span>
              </button>

              {tool && (
                <div className={`board-panel tool-panel tool-panel--${tool}`}>
                  <div className="board-panel-header">
                    <span className="board-panel-title">
                      {tool === 'priorities' ? 'Priorities' : tool === 'activity' ? 'Audit trail' : tool === 'media' ? 'Media & files' : 'Archived items'}
                    </span>
                    <button className="btn-ghost btn-icon" onClick={() => setTool(null)} aria-label="Close"><X size={14} /></button>
                  </div>
                  <div className="board-panel-body">
                    {tool === 'priorities' && (
                      <PriorityManager
                        boardId={board.id}
                        priorities={board.priorities ?? []}
                        canManage={userPerms.can_manage_labels}
                        onChange={(priorities) => setBoard((b) => b ? { ...b, priorities } : b)}
                      />
                    )}
                    {tool === 'activity' && (
                      activityLoading ? <p className="panel-empty">Loading…</p> : <ActivityFeed items={activity} />
                    )}
                    {tool === 'media' && (
                      <MediaPanel boardId={board.id} onOpenCard={(cid) => {
                        const c = board.lists.flatMap((l) => l.cards).find((x) => x.id === cid);
                        if (c) { setSelectedCard(c); setTool(null); }
                      }} />
                    )}
                    {tool === 'archive' && (
                      <ArchivePanel
                        boardId={board.id}
                        canRestore={userPerms.can_edit_card}
                        canDelete={userPerms.can_delete_card}
                        onRestored={reloadBoard}
                      />
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Permissions panel */}
            {isOwner && (
              <div className="board-header-action" ref={permsRef}>
                <button
                  className={`board-members-link${permsPanelOpen ? ' board-members-link--active' : ''}`}
                  onClick={() => setPermsPanelOpen(!permsPanelOpen)}
                  title="Permissions"
                >
                  <Settings size={16} /><span className="sr-only">Permissions</span>
                </button>
                {permsPanelOpen && (
                  <div className="board-panel perms-panel">
                    <div className="board-panel-header">
                      <span className="board-panel-title">Permissions</span>
                      <button className="btn-ghost btn-icon" onClick={() => setPermsPanelOpen(false)}>
                        <X size={14} />
                      </button>
                    </div>
                    <div className="board-panel-body">
                      <PermissionsModal
                        boardId={board.id}
                        permissions={permissions}
                        onClose={() => setPermsPanelOpen(false)}
                        onPermissionsChanged={setPermissions}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
            {isOwner && (
              <button className="board-members-link board-archive-btn" onClick={archiveBoard} title="Archive this board">
                <ArchiveX size={16} /><span className="sr-only">Archive board</span>
              </button>
            )}
          </div>
          <div className="board-controls">
            <div className="view-tabs" role="tablist" aria-label="Board view">
              <button role="tab" aria-selected={view === 'kanban'} className={view === 'kanban' ? 'is-on' : ''} onClick={() => changeView('kanban')}><Columns3 size={14} /> Kanban</button>
              <button role="tab" aria-selected={view === 'table'} className={view === 'table' ? 'is-on' : ''} onClick={() => changeView('table')}><Table2 size={14} /> Table</button>
            </div>
            <div className="board-controls-right">
              <BoardToolbar
                filters={filters}
                onChange={setFilters}
                labels={board.labels}
                priorities={board.priorities ?? []}
                members={boardMembers.map((m) => m.user)}
                total={taskTotal}
                shown={board.lists.reduce((n, l) => n + (cardFilter ? l.cards.filter(cardFilter).length : l.cards.length), 0)}
              />
              {view === 'kanban' && (
                <label className={`sort-by${sortBy !== 'manual' ? ' is-on' : ''}`} title={sortBy !== 'manual' ? 'Dragging is paused while sorted' : undefined}>
                  <ArrowUpDown size={14} />
                  <select value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)} aria-label="Sort cards">
                    <option value="manual">Sort by</option>
                    <option value="due">Due date</option>
                    <option value="priority">Priority</option>
                    <option value="title">Title A–Z</option>
                    <option value="newest">Newest</option>
                  </select>
                </label>
              )}
              {userPerms.can_add_card && board.lists.length > 0 && (
                <button className="btn-primary add-task-btn" onClick={addNewTask} disabled={addingTask}>
                  <Plus size={15} /> Add new task
                </button>
              )}
            </div>
          </div>
        </div>

        {view === 'kanban' ? (
          <KanbanBoard
            board={board}
            cardFilter={cardFilter}
            filtersActive={filtersActive(filters) || sortBy !== 'manual'}
            cardSort={cardSort}
            onCardClick={(card) => setSelectedCard(card)}
            onBoardChange={setBoard}
            userPerms={userPerms}
          />
        ) : (
          <BoardTable board={board} cardFilter={cardFilter} onCardClick={(card) => setSelectedCard(card)} />
        )}
      </div>

      {selectedCard && (
        <CardModal
          card={selectedCard}
          lists={board.lists}
          users={users}
          boardLabels={board.labels}
          priorities={board.priorities ?? []}
          onPrioritiesChanged={(priorities) => setBoard((b) => b ? { ...b, priorities } : b)}
          onArchived={handleCardArchived}
          userPerms={userPerms}
          onClose={() => setSelectedCard(null)}
          onUpdated={handleCardUpdated}
          onDeleted={handleCardDeleted}
          onLabelsChanged={(labels) => setBoard((b) => b ? { ...b, labels } : b)}
        />
      )}
    </Layout>
  );
}
