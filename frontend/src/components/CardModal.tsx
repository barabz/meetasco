import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { X, Trash2, Check, MessageSquare, Send, Pencil, Paperclip, Download, Plus, Search, Tag, Lock, Flag, Archive, Palette, History, GitMerge } from 'lucide-react';
import type { Card, User, List, Label, Comment, Attachment, UserPerms, Priority, Activity } from '../types';
import ChecklistSection from './ChecklistSection';
import PriorityManager from './PriorityManager';
import ActivityFeed from './ActivityFeed';
import DescriptionView from './DescriptionView';
import LiveDescEditor from './LiveDescEditor';
import { AttachmentThumb, ImageViewer } from './AttachmentPreview';
import RevisionModal from './RevisionModal';
import type { DescItem } from '../utils/descChecklist';
import { useDuplicates } from './duplicates';
import { useAuth } from '../context/AuthContext';
import api from '../api/client';
import { format, parseISO } from 'date-fns';
import { askConfirm, showToast } from '../utils/dialog';

interface Props {
  card: Card;
  lists: List[];
  users: User[];
  boardLabels: Label[];
  priorities: Priority[];
  onPrioritiesChanged: (p: Priority[]) => void;
  userPerms?: UserPerms;
  /** false on demo boards for people who aren't members */
  canComment?: boolean;
  onClose: () => void;
  onUpdated: (card: Card) => void;
  onDeleted: (cardId: number) => void;
  onLabelsChanged?: (labels: Label[]) => void;
  onArchived?: (cardId: number) => void;
}

const COVER_COLORS = ['#d97757', '#5a90a8', '#7b8c60', '#b85040', '#8b7355', '#7c3aed', '#14b8a6', '#eab308', '#475569'];

const LABEL_COLORS = [
  '#ef4444', '#f97316', '#f59e0b', '#eab308',
  '#84cc16', '#22c55e', '#14b8a6', '#06b6d4',
  '#3b82f6', '#6366f1', '#8b5cf6', '#a855f7',
  '#ec4899', '#f43f5e', '#64748b', '#475569',
];

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function hexToRgb(hex: string) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return { r, g, b };
}

function getLabelTextColor(hex: string) {
  const { r, g, b } = hexToRgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.5 ? '#000' : '#fff';
}

// today in the person's own time zone (toISOString would give the UTC date, which is still "yesterday" early in the morning here)
const TODAY_DATE = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();

function parseDeadline(dl: string | null) {
  if (!dl) return { date: '', time: '' };
  const d = dl.slice(0, 10);
  const t = dl.slice(11, 16) || '00:00';
  return { date: d, time: t };
}

