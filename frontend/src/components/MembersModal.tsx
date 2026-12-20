import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Users, SlidersHorizontal, Crown, UserMinus, ShieldCheck, User as UserIcon, Plus, Trash2, Lock, ChevronRight } from 'lucide-react';
import api from '../api/client';
import type { BoardPermission, User } from '../types';
import type { BoardRole } from './RolesPanel';
import { askConfirm } from '../utils/dialog';

export interface MemberRow { user: User; role: string; custom_role_id?: number | null; overrides?: Record<string, boolean> }

/** Every permission a role or a person can be given, in the order shown everywhere. */
const PERM_LIST: { key: string; label: string; desc: string }[] = [
  { key: 'can_add_card', label: 'Add cards', desc: 'Create new cards in lists' },
  { key: 'can_edit_card', label: 'Edit and move cards', desc: 'Change titles, descriptions, dates, checklists, and drag cards' },
  { key: 'can_delete_card', label: 'Delete cards', desc: 'Remove cards for good' },
  { key: 'can_assign_members', label: 'Assign people to cards', desc: 'Add or remove who works on a card' },
  { key: 'can_add_list', label: 'Add and rename lists', desc: 'Create lists and change their names' },
  { key: 'can_delete_list', label: 'Archive and delete lists', desc: 'Remove lists from the board' },
  { key: 'can_manage_labels', label: 'Manage labels and priorities', desc: 'Create, edit and delete labels and priorities' },
  { key: 'can_edit_board', label: 'Edit the board', desc: 'Change the board name, description, colour and cover' },
  { key: 'can_invite', label: 'Invite people', desc: 'Create invite links for this board' },
  { key: 'can_manage_members', label: 'Remove members', desc: 'Remove people from the board (only the owner removes admins)' },
];
const ROLE_COLORS = ['#0F6E61', '#2F6FE4', '#8B5CF6', '#CF2F68', '#E2A30B', '#FF7A1A', '#15834A', '#64748B'];

