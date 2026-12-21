import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { Link2, X, Copy, Check, Plus, Trash2, Settings, Flag, History, Archive, Images, Columns3, Table2, Pencil, ArrowUpDown, ArchiveX, Sparkles, UserCog, ListPlus, GitMerge, Gauge, Lock, Eye, ZoomIn, ZoomOut, ChevronUp, ChevronDown, CircleHelp, MoreHorizontal, Users, UserMinus, LogOut } from 'lucide-react';
import type { Board, Card, List, User, BoardPermission, UserPerms, Priority, Activity } from '../types';
import ListSettingsModal from '../components/ListSettingsModal';
import { whenSaved } from '../utils/saveQueue';
import BoardTour from '../components/BoardTour';
import { OWNER_TOUR, MEMBER_TOUR, tourSeen, markTourSeen } from '../utils/tours';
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
import RolesPanel, { type BoardRole } from '../components/RolesPanel';
import MembersModal from '../components/MembersModal';
import WorkloadPanel from '../components/WorkloadPanel';
import DuplicatesPanel from '../components/DuplicatesPanel';
import MergeModal from '../components/MergeModal';
import { DuplicatesContext, type DuplicateFlag, type SimilarHit } from '../components/duplicates';
import BoardToolbar, { emptyFilters, buildCardFilter, filtersActive } from '../components/BoardToolbar';
import type { BoardFilters } from '../components/BoardToolbar';
import { trackBoardView } from './HomePage';
import { useWebSocket } from '../hooks/useWebSocket';
import type { WsMessage } from '../hooks/useWebSocket';
import Loader from '../components/Loader';
import { askConfirm, showAlert, showToast } from '../utils/dialog';
import { wallDate } from '../utils/dates';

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
  custom_role_id?: number | null;
  overrides?: Record<string, boolean>;   // personal exceptions to their role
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
  can_invite: true,
  can_edit_board: true,
};

/**
 * Boards opened during this visit, so switching back to one shows it at once
 * (it is still refreshed from the server straight away). Keyed by user + board.
 */
interface BoardSnapshot { board: Board; members: BoardMember[]; perms: BoardPermission[]; roles: BoardRole[]; myRole: string }
const boardCache = new Map<string, BoardSnapshot>();