export default function CardModal({ card, lists, users, boardLabels, priorities, onPrioritiesChanged, userPerms, canComment = true, onClose, onUpdated, onDeleted, onLabelsChanged, onArchived }: Props) {
  const { user: me } = useAuth();

  // Resolved permissions (default full access when not provided)
  const canEditCard      = userPerms?.can_edit_card      ?? true;
  const canManageLabels  = userPerms?.can_manage_labels  ?? true;
  const canAssignMembers = userPerms?.can_assign_members ?? true;
  const canDeleteCard    = userPerms?.can_delete_card    ?? true;

  // Toast for permission denials
  const [permDenied, setPermDenied] = useState('');
  const denyPerm = (msg: string) => {
    setPermDenied(msg);
    setTimeout(() => setPermDenied(''), 3000);
  };

  const [title, setTitle]         = useState(card.title);
  const [desc, setDesc]           = useState(card.description);
  const init = parseDeadline(card.deadline);
  const [deadlineDate, setDeadlineDate] = useState(init.date);
  const [deadlineTime, setDeadlineTime] = useState(init.time);
  const [saving, setSaving]       = useState(false);
  const [startDate, setStartDate] = useState(card.start_date ? card.start_date.slice(0, 10) : '');
  const [showPriority, setShowPriority] = useState(false);
  const [showCover, setShowCover] = useState(false);

  // The priority and cover pickers open under their button; when that button is near the edge of the
  // card window they would be cut off, so slide them back inside the visible area.
  useLayoutEffect(() => {
    for (const sel of ['.prio-popover', '.cover-popover']) {
      const pop = document.querySelector<HTMLElement>(sel);
      if (!pop) continue;
      pop.style.left = '0px';
      let box: HTMLElement | null = pop.parentElement;
      while (box && getComputedStyle(box).overflowX === 'visible' && getComputedStyle(box).overflowY === 'visible') box = box.parentElement;
      const bounds = (box ?? document.body).getBoundingClientRect();
      const r = pop.getBoundingClientRect();
      const tooFar = r.right - (Math.min(bounds.right, window.innerWidth) - 10);
      if (tooFar > 0) pop.style.left = `${-Math.min(tooFar, r.left - Math.max(bounds.left, 0) - 10)}px`;
    }
  }, [showPriority, showCover]);
  const [editingDesc, setEditingDesc] = useState(!card.description);
  const [descCursor, setDescCursor] = useState<number | null>(null);   // where to put the cursor when editing opens
  const [descAnchor, setDescAnchor] = useState<number | null>(null);   // where on screen the person clicked
  const [revItem, setRevItem] = useState<DescItem | null>(null);
  const commentLock = useRef(false);
  const dupCtx = useDuplicates();
  const dupFlags = [...(dupCtx.flagged.get(card.id) ?? [])].sort((a, b) => b.score - a.score);
  const [rightTab, setRightTab] = useState<'comments' | 'activity'>('comments');
  const [activity, setActivity] = useState<Activity[]>([]);
  const priorityRef = useRef<HTMLDivElement>(null);
  const coverRef = useRef<HTMLDivElement>(null);

  // Labels
  const [cardLabelIds, setCardLabelIds] = useState<number[]>(card.labels.map((l) => l.id));
  const [allLabels, setAllLabels]       = useState<Label[]>(boardLabels);
  const [showLabelDropdown, setShowLabelDropdown] = useState(false);
  const [showCreateLabel, setShowCreateLabel]     = useState(false);
  const [pickerColor, setPickerColor] = useState(LABEL_COLORS[0]);
  const [pickerName, setPickerName]   = useState('');
  const [editingLabel, setEditingLabel] = useState<Label | null>(null);
  const labelDropdownRef = useRef<HTMLDivElement>(null);

  // Members
  const [memberIds, setMemberIds]       = useState<number[]>(card.members.map((u) => u.id));
  const [showMemberPicker, setShowMemberPicker] = useState(false);
  const [memberSearch, setMemberSearch] = useState('');
  const memberPickerRef = useRef<HTMLDivElement>(null);

  // Comments
  const [comments, setComments]     = useState<Comment[]>([]);
  const [newComment, setNewComment] = useState('');
  const [editingCid, setEditingCid] = useState<number | null>(null);
  const [editContent, setEditContent] = useState('');
  const commentsEndRef = useRef<HTMLDivElement>(null);

  // Attachments
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [viewing, setViewing] = useState<{ url: string; a: Attachment } | null>(null);   // image open full size
  const [uploading, setUploading]     = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Resizable comments panel
  const [commentWidth, setCommentWidth] = useState(360);
  const isResizing = useRef(false);
  const startX = useRef(0);
  const startWidth = useRef(0);

  useEffect(() => {
    api.get(`/api/cards/${card.id}/comments`).then(({ data }) => setComments(data));
    api.get(`/api/cards/${card.id}/attachments`).then(({ data }) => setAttachments(data));
  }, [card.id]);

  useEffect(() => {
    if (rightTab !== 'activity') return;
    api.get(`/api/cards/${card.id}/activity`).then(({ data }) => setActivity(data));
  }, [rightTab, card.id, card.updated_at, card.comment_count]);

  // Resizing mouse events
  const handleResizeMouseDown = useCallback((e: React.MouseEvent) => {
    isResizing.current = true;
    startX.current = e.clientX;
    startWidth.current = commentWidth;
    e.preventDefault();
  }, [commentWidth]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!isResizing.current) return;
      const delta = startX.current - e.clientX;
      setCommentWidth(Math.max(240, Math.min(600, startWidth.current + delta)));
    };
    const onUp = () => { isResizing.current = false; };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  }, []);

  // Close dropdowns on outside click
  useEffect(() => {
    function handler(e: MouseEvent) {
      if (labelDropdownRef.current && !labelDropdownRef.current.contains(e.target as Node)) {
        setShowLabelDropdown(false);
      }
      if (memberPickerRef.current && !memberPickerRef.current.contains(e.target as Node)) {
        setShowMemberPicker(false);
      }
      if (priorityRef.current && !priorityRef.current.contains(e.target as Node)) setShowPriority(false);
      if (coverRef.current && !coverRef.current.contains(e.target as Node)) setShowCover(false);
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const handleSave = async () => {
    setSaving(true);
    try {
      const dl = deadlineDate
        ? `${deadlineDate}T${deadlineTime || '00:00'}`
        : null;
      const { data } = await api.put(`/api/cards/${card.id}`, {
        title: title.trim() || card.title,
        description: desc,
        deadline: dl,
        start_date: startDate ? `${startDate}T00:00` : null,
        list_id: card.list_id,
      });
      onUpdated(data);
      // done: close the card and say so
      onClose();
      showToast('Card saved');
    } catch (e) {
      const d = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      showToast(typeof d === 'string' ? d : "Couldn't save the card. Please try again.", 'error');
    } finally {
      setSaving(false);
    }
  };

  const saveDesc = async (next: string) => {
    setDesc(next);
    await applyNow({ description: next });
  };

  const applyNow = async (patch: Record<string, unknown>) => {
    try {
      const { data } = await api.put(`/api/cards/${card.id}`, patch);
      onUpdated(data);
    } catch {
      denyPerm("You don't have permission to edit cards");
    }
  };

  const handleArchive = async () => {
    await api.post(`/api/cards/${card.id}/archive`);
    onArchived?.(card.id);
  };

  const handleDelete = async () => {
    if (!(await askConfirm('Delete this card permanently? (Archive keeps it so you can restore it later.)'))) return;
    await api.delete(`/api/cards/${card.id}`);
    onDeleted(card.id);
  };

  // ── Labels ──────────────────────────────────────────────────────────────────
  const toggleCardLabel = async (labelId: number) => {
    if (cardLabelIds.includes(labelId)) {
      await api.delete(`/api/cards/${card.id}/labels/${labelId}`);
      setCardLabelIds((prev) => prev.filter((id) => id !== labelId));
    } else {
      await api.post(`/api/cards/${card.id}/labels/${labelId}`);
      setCardLabelIds((prev) => [...prev, labelId]);
    }
  };

  const boardId = allLabels[0]?.board_id ?? lists.find((l) => l.id === card.list_id)?.board_id ?? 0;

  const handleCreateLabel = async () => {
    if (!boardId) return;
    const { data } = await api.post(`/api/boards/${boardId}/labels`, { color: pickerColor, name: pickerName });
    setAllLabels((prev) => {
      const next = [...prev, data];
      onLabelsChanged?.(next);
      return next;
    });
    setPickerName('');
    setShowCreateLabel(false);
  };

  const handleUpdateLabel = async () => {
    if (!editingLabel) return;
    const { data } = await api.put(`/api/labels/${editingLabel.id}`, { color: pickerColor, name: pickerName });
    setAllLabels((prev) => {
      const next = prev.map((l) => (l.id === editingLabel.id ? data : l));
      onLabelsChanged?.(next);
      return next;
    });
    setEditingLabel(null); setPickerName(''); setShowCreateLabel(false);
  };

  const handleDeleteLabel = async (labelId: number) => {
    await api.delete(`/api/labels/${labelId}`);
    setAllLabels((prev) => {
      const next = prev.filter((l) => l.id !== labelId);
      onLabelsChanged?.(next);
      return next;
    });
    setCardLabelIds((prev) => prev.filter((id) => id !== labelId));
  };

  // ── Members ─────────────────────────────────────────────────────────────────
  const toggleMember = async (userId: number) => {
    if (memberIds.includes(userId)) {
      await api.delete(`/api/cards/${card.id}/members/${userId}`);
      setMemberIds((prev) => prev.filter((id) => id !== userId));
    } else {
      await api.post(`/api/cards/${card.id}/members/${userId}`);
      setMemberIds((prev) => [...prev, userId]);
    }
  };

  const filteredUsers = users.filter((u) =>
    u.full_name.toLowerCase().includes(memberSearch.toLowerCase()) ||
    u.username.toLowerCase().includes(memberSearch.toLowerCase())
  );

  // ── Comments ────────────────────────────────────────────────────────────────
  const handleAddComment = async () => {
    if (!newComment.trim() || commentLock.current) return;
    commentLock.current = true;
    const { data } = await api.post(`/api/cards/${card.id}/comments`, { content: newComment.trim() }).finally(() => { commentLock.current = false; });
    setComments((prev) => [...prev, data]);
    setNewComment('');
    setTimeout(() => commentsEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
  };

  const handleEditComment = async (commentId: number) => {
    if (!editContent.trim()) return;
    const { data } = await api.put(`/api/comments/${commentId}`, { content: editContent.trim() });
    setComments((prev) => prev.map((c) => (c.id === commentId ? data : c)));
    setEditingCid(null);
  };

  const handleDeleteComment = async (commentId: number) => {
    await api.delete(`/api/comments/${commentId}`);
    setComments((prev) => prev.filter((c) => c.id !== commentId));
  };

  // ── Attachments ─────────────────────────────────────────────────────────────
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const { data } = await api.post(`/api/cards/${card.id}/attachments`, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setAttachments((prev) => [...prev, data]);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDeleteAttachment = async (id: number) => {
    await api.delete(`/api/attachments/${id}`);
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const handleDownloadAttachment = async (id: number, filename: string) => {
    const { data } = await api.get(`/api/attachments/${id}/download`, { responseType: 'blob' });
    const url = URL.createObjectURL(data);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const activeLabels = allLabels.filter((l) => cardLabelIds.includes(l.id));

  return createPortal(
    <div className="modal-overlay card-modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal-container card-modal">

        {/* ── Header ── */}
        <div className="modal-header">
          <input
            className={`modal-title-input${!canEditCard ? ' modal-title-input--readonly' : ''}`}
            value={title}
            readOnly={!canEditCard}
            onChange={canEditCard ? (e) => setTitle(e.target.value) : undefined}
            onClick={!canEditCard ? () => denyPerm("You don't have permission to edit cards") : undefined}
            title={!canEditCard ? "You don't have permission to edit cards" : undefined}
          />
          <button className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>

        {/* ── Permission denied toast ── */}
        {permDenied && (
          <div className="perm-denied-toast">
            <Lock size={13} />
            {permDenied}
          </div>
        )}

        <div className="modal-body">

          {/* ── LEFT: main content ── */}
          <div className="modal-main">
            {dupFlags.length > 0 && (
              <div className="card-dup-notice" role="note">
                <GitMerge size={15} />
                <div>
                  <strong>This card may be a duplicate</strong>
                  {dupFlags.map((f) => {
                    const other = f.card.id === card.id ? f.similar : f.card;
                    return <span key={f.id}>{f.score}% similar to <b>“{other.title}”</b> (#{other.id}, {other.list_title})</span>;
                  })}
                </div>
                <button className="btn-primary btn-sm" onClick={() => (dupCtx.canMerge ? dupCtx.review(dupFlags[0]) : dupCtx.openPanel())}>
                  {dupCtx.canMerge ? 'Compare & merge' : 'See duplicates'}
                </button>
              </div>
            )}

            {/* ── Top functions row ── */}
            <div className="modal-top-bar">

              {/* Deadline */}
              <div className="top-bar-field">
                <span className="top-bar-label">Due date</span>
                <input
                  type="date"
                  className="modal-input deadline-date-input"
                  value={deadlineDate}
                  min={TODAY_DATE}
                  disabled={!canEditCard}
                  onChange={canEditCard ? (e) => setDeadlineDate(e.target.value) : undefined}
                  onClick={!canEditCard ? () => denyPerm("You don't have permission to edit cards") : undefined}
                />
                <input
                  type="time"
                  className="modal-input deadline-time-input"
                  value={deadlineTime}
                  disabled={!deadlineDate || !canEditCard}
                  onChange={canEditCard ? (e) => setDeadlineTime(e.target.value) : undefined}
                />
                {deadlineDate && canEditCard && (
                  <button
                    className="deadline-clear-btn"
                    title="Clear deadline"
                    onClick={() => { setDeadlineDate(''); setDeadlineTime(''); }}
                  >×</button>
                )}
              </div>

              {/* Start date */}
              <div className="top-bar-field">
                <span className="top-bar-label">Start date</span>
                <input
                  type="date"
                  className="modal-input deadline-date-input"
                  value={startDate}
                  max={deadlineDate || undefined}
                  disabled={!canEditCard}
                  onChange={canEditCard ? (e) => setStartDate(e.target.value) : undefined}
                />
                {startDate && canEditCard && (
                  <button className="deadline-clear-btn" title="Clear start date" onClick={() => setStartDate('')}>×</button>
                )}
              </div>

              {/* Priority */}
              <div className="top-bar-field prio-field" ref={priorityRef}>
                <span className="top-bar-label">Priority</span>
                <button
                  className="prio-trigger"
                  onClick={() => setShowPriority((v) => !v)}
                  aria-expanded={showPriority}
                >
                  {card.priority ? (
                    <span className="priority-badge" style={{ '--pc': card.priority.color } as React.CSSProperties}><i /> {card.priority.name}</span>
                  ) : (
                    <span className="prio-trigger-empty"><Flag size={13} /> Set priority</span>
                  )}
                </button>
                {showPriority && (
                  <div className="prio-popover">
                    <div className="prio-popover-head">Priority</div>
                    <PriorityManager
                      boardId={card.priority?.board_id ?? lists.find((l) => l.id === card.list_id)?.board_id ?? 0}
                      priorities={priorities}
                      canManage={canManageLabels}
                      onChange={onPrioritiesChanged}
                      selectedId={card.priority_id ?? null}
                      onSelect={(id) => { if (canEditCard) { applyNow({ priority_id: id }); setShowPriority(false); } else denyPerm("You don't have permission to edit cards"); }}
                    />
                  </div>
                )}
              </div>

              {/* Cover */}
              <div className="top-bar-field cover-field" ref={coverRef}>
                <span className="top-bar-label">Cover</span>
                <button className="top-bar-icon-btn" onClick={() => canEditCard ? setShowCover((v) => !v) : denyPerm("You don't have permission to edit cards")} title="Card cover color">
                  {card.cover_color ? <span className="cover-dot" style={{ background: card.cover_color }} /> : <Palette size={14} />}
                </button>
                {showCover && (
                  <div className="cover-popover">
                    <div className="cover-swatches">
                      {COVER_COLORS.map((c) => (
                        <button key={c} className={`cover-swatch${card.cover_color === c ? ' is-selected' : ''}`}
                          style={{ background: c }} aria-label={`Cover ${c}`}
                          onClick={() => { applyNow({ cover_color: c }); setShowCover(false); }} />
                      ))}
                    </div>
                    {card.cover_color && (
                      <button className="btn-ghost btn-sm" onClick={() => { applyNow({ cover_color: null }); setShowCover(false); }}>Remove cover</button>
                    )}
                  </div>
                )}
              </div>

              {/* Members */}
              <div className="top-bar-field" ref={memberPickerRef}>
                <span className="top-bar-label">Members</span>
                <div className="member-avatars">
                  {memberIds.map((uid) => {
                    const u = users.find((x) => x.id === uid) ?? card.members.find((x) => x.id === uid);
                    if (!u) return null;
                    return (
                      <div
                        key={uid}
                        className="member-bubble"
                        style={{ backgroundColor: u.avatar_color }}
                        title={u.full_name}
                      >
                        {u.full_name[0].toUpperCase()}
                      </div>
                    );
                  })}
                  <button
                    className="member-add-btn"
                    onClick={() => canAssignMembers ? setShowMemberPicker((v) => !v) : denyPerm("You don't have permission to assign members")}
                    title={canAssignMembers ? "Add member" : "No permission"}
                  >
                    <Plus size={14} />
                  </button>
                </div>
                {showMemberPicker && (
                  <div className="member-picker-dropdown">
                    <div className="member-picker-search">
                      <Search size={13} />
                      <input
                        autoFocus
                        placeholder="Search members…"
                        value={memberSearch}
                        onChange={(e) => setMemberSearch(e.target.value)}
                      />
                    </div>
                    <div className="member-picker-list">
                      {filteredUsers.map((u) => (
                        <button
                          key={u.id}
                          className={`member-picker-item${memberIds.includes(u.id) ? ' active' : ''}`}
                          onClick={() => toggleMember(u.id)}
                        >
                          <div className="member-bubble sm" style={{ backgroundColor: u.avatar_color }}>
                            {u.full_name[0].toUpperCase()}
                          </div>
                          <span>{u.full_name}</span>
                          <span className="member-picker-username">@{u.username}</span>
                          {memberIds.includes(u.id) && <Check size={13} className="member-check" />}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Attachments add */}
              <div className="top-bar-field">
                <span className="top-bar-label">Attach</span>
                <button
                  className="top-bar-icon-btn"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  title="Add attachment"
                >
                  <Paperclip size={14} />
                  {uploading ? '…' : ''}
                </button>
                <input ref={fileInputRef} type="file" style={{ display: 'none' }} onChange={handleFileUpload} />
              </div>
            </div>

            {/* ── Labels row ── */}
            <div className="labels-row-wrap" ref={labelDropdownRef}>
              <div className="labels-row">
                <Tag size={13} className="labels-row-icon" />
                {activeLabels.map((label) => (
                  <span
                    key={label.id}
                    className="label-pill"
                    style={{ backgroundColor: label.color, color: getLabelTextColor(label.color) }}
                  >
                    {label.name || <em style={{ opacity: 0.7 }}>Unnamed</em>}
                  </span>
                ))}
                <button
                  className="label-pill-add"
                  onClick={() => {
                    if (!canManageLabels) { denyPerm("You don't have permission to manage labels"); return; }
                    setShowLabelDropdown((v) => !v); setShowCreateLabel(false); setEditingLabel(null);
                  }}
                  title={canManageLabels ? "Edit labels" : "No permission"}
                >
                  <Plus size={13} />
                </button>
              </div>

              {/* Label list dropdown */}
              {showLabelDropdown && (
                <div className="label-dropdown">
                  <div className="label-dropdown-list">
                    {allLabels.map((label) => {
                      const on = cardLabelIds.includes(label.id);
                      return (
                        <div key={label.id} className="label-dropdown-row">
                          <button
                            className={`label-dropdown-toggle${on ? ' active' : ''}`}
                            onClick={() => toggleCardLabel(label.id)}
                          >
                            <span
                              className="label-pill sm"
                              style={{ backgroundColor: label.color, color: getLabelTextColor(label.color) }}
                            >
                              {label.name || <em style={{ opacity: 0.7 }}>Unnamed</em>}
                            </span>
                            {on && <Check size={13} className="label-dropdown-check" />}
                          </button>
                          <button className="label-edit-btn" title="Edit" onClick={() => {
                            setEditingLabel(label); setPickerColor(label.color); setPickerName(label.name);
                            setShowCreateLabel(true);
                          }}>
                            <Pencil size={11} />
                          </button>
                          <button className="label-edit-btn danger" title="Delete" onClick={() => handleDeleteLabel(label.id)}>
                            <Trash2 size={11} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  <div className="label-dropdown-footer">
                    <button
                      className="label-dropdown-new"
                      onClick={() => { setEditingLabel(null); setPickerColor(LABEL_COLORS[0]); setPickerName(''); setShowCreateLabel((v) => !v); }}
                    >
                      <Plus size={13} /> Add new label
                    </button>
                  </div>
                </div>
              )}

              {/* Label create / edit panel — floats to the right of the dropdown */}
              {showLabelDropdown && showCreateLabel && (
                <div className="label-create-panel">
                  <div className="label-create-panel-header">
                    <span className="picker-hint">{editingLabel ? 'Edit label' : 'New label'}</span>
                    <button className="label-panel-close" onClick={() => { setShowCreateLabel(false); setEditingLabel(null); setPickerName(''); }}>
                      <X size={13} />
                    </button>
                  </div>
                  <div className="color-grid">
                    {LABEL_COLORS.map((c) => (
                      <button
                        key={c}
                        className={`color-swatch${pickerColor === c ? ' selected' : ''}`}
                        style={{ backgroundColor: c }}
                        onClick={() => setPickerColor(c)}
                      />
                    ))}
                  </div>
                  <div className="label-preview-row">
                    <span
                      className="label-pill"
                      style={{ backgroundColor: pickerColor, color: getLabelTextColor(pickerColor) }}
                    >
                      {pickerName || 'Preview'}
                    </span>
                  </div>
                  <input
                    autoFocus
                    className="modal-input"
                    placeholder="Label name (optional)"
                    value={pickerName}
                    onChange={(e) => setPickerName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') editingLabel ? handleUpdateLabel() : handleCreateLabel(); if (e.key === 'Escape') { setShowCreateLabel(false); setEditingLabel(null); } }}
                  />
                  <div className="picker-actions">
                    {editingLabel ? (
                      <>
                        <button className="btn-primary btn-sm" onClick={handleUpdateLabel}>Update</button>
                        <button className="btn-ghost btn-sm" onClick={() => { setEditingLabel(null); setPickerName(''); setShowCreateLabel(false); }}>Cancel</button>
                      </>
                    ) : (
                      <button className="btn-primary btn-sm" onClick={handleCreateLabel}>Create</button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* ── Attachments list ── */}
            {attachments.length > 0 && (
              <div className="attachment-list">
                {attachments.map((a) => (
                  <div key={a.id} className="attachment-item">
                    <AttachmentThumb a={a} onOpen={(url) => setViewing({ url, a })} />
                    <div className="attachment-info">
                      <span className="attachment-name">{a.filename}</span>
                      <span className="attachment-meta">{formatBytes(a.file_size)} · {format(parseISO(a.created_at), 'MMM d')}</span>
                    </div>
                    <div className="attachment-actions">
                      <button className="attachment-btn" title="Download" onClick={() => handleDownloadAttachment(a.id, a.filename)}>
                        <Download size={13} />
                      </button>
                      <button className="attachment-btn danger" title="Delete" onClick={() => handleDeleteAttachment(a.id)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {viewing && (
              <ImageViewer url={viewing.url} name={viewing.a.filename} onClose={() => setViewing(null)}
                onDownload={() => handleDownloadAttachment(viewing.a.id, viewing.a.filename)} />
            )}

            {/* ── Checklists ── */}
            <ChecklistSection card={card} canEdit={canEditCard} onUpdated={onUpdated} />

            {/* ── Description (bottom) ── */}
            <div className="modal-field desc-field">
              <div className="desc-label-row">
                <label className="field-label">Description</label>
                {canEditCard && !editingDesc && (
                  <button className="btn-ghost btn-sm" onClick={() => { setDescCursor(null); setDescAnchor(null); setEditingDesc(true); }}><Pencil size={13} /> Edit</button>
                )}
                {editingDesc && canEditCard && desc.trim() && (
                  <button className="btn-ghost btn-sm" onClick={() => { setEditingDesc(false); saveDesc(desc); }}><Check size={13} /> Done</button>
                )}
              </div>
              {editingDesc && canEditCard ? (
                <LiveDescEditor
                  cardId={card.id}
                  onAttachmentAdded={(a) => setAttachments((prev) => (prev.some((x) => x.id === a.id) ? prev : [...prev, a]))}
                  value={desc}
                  autoFocus={!!card.description}
                  initialCursor={descCursor}
                  anchorY={descAnchor}
                  onChange={setDesc}
                  onBlur={() => { if (desc.trim()) { setEditingDesc(false); if (desc !== card.description) saveDesc(desc); } }}
                />
              ) : desc.trim() ? (
                <DescriptionView
                  desc={desc}
                  canEdit={canEditCard}
                  onChange={saveDesc}
                  onEdit={(cursor, y) => { setDescCursor(cursor ?? null); setDescAnchor(y ?? null); setEditingDesc(true); }}
                  onOpenItem={setRevItem}
                />
              ) : (
                <p className="md-empty">{canEditCard ? '' : 'No description.'}</p>
              )}
              {revItem && (
                <RevisionModal
                  desc={desc}
                  item={revItem}
                  canEdit={canEditCard}
                  author={me?.full_name || me?.username || 'Someone'}
                  cardTitle={title}
                  onSave={saveDesc}
                  onClose={() => setRevItem(null)}
                />
              )}
            </div>
          </div>

          {/* ── Resize handle ── */}
          <div
            className="modal-resize-handle"
            onMouseDown={handleResizeMouseDown}
            title="Drag to resize"
          />

          {/* ── RIGHT: comments panel ── */}
          <div className="modal-comments-panel" style={{ width: commentWidth, minWidth: commentWidth }}>
            <div className="comments-panel-header panel-tabs" role="tablist">
              <button role="tab" aria-selected={rightTab === 'comments'} className={rightTab === 'comments' ? 'is-active' : ''} onClick={() => setRightTab('comments')}>
                <MessageSquare size={14} /> Comments <span className="comments-count">{comments.length}</span>
              </button>
              <button role="tab" aria-selected={rightTab === 'activity'} className={rightTab === 'activity' ? 'is-active' : ''} onClick={() => setRightTab('activity')}>
                <History size={14} /> Activity
              </button>
            </div>

            {rightTab === 'activity' && (
              <div className="comments-list">
                <ActivityFeed items={activity} showTarget={false} empty="No activity recorded for this card yet." />
              </div>
            )}

            <div className="comments-list" style={rightTab === 'activity' ? { display: 'none' } : undefined}>
              {comments.map((c) => (
                <div key={c.id} className="comment-item">
                  <div className="comment-avatar" style={{ backgroundColor: c.author.avatar_color }}>
                    {c.author.full_name[0].toUpperCase()}
                  </div>
                  <div className="comment-body">
                    <div className="comment-meta">
                      <span className="comment-author">{c.author.full_name}</span>
                      <span className="comment-time">{format(parseISO(c.created_at), 'MMM d, h:mm a')}</span>
                      {me?.id === c.author_id && (
                        <div className="comment-actions">
                          <button className="comment-action-btn" onClick={() => { setEditingCid(c.id); setEditContent(c.content); }}>
                            <Pencil size={12} />
                          </button>
                          <button className="comment-action-btn danger" onClick={() => handleDeleteComment(c.id)}>
                            <Trash2 size={12} />
                          </button>
                        </div>
                      )}
                    </div>
                    {editingCid === c.id ? (
                      <div className="comment-edit">
                        <textarea
                          className="comment-textarea"
                          value={editContent}
                          autoFocus
                          onChange={(e) => setEditContent(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleEditComment(c.id); }
                            if (e.key === 'Escape') setEditingCid(null);
                          }}
                        />
                        <div className="comment-edit-actions">
                          <button className="btn-primary btn-xs" onClick={() => handleEditComment(c.id)}>Save</button>
                          <button className="btn-ghost btn-xs" onClick={() => setEditingCid(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <p className="comment-content">{c.content}</p>
                    )}
                  </div>
                </div>
              ))}
              <div ref={commentsEndRef} />
            </div>

            {!canComment ? (
              <p className="comment-readonly" style={rightTab === 'activity' ? { display: 'none' } : undefined}>Only members of this demo board can comment.</p>
            ) : (
            <div className="comment-compose" style={rightTab === 'activity' ? { display: 'none' } : undefined}>
              <div className="comment-avatar" style={{ backgroundColor: me?.avatar_color ?? '#7c3aed' }}>
                {me?.full_name[0].toUpperCase() ?? '?'}
              </div>
              <div className="comment-input-wrap">
                <textarea
                  className="comment-textarea"
                  placeholder="Write a comment…  @username to mention"
                  rows={2}
                  value={newComment}
                  onChange={(e) => setNewComment(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleAddComment(); }
                  }}
                />
                <button className="comment-send-btn" onClick={handleAddComment} disabled={!newComment.trim()}>
                  <Send size={14} />
                </button>
              </div>
            </div>
            )}
          </div>
        </div>

        {/* ── Footer: lines up with the card details column, so Save sits right under what it saves ── */}
        <div className="modal-footer card-footer-split" style={{ '--cw': `${commentWidth}px` } as React.CSSProperties}>
          <div className="modal-footer-left">
            {canEditCard && (
              <button className="btn-ghost btn-sm" onClick={handleArchive}>
                <Archive size={14} /> Archive
              </button>
            )}
            {canDeleteCard && (
              <button className="btn-danger btn-sm" onClick={handleDelete}>
                <Trash2 size={14} /> Delete
              </button>
            )}
          </div>
          {canEditCard ? (
            <button className="btn-primary btn-sm" onClick={handleSave} disabled={saving}>
              {saving ? 'Saving…' : 'Save changes'}
            </button>
          ) : (
            <span className="perm-readonly-badge"><Lock size={12} /> Read-only</span>
          )}
        </div>
      </div>
    </div>
  , document.body);
}