const errText = (e: unknown, fb: string) => (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail || fb;
const initials = (u: User) => (u.full_name || u.username).split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
const asMap = (x: unknown) => (x ?? {}) as Record<string, boolean>;

type Subject = { kind: 'owner' } | { kind: 'base'; role: 'admin' | 'member' } | { kind: 'custom'; id: number } | { kind: 'new' } | { kind: 'person'; id: number };
type Tab = 'people' | 'perms';

function PermToggle({ on, onClick, label, disabled }: { on: boolean; onClick: () => void; label: string; disabled?: boolean }) {
  return (
    <button className={`perm-toggle${on ? ' perm-toggle--on' : ''}`} onClick={onClick} disabled={disabled} role="switch" aria-checked={on} aria-label={label}>
      <span className="perm-toggle-thumb" />
    </button>
  );
}

/** The 10 permissions as on/off switches (for a role). */
function PermRows({ values, onToggle, disabled }: { values: Record<string, boolean>; onToggle: (k: string) => void; disabled: boolean }) {
  return (
    <div className="mbm-defaults">
      {PERM_LIST.map((p) => (
        <div key={p.key} className="perm-card">
          <div className="perm-card-info"><span className="perm-card-label">{p.label}</span><span className="perm-card-desc">{p.desc}</span></div>
          <PermToggle on={!!values[p.key]} onClick={() => onToggle(p.key)} label={p.label} disabled={disabled} />
        </div>
      ))}
    </div>
  );
}

interface Props {
  boardId: number;
  ownerId: number;
  me: User | null;
  myRole: string;                       // owner | admin | member
  canRemove: boolean;                   // has "Remove members"
  members: MemberRow[];
  roles: BoardRole[];
  permissions: BoardPermission[];
  onPermissionsChanged: (p: BoardPermission[]) => void;
  onChanged: () => void;                // reload members + roles
  onClose: () => void;
}

/** People, their roles, what each role or person may do, and removing people, all in one window. */
export default function MembersModal({ boardId, ownerId, me, myRole, canRemove, members, roles, permissions, onPermissionsChanged, onChanged, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('people');
  const [subject, setSubject] = useState<Subject>({ kind: 'base', role: 'member' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState({ name: '', description: '', color: ROLE_COLORS[0] });
  const isOwner = myRole === 'owner' || me?.id === ownerId || !!me?.is_admin;
  const isManager = isOwner || myRole === 'admin';

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const run = async (fn: () => Promise<unknown>, fail: string) => {
    if (busy) return false;
    setBusy(true); setError('');
    try { await fn(); onChanged(); return true; } catch (e) { setError(errText(e, fail)); return false; } finally { setBusy(false); }
  };

  const basePerm = (role: 'admin' | 'member') => permissions.find((p) => p.role === role);
  const personName = (m: MemberRow) => m.user.full_name || m.user.username;
  const people = [...members].sort((a, b) => {
    const rank = (m: MemberRow) => (m.user.id === ownerId ? 0 : m.role === 'admin' ? 1 : 2);
    return rank(a) - rank(b) || personName(a).localeCompare(personName(b));
  });
  const roleLabel = (m: MemberRow) => (m.user.id === ownerId ? 'Owner' : m.role === 'admin' ? 'Admin'
    : roles.find((r) => r.id === m.custom_role_id)?.name ?? 'Member');

  /* ── People tab ── */
  const roleValue = (m: MemberRow) => (m.user.id === ownerId ? 'owner' : m.custom_role_id && m.role !== 'admin' ? `role:${m.custom_role_id}` : m.role);
  const changeRole = async (m: MemberRow, value: string) => {
    if (value === 'owner') {
      if (!(await askConfirm(`Make ${personName(m)} the owner of this board? You'll stay on as an admin, and only they can hand it back.`))) return;
      return run(() => api.put(`/api/boards/${boardId}/members/${m.user.id}`, { role: 'owner' }), 'Could not change the owner');
    }
    return run(async () => {
      if (value === 'admin' || value === 'member') {
        if (m.custom_role_id) await api.put(`/api/boards/${boardId}/members/${m.user.id}/custom-role`, { role_id: null });
        if (m.role !== value) await api.put(`/api/boards/${boardId}/members/${m.user.id}`, { role: value });
      } else {
        if (m.role !== 'member') await api.put(`/api/boards/${boardId}/members/${m.user.id}`, { role: 'member' });
        await api.put(`/api/boards/${boardId}/members/${m.user.id}/custom-role`, { role_id: Number(value.slice(5)) });
      }
    }, 'Could not change the role');
  };
  const remove = async (m: MemberRow) => {
    if (!(await askConfirm(`Remove ${personName(m)} from this board? They lose access straight away. You can invite them again later.`))) return;
    run(() => api.delete(`/api/boards/${boardId}/members/${m.user.id}`), 'Could not remove this person');
  };

  /* ── Roles & permissions tab ── */
  const roleSource = (m: MemberRow): Record<string, boolean> => {
    if (m.role === 'admin') return asMap(basePerm('admin'));
    const r = m.custom_role_id ? roles.find((x) => x.id === m.custom_role_id) : undefined;
    return asMap(r ?? basePerm('member'));
  };
  const toggleBase = async (role: 'admin' | 'member', key: string) => {
    const cur = asMap(basePerm(role))[key];
    if (busy) return;
    setBusy(true); setError('');
    try {
      const { data } = await api.put(`/api/boards/${boardId}/permissions/${role}`, { [key]: !cur });
      onPermissionsChanged(permissions.map((p) => (p.role === role ? data : p)));
    } catch (e) { setError(errText(e, 'Could not change the permission')); } finally { setBusy(false); }
  };
  const saveCustom = (r: BoardRole, patch: Partial<BoardRole>) => {
    const { id: _i, board_id: _b, position: _p, member_count: _m, ...rest } = r; void _i; void _b; void _p; void _m;
    return run(() => api.put(`/api/boards/${boardId}/roles/${r.id}`, { ...rest, ...patch }), 'Could not save the role');
  };
  const createRole = async () => {
    if (!draft.name.trim()) { setError('Give the role a name'); return; }
    if (busy) return;
    setBusy(true); setError('');
    try {
      const { data } = await api.post<BoardRole>(`/api/boards/${boardId}/roles`, {
        ...draft, name: draft.name.trim(), can_add_card: true, can_edit_card: true, can_invite: true,
      });
      onChanged();
      setSubject({ kind: 'custom', id: data.id });
      setDraft({ name: '', description: '', color: ROLE_COLORS[0] });
    } catch (e) { setError(errText(e, 'Could not create the role')); } finally { setBusy(false); }
  };
  const deleteRole = async (r: BoardRole) => {
    if (!(await askConfirm(`Delete the "${r.name}" role? ${r.member_count ? `${r.member_count} ${r.member_count === 1 ? 'person goes' : 'people go'} back to the Member role.` : ''}`))) return;
    run(() => api.delete(`/api/boards/${boardId}/roles/${r.id}`), 'Could not delete the role').then((ok) => { if (ok) setSubject({ kind: 'base', role: 'member' }); });
  };
  const setOverride = (m: MemberRow, key: string, v: boolean | null) =>
    run(() => api.put(`/api/boards/${boardId}/members/${m.user.id}/permissions`, { overrides: { [key]: v } }), 'Could not change the permission');

  const openPerson = (m: MemberRow) => { setSubject({ kind: 'person', id: m.user.id }); setTab('perms'); };
  const same = (a: Subject, b: Subject) => JSON.stringify(a) === JSON.stringify(b);
  const peopleWithPerms = people.filter((m) => m.user.id !== ownerId);

  const renderPane = () => {
    if (subject.kind === 'owner') {
      return (
        <div className="mbm-pane-empty">
          <Crown size={22} />
          <h4>Owner</h4>
          <p>The owner can always do everything, so nobody can lock them out of their own board. To give someone else that power, make them the owner in <b>People</b>; you stay on as an admin.</p>
        </div>
      );
    }
    if (subject.kind === 'base') {
      return (
        <>
          <header className="mbm-pane-head">
            <span className="mbm-role-ic">{subject.role === 'admin' ? <ShieldCheck size={15} /> : <UserIcon size={15} />}</span>
            <div><h4>{subject.role === 'admin' ? 'Admin' : 'Member'} role</h4>
              <small>{subject.role === 'admin' ? 'People you make admins. They can also change roles and other people’s permissions.' : 'Everyone without a custom role.'}</small></div>
          </header>
          <PermRows values={asMap(basePerm(subject.role))} disabled={!isOwner || busy} onToggle={(k) => toggleBase(subject.role, k)} />
        </>
      );
    }
    if (subject.kind === 'new') {
      return (
        <>
          <header className="mbm-pane-head"><span className="mbm-role-ic"><Plus size={15} /></span><div><h4>New role</h4><small>For example QA, Designer or Client. You choose its permissions next.</small></div></header>
          <div className="mbm-role-form">
            <input className="form-input" autoFocus maxLength={40} placeholder="Role name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Enter') createRole(); }} />
            <input className="form-input" maxLength={200} placeholder="What is this role for? (optional)" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            <div className="roles-colors" role="radiogroup" aria-label="Role colour">
              {ROLE_COLORS.map((c) => <button key={c} role="radio" aria-checked={draft.color === c} className={draft.color === c ? 'on' : ''} style={{ background: c }} onClick={() => setDraft({ ...draft, color: c })} aria-label={c} />)}
            </div>
            <button className="btn-primary btn-sm" onClick={createRole} disabled={busy || !draft.name.trim()}><Plus size={13} /> Create role</button>
          </div>
        </>
      );
    }
    if (subject.kind === 'custom') {
      const r = roles.find((x) => x.id === subject.id);
      if (!r) return null;
      return (
        <>
          <header className="mbm-pane-head">
            <span className="mbm-role-ic" style={{ background: `${r.color}22`, color: r.color }}><span className="roles-dot" style={{ background: r.color }} /></span>
            <div className="mbm-grow">
              {isOwner ? (
                <input key={r.id} className="mbm-name-input" defaultValue={r.name} maxLength={40} aria-label="Role name"
                  onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== r.name) saveCustom(r, { name: v }); }} />
              ) : <h4>{r.name}</h4>}
              <small>{r.member_count} {r.member_count === 1 ? 'person has' : 'people have'} this role</small>
            </div>
            {isOwner && <button className="btn-ghost btn-sm mbm-danger" onClick={() => deleteRole(r)}><Trash2 size={13} /> Delete role</button>}
          </header>
          {isOwner && (
            <div className="roles-colors mbm-colors" role="radiogroup" aria-label="Role colour">
              {ROLE_COLORS.map((c) => <button key={c} role="radio" aria-checked={r.color === c} className={r.color === c ? 'on' : ''} style={{ background: c }} onClick={() => saveCustom(r, { color: c })} aria-label={c} />)}
            </div>
          )}
          <PermRows values={asMap(r)} disabled={!isOwner || busy} onToggle={(k) => saveCustom(r, { [k]: !asMap(r)[k] } as Partial<BoardRole>)} />
        </>
      );
    }
    const m = members.find((x) => x.user.id === subject.id);
    if (!m) return null;
    const base = roleSource(m);
    const ov = m.overrides || {};
    const canEdit = isManager && m.user.id !== ownerId && (isOwner || m.role !== 'admin');
    return (
      <>
        <header className="mbm-pane-head">
          <span className="mbm-av" style={{ background: m.user.avatar_color }}>{initials(m.user)}</span>
          <div><h4>{personName(m)}</h4><small>Follows the <b>{roleLabel(m)}</b> role. Allow or Block makes an exception just for them.</small></div>
        </header>
        <div className="mbm-perms">
          {PERM_LIST.map((p) => {
            const state = ov[p.key] === undefined ? 'role' : ov[p.key] ? 'allow' : 'block';
            const effective = ov[p.key] === undefined ? !!base[p.key] : ov[p.key];
            return (
              <div key={p.key} className="mbm-perm">
                <span className="mbm-perm-label"><b>{p.label}</b><small>{p.desc}</small></span>
                <span className={`mbm-eff ${effective ? 'yes' : 'no'}`}>{effective ? 'Can' : "Can't"}</span>
                <span className="mbm-seg" role="radiogroup" aria-label={p.label}>
                  <button role="radio" aria-checked={state === 'role'} className={state === 'role' ? 'on' : ''} disabled={!canEdit || busy} onClick={() => setOverride(m, p.key, null)}>Role ({base[p.key] ? 'on' : 'off'})</button>
                  <button role="radio" aria-checked={state === 'allow'} className={state === 'allow' ? 'on allow' : ''} disabled={!canEdit || busy} onClick={() => setOverride(m, p.key, true)}>Allow</button>
                  <button role="radio" aria-checked={state === 'block'} className={state === 'block' ? 'on block' : ''} disabled={!canEdit || busy} onClick={() => setOverride(m, p.key, false)}>Block</button>
                </span>
              </div>
            );
          })}
        </div>
      </>
    );
  };

  return createPortal(
    <div className="rev-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="mbm" role="dialog" aria-modal="true" aria-labelledby="mbm-title">
        <header className="mbm-head">
          <h2 id="mbm-title"><Users size={17} /> Members</h2>
          <button className="btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </header>
        <nav className="mbm-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'people'} className={tab === 'people' ? 'on' : ''} onClick={() => setTab('people')}><Users size={14} /> People <em>{members.length}</em></button>
          <button role="tab" aria-selected={tab === 'perms'} className={tab === 'perms' ? 'on' : ''} onClick={() => setTab('perms')}><SlidersHorizontal size={14} /> Roles &amp; permissions</button>
        </nav>
        {error && <p className="mbm-error" role="alert">{error}</p>}

        {tab === 'people' ? (
          <div className="mbm-body">
            <p className="mbm-intro">Pick each person's role here. What a role allows, and exceptions for one person, are in <b>Roles &amp; permissions</b>.</p>
            <ul className="mbm-people">
              {people.map((m) => {
                const isTheOwner = m.user.id === ownerId;
                const isAdmin = m.role === 'admin';
                const custom = roles.find((r) => r.id === m.custom_role_id);
                const exceptions = Object.keys(m.overrides || {}).length;
                const canEditRole = isManager && !isTheOwner && (isOwner || !isAdmin) && m.user.id !== me?.id;
                const canRemoveThis = canRemove && !isTheOwner && (isOwner || !isAdmin) && m.user.id !== me?.id;
                return (
                  <li key={m.user.id}>
                    <div className="mbm-row">
                      <span className="mbm-av" style={{ background: m.user.avatar_color }}>{initials(m.user)}</span>
                      <span className="mbm-who">
                        <b>{personName(m)}{m.user.id === me?.id && <small> (you)</small>}</b>
                        <small>@{m.user.username}{exceptions > 0 && ` · ${exceptions} personal exception${exceptions === 1 ? '' : 's'}`}</small>
                      </span>
                      {isTheOwner ? <span className="mbm-tag mbm-tag--owner"><Crown size={12} /> Owner</span>
                        : canEditRole ? (
                          <select className="mbm-select" value={roleValue(m)} disabled={busy} onChange={(e) => changeRole(m, e.target.value)}
                            aria-label={`Role for ${personName(m)}`} style={custom ? { borderColor: custom.color, color: custom.color } : undefined}>
                            {isOwner && <option value="owner">Owner</option>}
                            <option value="admin">Admin</option>
                            <option value="member">Member</option>
                            {roles.length > 0 && <optgroup label="Custom roles">{roles.map((r) => <option key={r.id} value={`role:${r.id}`}>{r.name}</option>)}</optgroup>}
                          </select>
                        ) : <span className="mbm-tag" style={custom ? { color: custom.color, borderColor: custom.color } : undefined}>{roleLabel(m)}</span>}
                      {!isTheOwner && (
                        <button className="btn-ghost btn-sm mbm-perm-btn" onClick={() => openPerson(m)}>Permissions <ChevronRight size={13} /></button>
                      )}
                      {canRemoveThis && (
                        <button className="btn-ghost btn-icon mbm-remove" onClick={() => remove(m)} disabled={busy} aria-label={`Remove ${personName(m)}`} title="Remove from board"><UserMinus size={15} /></button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            {!isManager && <p className="mbm-note"><Lock size={12} /> Only the board owner and admins can change roles and permissions.</p>}
          </div>
        ) : (
          <div className="mbm-split">
            <aside className="mbm-side" aria-label="Choose a role or a person">
              <h5>Roles</h5>
              <button className={same(subject, { kind: 'owner' }) ? 'on' : ''} onClick={() => setSubject({ kind: 'owner' })}><Crown size={14} /> Owner</button>
              <button className={same(subject, { kind: 'base', role: 'admin' }) ? 'on' : ''} onClick={() => setSubject({ kind: 'base', role: 'admin' })}><ShieldCheck size={14} /> Admin</button>
              <button className={same(subject, { kind: 'base', role: 'member' }) ? 'on' : ''} onClick={() => setSubject({ kind: 'base', role: 'member' })}><UserIcon size={14} /> Member</button>
              {roles.map((r) => (
                <button key={r.id} className={same(subject, { kind: 'custom', id: r.id }) ? 'on' : ''} onClick={() => setSubject({ kind: 'custom', id: r.id })}>
                  <span className="roles-dot" style={{ background: r.color }} /> {r.name}
                </button>
              ))}
              {isOwner && <button className={`mbm-add${subject.kind === 'new' ? ' on' : ''}`} onClick={() => setSubject({ kind: 'new' })}><Plus size={14} /> New role</button>}
              <h5>People</h5>
              {peopleWithPerms.length === 0 && <p className="mbm-side-empty">No one else yet. Invite people to give them permissions.</p>}
              {peopleWithPerms.map((m) => (
                <button key={m.user.id} className={same(subject, { kind: 'person', id: m.user.id }) ? 'on' : ''} onClick={() => setSubject({ kind: 'person', id: m.user.id })}>
                  <span className="mbm-av mbm-av--xs" style={{ background: m.user.avatar_color }}>{initials(m.user)}</span>
                  <span className="mbm-side-name">{personName(m)}</span>
                  {Object.keys(m.overrides || {}).length > 0 && <em title="Has personal exceptions">{Object.keys(m.overrides || {}).length}</em>}
                </button>
              ))}
            </aside>
            <section className="mbm-pane">
              {renderPane()}
              {!isOwner && subject.kind !== 'person' && subject.kind !== 'owner' && <p className="mbm-note"><Lock size={12} /> Only the board owner can change roles.</p>}
            </section>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