const NO_PERMS: UserPerms = {
  can_add_list: false, can_delete_list: false, can_add_card: false, can_delete_card: false, can_edit_card: false,
  can_assign_members: false, can_manage_labels: false, can_manage_members: false, can_invite: false, can_edit_board: false,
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
  const [boardMembers, setBoardMembers] = useState<BoardMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<'kanban' | 'table'>(() => (localStorage.getItem('taskboard_view') === 'table' ? 'table' : 'kanban'));
  const [sortBy, setSortBy] = useState<SortBy>('manual');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const changeView = (v: 'kanban' | 'table') => { setView(v); localStorage.setItem('taskboard_view', v); };
  const [selectedCard, setSelectedCard] = useState<Card | null>(null);
  const [invitePanelOpen, setInvitePanelOpen] = useState(false);
  const [permsPanelOpen, setPermsPanelOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [activeMemberId, setActiveMemberId] = useState<number | null>(null);
  const [invites, setInvites] = useState<BoardInvite[]>([]);
  const [quota, setQuota] = useState<{ used: number; limit: number | null; locked?: boolean } | null>(null);
  const [inviteError, setInviteError] = useState('');
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<BoardPermission[]>([]);
  const [myRole, setMyRole] = useState<string>('member');
  const [filters, setFilters] = useState<BoardFilters>(emptyFilters);
  const [tool, setTool] = useState<'priorities' | 'activity' | 'archive' | 'media' | 'roles' | 'duplicates' | 'workload' | null>(
    () => ((location.state as { openTool?: string } | null)?.openTool === 'duplicates' ? 'duplicates' : null));
  const [dups, setDups] = useState<DuplicateFlag[]>([]);
  const [dupCanMerge, setDupCanMerge] = useState(false);
  const [mergeFlag, setMergeFlag] = useState<DuplicateFlag | null>(null);
  const [similarToast, setSimilarToast] = useState<{ title: string; hit: SimilarHit } | null>(null);
  const [managingList, setManagingList] = useState<List | null>(null);
  const [ruleToast, setRuleToast] = useState<string | null>(null);
  const listLock = useRef(false);
  const [tour, setTour] = useState<'owner' | 'member' | null>(null);
  const [tourRequest, setTourRequest] = useState<'owner' | 'member' | null>(null);
  const zoomKey = `meetasco_zoom_${id}`;
  const [zoom, setZoom] = useState<number>(() => Number(localStorage.getItem(`meetasco_zoom_${id}`)) || 100);
  const changeZoom = (z: number) => { const v = Math.min(130, Math.max(50, Math.round(z / 10) * 10)); setZoom(v); localStorage.setItem(zoomKey, String(v)); };
  const [dupMin, setDupMin] = useState(() => localStorage.getItem(`meetasco_dupmin_${id}`) === '1');
  const toggleDupMin = () => setDupMin((v) => { localStorage.setItem(`meetasco_dupmin_${id}`, v ? '0' : '1'); return !v; });
  const [roles, setRoles] = useState<BoardRole[]>([]);
  const [listOpen, setListOpen] = useState(false);
  const [listTitle, setListTitle] = useState('');
  const [listBusy, setListBusy] = useState(false);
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

  // demo boards are open to everyone, but only real members can change them
  const isDemoViewer = !!board?.is_demo && !currentUser?.is_admin && !loading
    && !boardMembers.some((m) => m.user.id === currentUser?.id);

  // not a member of the demo: jump to your own private copy of it (made on first visit)
  useEffect(() => {
    if (!isDemoViewer || !board) return;
    api.get<{ id: number }>(`/api/boards/${board.id}/my-copy`)
      .then(({ data }) => { if (data.id !== board.id) navigate(`/boards/${data.id}`, { replace: true }); })
      .catch(() => {});
  }, [isDemoViewer, board, navigate]);

  const userPerms: UserPerms = (() => {
    if (isDemoViewer) return NO_PERMS;
    if (!currentUser || currentUser.is_admin) return FULL_PERMS;
    if (myRole === 'owner' || board?.owner_id === currentUser.id) return FULL_PERMS;
    const meMember = boardMembers.find((m) => m.user.id === currentUser.id);
    const myCustom = myRole !== 'admin' && meMember?.custom_role_id ? roles.find((r) => r.id === meMember.custom_role_id) : undefined;
    // admins follow the board's Admin role, everyone else their custom role or the Member role
    const perm = permissions.find(p => p.role === (myRole === 'admin' ? 'admin' : 'member'));
    const src = (myCustom ?? perm) as unknown as Record<string, boolean> | undefined;
    if (!src) return FULL_PERMS;
    const base: UserPerms = {
      can_add_list: !!src.can_add_list, can_delete_list: !!src.can_delete_list, can_add_card: !!src.can_add_card,
      can_delete_card: !!src.can_delete_card, can_edit_card: !!src.can_edit_card, can_assign_members: !!src.can_assign_members,
      can_manage_labels: !!src.can_manage_labels, can_manage_members: !!src.can_manage_members,
      can_invite: src.can_invite ?? true, can_edit_board: !!src.can_edit_board,
    };
    // personal exceptions the owner set for this one person win over the role
    return { ...base, ...(meMember?.overrides ?? {}) } as UserPerms;
  })();

  // The board the page is showing *now*. Anything that finishes later (a reload, a save, a background
  // check) for a different board must not touch the screen: it would drag the user back to that board.
  const idRef = useRef(String(id));
  useEffect(() => { idRef.current = String(id); }, [id]);
  // show the tour that was asked for, after the board has finished loading:
  // every time someone creates a new board, and once per person for invitees
  useEffect(() => {
    if (loading || !board || !tourRequest) return;
    const kind = tourRequest;
    setTourRequest(null);
    if (kind === 'owner' || !tourSeen(currentUser?.id, kind)) setTour(kind);
  }, [loading, board, tourRequest, currentUser?.id]);

  const closeTour = () => {
    if (tour) markTourSeen(currentUser?.id, tour);
    setTour(null);
  };

  // windows and panels belong to one board: close them when the user moves to another board
  const prevId = useRef(id);
  useEffect(() => {
    if (prevId.current === id) return;
    prevId.current = id;
    setSelectedCard(null); setTool(null); setMergeFlag(null); setManagingList(null);
    setDups([]); setInvitePanelOpen(false); setPermsPanelOpen(false); setListOpen(false); setRuleToast(null);
  }, [id]);
  const isCurrent = (boardId: string | number | undefined) => boardId !== undefined && String(boardId) === idRef.current;

  useEffect(() => {
    let alive = true;          // false once the user has moved to another board
    const openCardId = (location.state as { openCardId?: number } | null)?.openCardId ?? null;
    const wantTour = (location.state as { tour?: 'owner' | 'member' } | null)?.tour ?? null;
    setTourRequest(wantTour);
    if (openCardId || wantTour || (location.state as { openTool?: string } | null)?.openTool) window.history.replaceState({}, '');

    const cacheKey = `${currentUser?.id ?? 0}:${id}`;
    const cached = boardCache.get(cacheKey);
    if (cached) {
      // show the board we already have right away; fresh data replaces it below
      setBoard(cached.board); setBoardMembers(cached.members); setPermissions(cached.perms); setRoles(cached.roles);
      setMyRole(cached.myRole); setLoading(false);
    } else {
      setLoading(true);
    }

    // wait for any moves still being saved, so the server's answer already includes them
    whenSaved().then(() => Promise.all([
      api.get(`/api/boards/${id}`),
      api.get(`/api/boards/${id}/members`),
      api.get(`/api/boards/${id}/permissions`),
      api.get<BoardRole[]>(`/api/boards/${id}/roles`).catch(() => ({ data: [] as BoardRole[] })),
    ])).then(([boardRes, membersRes, permsRes, rolesRes]) => {
      if (!alive) return;
      setRoles(rolesRes.data);
      loadDuplicates();
      const b: Board = boardRes.data;
      setBoard(b);
      setBoardMembers(membersRes.data);
      setLoading(false);
      trackBoardView(b.id, b.title, b.color);
      const me = membersRes.data.find((m: BoardMember) => m.user.id === currentUser?.id);
      if (me) setMyRole(me.role);
      setPermissions(permsRes.data);
      boardCache.set(cacheKey, { board: b, members: membersRes.data, perms: permsRes.data, roles: rolesRes.data, myRole: me?.role ?? 'member' });
      if (openCardId !== null) {
        const card = b.lists.flatMap((l) => l.cards).find((c) => c.id === openCardId);
        if (card) setSelectedCard(card);
      }
    }).catch(() => { if (!alive) return; boardCache.delete(cacheKey); navigate('/'); });
    return () => { alive = false; };
  }, [id, navigate]);

  // keep the remembered copy current as the board changes on screen
  useEffect(() => {
    if (!board || String(board.id) !== String(id)) return;
    const key = `${currentUser?.id ?? 0}:${id}`;
    const prev = boardCache.get(key);
    if (prev) boardCache.set(key, { ...prev, board, members: boardMembers, roles });
  }, [board, boardMembers, roles, id, currentUser?.id]);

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

  // the live-update handler below is created once; it reaches the current reload functions through this
  const latest = useRef({ reloadBoard: async () => {}, loadDuplicates: async () => {}, reloadRoles: async () => {} });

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
          const { cards: _cards, ...d } = msg.data as List;
          void _cards;
          return { ...b, lists: b.lists.map(l => l.id === d.id ? { ...l, ...d } : l) };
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

    if (msg.type === 'duplicates_changed') latest.current.loadDuplicates();
    if (msg.type === 'board_refresh') { latest.current.reloadBoard(); latest.current.loadDuplicates(); }

    if (msg.type === 'roles_changed' || msg.type === 'member_updated') {
      latest.current.reloadRoles();
    }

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

  const loadDuplicates = async () => {
    const forId = idRef.current;
    try {
      const { data } = await api.get<{ can_merge: boolean; items: DuplicateFlag[] }>(`/api/boards/${forId}/duplicates`);
      if (!isCurrent(forId)) return;
      setDups(data.items);
      setDupCanMerge(data.can_merge);
    } catch { /* not critical */ }
  };

  /** Who may remove whom: needs "Remove members"; never the owner or yourself; only the owner removes admins. */
  const canRemoveMember = (m: BoardMember) => {
    if (!board || !currentUser || isDemoViewer) return false;
    if (m.user.id === board.owner_id || m.user.id === currentUser.id) return false;
    if (!userPerms.can_manage_members) return false;
    return m.role !== 'admin' || isOwner || !!currentUser.is_admin;
  };
  const removeMember = async (m: BoardMember) => {
    const name = m.user.full_name || m.user.username;
    if (!(await askConfirm({ title: `Remove ${name} from this board?`, message: 'They lose access straight away and are taken off their cards. You can invite them again later.', confirmLabel: 'Remove', danger: true }))) return;
    try {
      await api.delete(`/api/boards/${board!.id}/members/${m.user.id}`);
      setActiveMemberId(null);
      await reloadRoles();
      reloadBoard();
    } catch (e) {
      const d = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      void showAlert(d || 'Please try again.', `Couldn't remove ${name}`);
    }
  };

  const reloadRoles = async () => {
    const forId = idRef.current;
    const [r, m] = await Promise.all([api.get<BoardRole[]>(`/api/boards/${forId}/roles`), api.get<BoardMember[]>(`/api/boards/${forId}/members`)]);
    if (!isCurrent(forId)) return;
    setRoles(r.data);
    setBoardMembers(m.data);
    const me = m.data.find((x) => x.user.id === currentUser?.id);
    if (me) setMyRole(me.role);
  };

  const createList = async () => {
    const t = listTitle.trim();
    if (!t || !board || listLock.current) return;
    listLock.current = true;
    setListBusy(true);
    try {
      const { data } = await api.post(`/api/boards/${board.id}/lists`, { title: t });
      setBoard((b) => (b ? { ...b, lists: [...b.lists.filter((l) => l.id !== data.id), { ...data, cards: [] }] } : b));
      setListTitle('');
      setListOpen(false);
      requestAnimationFrame(() => { const el = document.querySelector('.kanban-board'); if (el) el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' }); });
    } finally { setListBusy(false); listLock.current = false; }
  };

  const reloadBoard = async () => {
    const forId = idRef.current;
    try {
      await whenSaved();                      // never reload over moves that are still being saved
      const [{ data }, perms] = await Promise.all([
        api.get<Board>(`/api/boards/${forId}`),
        api.get<BoardPermission[]>(`/api/boards/${forId}/permissions`).catch(() => null),
      ]);
      if (!isCurrent(forId) || !isCurrent(data.id)) return;
      setBoard(data);
      if (perms) setPermissions(perms.data);
      latest.current.reloadRoles().catch(() => {});   // members, roles and personal permissions may have changed too
    } catch { /* keep what's on screen; the next refresh will try again */ }
  };

  useEffect(() => { latest.current = { reloadBoard, loadDuplicates, reloadRoles }; });

  /** Board updates coming back from the board view (drags, reverts) only apply to the board on screen. */
  const applyBoardChange = (next: Board) => {
    if (!isCurrent(next.id)) return;
    setBoard((prev) => (prev && prev.id === next.id ? next : prev));
  };

  // the board's tools live in one labelled menu instead of a row of unlabelled icons
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const away = (e: MouseEvent) => { if (!moreRef.current?.contains(e.target as Node)) setMoreOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMoreOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [moreOpen]);

  const openTool = async (t: 'priorities' | 'activity' | 'archive' | 'media' | 'roles' | 'duplicates' | 'workload') => {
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
    if (!board || !(await askConfirm(`Archive "${board.title}"? It will be hidden from your boards, and you can restore it later.`))) return;
    await api.post(`/api/boards/${board.id}/archive`);
    navigate('/');
  };

  const leaveBoard = async () => {
    if (!board) return;
    if (!(await askConfirm({ title: `Leave "${board.title}"?`, message: "You'll lose access to this board and be taken off its cards. To come back, someone has to invite you again.", confirmLabel: 'Leave board', danger: true }))) return;
    try {
      await api.post(`/api/boards/${board.id}/leave`);
      showToast(`You left "${board.title}"`);
      navigate('/');
    } catch (e) {
      const d = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      void showAlert(d || 'Please try again.', "Couldn't leave the board");
    }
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

  if (loading || isDemoViewer) {
    return (
      <Layout collapseSidebar boardsPanel>
        <Loader size="lg" label={isDemoViewer ? 'Opening your copy of this board' : 'Loading board'} className="loading-state" />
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
  const deadlines = board.lists.flatMap((l) => l.cards).filter((c) => c.deadline).map((c) => wallDate(c.deadline!).getTime());
  const fmtDay = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const timeline = deadlines.length ? `${fmtDay(Math.min(...deadlines))} – ${fmtDay(Math.max(...deadlines))}` : '';
  const prioPos = (c: Card) => c.priority?.position ?? 999;
  const cardSort: ((a: Card, b: Card) => number) | undefined =
    sortBy === 'due' ? (a, b) => (a.deadline ? +wallDate(a.deadline) : Infinity) - (b.deadline ? +wallDate(b.deadline) : Infinity)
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


  const flagged = new Map<number, DuplicateFlag[]>();
  for (const f of dups) for (const cid of [f.card.id, f.similar.id]) flagged.set(cid, [...(flagged.get(cid) ?? []), f]);
  const checkSimilar = (cardId: number, title: string) => {
    api.get<SimilarHit[]>(`/api/cards/${cardId}/similar`).then(({ data }) => {
      if (data.length) { setSimilarToast({ title, hit: data[0] }); window.setTimeout(() => setSimilarToast(null), 10000); }
    }).catch(() => {});
  };

  return (
    <DuplicatesContext.Provider value={{ flagged, checkSimilar, canMerge: dupCanMerge,
      review: (f) => { setSelectedCard(null); setTool(null); setMergeFlag(f); },
      openPanel: () => { setSelectedCard(null); setTool('duplicates'); } }}>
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
                  <h1 className="board-page-title" title={board.description || board.title}>{board.title}</h1>
                )}
                {userPerms.can_edit_board && !editingTitle && (
                  <button className="board-title-edit" onClick={() => { setTitleDraft(board.title); setEditingTitle(true); }} aria-label="Rename board" title="Rename board">
                    <Pencil size={15} />
                  </button>
                )}
              </div>
              <p className="board-meta" title={board.description || undefined}>
                <span>{board.owner?.full_name || board.owner?.username}</span>
                <span>{taskTotal} task{taskTotal === 1 ? '' : 's'}</span>
                {timeline && <span>{timeline}</span>}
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
                <button className="member-avatar member-avatar--overflow" onClick={() => setMembersOpen(true)} title="All members">+{boardMembers.length - 6}</button>
              )}
              <button className="members-btn" onClick={() => setMembersOpen(true)} title="Members, roles and permissions">
                <Users size={15} /> Members
              </button>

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
                              {wallDate(card.deadline).toLocaleDateString()}
                            </span>
                          )}
                        </button>
                      ))
                    )}
                  </div>
                  {canRemoveMember(activeMember) && (
                    <div className="member-panel-foot">
                      <button className="btn-ghost btn-sm member-remove-btn" onClick={() => removeMember(activeMember)}>
                        <UserMinus size={14} /> Remove from board
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="board-tool-group" role="toolbar" aria-label="Board tools">
            {!isDemoViewer && (<>
            {/* Invite panel */}
            <div className="board-header-action board-invite" ref={inviteRef}>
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
                        <span title="The limit is shared across all of the owner's boards">Collaborators (all boards)</span>
                        <strong>{quota.limit === null ? `${quota.used} · Unlimited` : `${quota.used} / ${quota.limit}`}</strong>
                      </div>
                      {quota.limit !== null && (
                        <div className="collab-quota-bar">
                          <div style={{ width: `${Math.min(100, (quota.used / quota.limit) * 100)}%` }} />
                        </div>
                      )}
                      {boardFull && (
                        <div className="collab-quota-note">
                          <p>{isOwner
                            ? 'This board is full. New people can open your invite links but can’t join until you upgrade to Pro for unlimited collaborators.'
                            : 'This board is full. Ask the board owner to upgrade to Pro so more people can join.'}</p>
                          {isOwner && (
                            <div className="collab-quota-actions">
                              <button className="btn-primary btn-sm" onClick={() => navigate('/billing', { state: { fromBoard: board.id } })}>
                                <Sparkles size={13} /> Upgrade to Pro
                              </button>
                              {requestState === 'sent'
                                ? <span className="collab-request-sent">Request sent</span>
                                : <button className="btn-ghost btn-sm" onClick={requestMoreRoom} disabled={requestState === 'sending'}>
                                    {requestState === 'sending' ? 'Sending…' : 'Ask an admin instead'}
                                  </button>}
                            </div>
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
                      disabled={!userPerms.can_invite}
                      title={!userPerms.can_invite ? 'The board owner turned off inviting for members' : undefined}
                    >
                      <Plus size={14} /> New invite link
                    </button>
                  </div>
                </div>
              )}
            </div>
            </>)}

            {/* Replay the guided tour */}
            <div className="board-header-action">
              <button className="board-members-link" onClick={() => { setTool(null); setTour(isOwner || userPerms.can_add_list ? 'owner' : 'member'); }} title="Board tour">
                <CircleHelp size={16} /><span className="sr-only">Board tour</span>
              </button>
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
                      {tool === 'priorities' ? 'Priorities' : tool === 'activity' ? 'Audit trail' : tool === 'media' ? 'Media & files' : tool === 'roles' ? 'Roles & people' : tool === 'duplicates' ? 'Possible duplicates' : tool === 'workload' ? 'Team workload' : 'Archived items'}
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
                      activityLoading ? <Loader size="sm" label="Loading activity" className="panel-loader" /> : <ActivityFeed items={activity} />
                    )}
                    {tool === 'media' && (
                      <MediaPanel boardId={board.id} onOpenCard={(cid) => {
                        const c = board.lists.flatMap((l) => l.cards).find((x) => x.id === cid);
                        if (c) { setSelectedCard(c); setTool(null); }
                      }} />
                    )}
                    {tool === 'duplicates' && (
                      <DuplicatesPanel boardId={board.id} items={dups} canMerge={dupCanMerge} onChanged={loadDuplicates}
                        onReview={(f) => { setMergeFlag(f); setTool(null); }} />
                    )}
                    {tool === 'workload' && (
                      <WorkloadPanel boardId={board.id} refreshKey={board} onOpenCard={(cid) => {
                        const c = board.lists.flatMap((l) => l.cards).find((x) => x.id === cid);
                        if (c) { setSelectedCard(c); setTool(null); }
                      }} />
                    )}
                    {tool === 'roles' && (
                      <RolesPanel boardId={board.id} canManage={isOwner || !!currentUser?.is_admin} roles={roles} members={boardMembers} onChanged={reloadRoles} />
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

            {/* Team workload */}
            <div className="board-header-action">
              <button className={`board-members-link${tool === 'workload' ? ' board-members-link--active' : ''}`} onClick={() => openTool('workload')} title="Team workload">
                <Gauge size={16} /><span className="sr-only">Team workload</span>
              </button>
            </div>

            {/* Possible duplicate cards */}
            <div className="board-header-action">
              <button className={`board-members-link${tool === 'duplicates' ? ' board-members-link--active' : ''}`} onClick={() => openTool('duplicates')} title="Possible duplicates">
                <GitMerge size={16} /><span className="sr-only">Possible duplicates</span>
                {dups.length > 0 && <b className="tool-badge">{dups.length}</b>}
              </button>
            </div>

            {/* Roles: owner-defined roles + who has which */}
            <div className="board-header-action">
              <button className={`board-members-link${tool === 'roles' ? ' board-members-link--active' : ''}`} onClick={() => openTool('roles')} title="Roles & people">
                <UserCog size={16} /><span className="sr-only">Roles &amp; people</span>
              </button>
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
            <div className="board-more" ref={moreRef}>
              <button className={`board-members-link${moreOpen ? ' board-members-link--active' : ''}`} onClick={() => setMoreOpen((o) => !o)} aria-haspopup="menu" aria-expanded={moreOpen} title="Board tools">
                <MoreHorizontal size={16} /><span className="sr-only">Board tools</span>
                {dups.length > 0 && <b className="tool-badge">{dups.length}</b>}
              </button>
              {moreOpen && (
                <div className="board-more-menu" role="menu">
                  {([
                    ['Board tour', CircleHelp, () => { setTool(null); setTour(isOwner || userPerms.can_add_list ? 'owner' : 'member'); }],
                    ['Priorities', Flag, () => openTool('priorities')],
                    ['Activity', History, () => openTool('activity')],
                    ['Media & files', Images, () => openTool('media')],
                    ['Archived items', Archive, () => openTool('archive')],
                    ['Team workload', Gauge, () => openTool('workload')],
                    [`Possible duplicates${dups.length ? ` (${dups.length})` : ''}`, GitMerge, () => openTool('duplicates')],
                    ['Members & permissions', UserCog, () => setMembersOpen(true)],
                    ...(isOwner ? [['Archive this board', ArchiveX, archiveBoard]] : !isDemoViewer ? [['Leave board', LogOut, leaveBoard]] : []),
                  ] as [string, typeof Flag, () => void][]).map(([label, Icon, run]) => (
                    <button key={label} role="menuitem" className={label === 'Archive this board' || label === 'Leave board' ? 'is-danger' : ''} onClick={() => { setMoreOpen(false); run(); }}>
                      <Icon size={15} aria-hidden="true" /> {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            </div>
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
              {view === 'kanban' && (
                <div className="board-zoom" role="group" aria-label="Board zoom">
                  <button type="button" onClick={() => changeZoom(zoom - 10)} disabled={zoom <= 50} aria-label="Zoom out" title="Zoom out"><ZoomOut size={14} /></button>
                  <input type="range" min={50} max={130} step={10} value={zoom} onChange={(e) => changeZoom(Number(e.target.value))} aria-label="Board zoom" />
                  <button type="button" onClick={() => changeZoom(zoom + 10)} disabled={zoom >= 130} aria-label="Zoom in" title="Zoom in"><ZoomIn size={14} /></button>
                  <button type="button" className="board-zoom-pct" onClick={() => changeZoom(100)} title="Reset to 100%">{zoom}%</button>
                </div>
              )}
              {userPerms.can_add_list && (
                <div className="add-list-wrap">
                  <button className="btn-primary add-task-btn" onClick={() => setListOpen((v) => !v)} aria-expanded={listOpen}>
                    <ListPlus size={15} /> Add new list
                  </button>
                  {listOpen && (
                    <div className="add-list-pop" role="dialog" aria-label="New list">
                      <input className="form-input" autoFocus maxLength={80} placeholder="List name, e.g. For QA" value={listTitle}
                        onChange={(e) => setListTitle(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') createList(); if (e.key === 'Escape') { setListOpen(false); setListTitle(''); } }} />
                      <div className="add-list-pop-actions">
                        <button className="btn-ghost btn-sm" onClick={() => { setListOpen(false); setListTitle(''); }}>Cancel</button>
                        <button className="btn-primary btn-sm" onClick={createList} disabled={listBusy || !listTitle.trim()}><Plus size={13} /> Add list</button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {quota?.locked && (
          <div className="demo-banner lock-banner" role="alert">
            <span className="demo-banner-ic"><Lock size={15} /></span>
            <span><b>This board is read-only.</b> It has {quota.used} collaborators but the free plan allows {quota.limit}, because the Pro plan has ended.
              {isOwner ? ' Remove people from the board, or get Pro, to unlock it.' : ' The board owner needs to remove people or get Pro to unlock it.'}</span>
            {isOwner && <button className="btn-primary btn-sm" onClick={() => navigate('/billing')}>Get Pro</button>}
          </div>
        )}

        {isDemoViewer && (
          <div className="demo-banner" role="note">
            <span className="demo-banner-ic"><Eye size={15} /></span>
            <span><b>This is a demo board.</b> Look around to see what meetasco can do: open cards, try the tools and filters. Only its members can make changes.</span>
            <button className="btn-primary btn-sm" onClick={() => navigate('/', { state: { createBoard: true } })}>Create your own board</button>
          </div>
        )}

        {dups.length > 0 && dupMin && (
          <button className="dup-banner-mini" onClick={toggleDupMin} title="Show the duplicates banner">
            <GitMerge size={13} /> {dups.length} possible duplicate{dups.length === 1 ? '' : 's'} <ChevronDown size={13} />
          </button>
        )}
        {dups.length > 0 && !dupMin && (
          <div className="dup-banner" role="status">
            <span className="dup-banner-ic"><GitMerge size={15} /></span>
            <span className="dup-banner-text">
              <b>{dups.length} possible duplicate{dups.length === 1 ? '' : 's'}</b>
              {' '}· cards marked <em>Duplicate?</em> look like another card on this board.
              {!dupCanMerge && ' The board owner will decide whether to merge them.'}
            </span>
            {dupCanMerge && dups.length > 0 && (
              <button className="btn-ghost btn-sm" onClick={() => setMergeFlag([...dups].sort((a, b) => b.score - a.score)[0])}>Merge the closest pair</button>
            )}
            <button className="btn-primary btn-sm" onClick={() => setTool('duplicates')}>{dupCanMerge ? 'Review duplicates' : 'See duplicates'}</button>
            <button className="btn-ghost btn-icon dup-banner-min" onClick={toggleDupMin} aria-label="Minimize" title="Minimize"><ChevronUp size={15} /></button>
          </div>
        )}

        {view === 'kanban' ? (
          <KanbanBoard
            board={board}
            cardFilter={cardFilter}
            filtersActive={filtersActive(filters)}
            sortActive={sortBy !== 'manual'}
            cardSort={cardSort}
            onCardClick={(card) => setSelectedCard(card)}
            onBoardChange={applyBoardChange}
            userPerms={userPerms}
            zoom={zoom / 100}
            canManageLists={isOwner || myRole === 'owner' || myRole === 'admin' || !!currentUser?.is_admin}
            onManageList={(l) => setManagingList(l)}
            onRuleError={(m) => { setRuleToast(m); window.setTimeout(() => setRuleToast(null), 6000); reloadBoard(); }}
          />
        ) : (
          <BoardTable board={board} cardFilter={cardFilter} onCardClick={(card) => setSelectedCard(card)} />
        )}
      </div>

      {selectedCard && (
        <CardModal
          canComment={!isDemoViewer}
          card={selectedCard}
          lists={board.lists}
          users={boardMembers.map((m) => m.user)}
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
      {mergeFlag && (
        <MergeModal flag={mergeFlag} onClose={() => setMergeFlag(null)}
          onMerged={() => { setMergeFlag(null); reloadBoard(); loadDuplicates(); }} />
      )}
      {membersOpen && board && (
        <MembersModal boardId={board.id} ownerId={board.owner_id} me={currentUser} myRole={isOwner ? 'owner' : myRole}
          canRemove={userPerms.can_manage_members} members={boardMembers} roles={roles} permissions={permissions}
          onPermissionsChanged={setPermissions} onChanged={() => { reloadRoles(); reloadBoard(); }} onClose={() => setMembersOpen(false)} />
      )}
      {tour && <BoardTour steps={tour === 'owner' ? OWNER_TOUR : MEMBER_TOUR} onClose={closeTour} />}

      {managingList && (
        <ListSettingsModal
          list={managingList}
          members={boardMembers}
          roles={roles}
          onClose={() => setManagingList(null)}
          onSaved={(l) => setBoard((b) => (b ? { ...b, lists: b.lists.map((x) => (x.id === l.id ? { ...x, ...l, cards: x.cards } : x)) } : b))}
        />
      )}

      {ruleToast && (
        <div className="rule-toast" role="alert">
          <Lock size={15} />
          <span>{ruleToast}</span>
          <button className="btn-ghost btn-icon" onClick={() => setRuleToast(null)} aria-label="Dismiss"><X size={14} /></button>
        </div>
      )}

      {similarToast && (
        <div className="similar-toast" role="status">
          <GitMerge size={16} />
          <div>
            <strong>This looks like an existing card</strong>
            <span>“{similarToast.title}” is {similarToast.hit.score}% similar to “{similarToast.hit.card.title}” (#{similarToast.hit.card.id}). The board owner has been told so they can merge them if needed.</span>
          </div>
          <button className="btn-ghost btn-xs" onClick={() => { setSimilarToast(null); setTool('duplicates'); }}>View</button>
          <button className="btn-ghost btn-icon" onClick={() => setSimilarToast(null)} aria-label="Dismiss"><X size={13} /></button>
        </div>
      )}
    </Layout>
    </DuplicatesContext.Provider>
  );
}
