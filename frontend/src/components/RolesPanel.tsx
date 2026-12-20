import { useState } from 'react';
import { Plus, Pencil, Trash2, Check, X, Crown, ShieldCheck, User as UserIcon, Lock } from 'lucide-react';
import api from '../api/client';
import type { User } from '../types';
import { askConfirm } from '../utils/dialog';

export interface BoardRole {
  id: number;
  board_id: number;
  name: string;
  color: string;
  description: string;
  position: number;
  member_count: number;
  can_add_list: boolean;
  can_delete_list: boolean;
  can_add_card: boolean;
  can_delete_card: boolean;
  can_edit_card: boolean;
  can_assign_members: boolean;
  can_manage_labels: boolean;
  can_manage_members: boolean;
  can_invite: boolean;
  can_merge_cards: boolean;
  can_edit_board?: boolean;
}
export interface RoleMember { user: User; role: string; custom_role_id?: number | null }

type PermKey = 'can_add_list' | 'can_delete_list' | 'can_add_card' | 'can_delete_card' | 'can_edit_card' | 'can_assign_members' | 'can_manage_labels' | 'can_manage_members' | 'can_invite' | 'can_merge_cards' | 'can_edit_board';
const PERMS: { key: PermKey; label: string; group: string }[] = [
  { key: 'can_add_card', label: 'Add cards', group: 'Cards' },
  { key: 'can_edit_card', label: 'Edit & move cards', group: 'Cards' },
  { key: 'can_delete_card', label: 'Delete cards', group: 'Cards' },
  { key: 'can_assign_members', label: 'Assign people to cards', group: 'Cards' },
  { key: 'can_add_list', label: 'Add lists', group: 'Lists' },
  { key: 'can_delete_list', label: 'Delete lists', group: 'Lists' },
  { key: 'can_manage_labels', label: 'Manage labels', group: 'Board' },
  { key: 'can_edit_board', label: 'Edit the board', group: 'Board' },
  { key: 'can_invite', label: 'Create invite links', group: 'Board' },
  { key: 'can_manage_members', label: 'Remove members', group: 'Board' },
  { key: 'can_merge_cards', label: 'Review & merge duplicates', group: 'Board' },
];
const COLORS = ['#0F6E61', '#2F6FE4', '#8B5CF6', '#CF2F68', '#E2A30B', '#FF7A1A', '#15834A', '#64748B'];

const blank = (): Omit<BoardRole, 'id' | 'board_id' | 'position' | 'member_count'> => ({
  name: '', color: COLORS[0], description: '',
  can_add_list: false, can_delete_list: false, can_add_card: true, can_delete_card: false, can_edit_card: true,
  can_assign_members: false, can_manage_labels: false, can_manage_members: false, can_invite: true, can_merge_cards: false, can_edit_board: false,
});

const errText = (e: unknown, fb: string) => (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail || fb;

interface Props {
  boardId: number;
  canManage: boolean;            // board owner (or system admin)
  roles: BoardRole[];
  members: RoleMember[];
  onChanged: () => void;         // reload roles + members
  hidePeople?: boolean;          // the Members window lists people itself
}

/** Owner-defined roles: create roles with their own permissions, then put people in them. */
export default function RolesPanel({ boardId, canManage, roles, members, onChanged, hidePeople }: Props) {
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [draft, setDraft] = useState(blank());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const startNew = () => { setDraft(blank()); setEditing('new'); setError(''); };
  const startEdit = (r: BoardRole) => { const { id: _i, board_id: _b, position: _p, member_count: _m, ...rest } = r; void _i; void _b; void _p; void _m; setDraft(rest); setEditing(r.id); setError(''); };

  const save = async () => {
    setBusy(true); setError('');
    try {
      if (editing === 'new') await api.post(`/api/boards/${boardId}/roles`, draft);
      else await api.put(`/api/boards/${boardId}/roles/${editing}`, draft);
      setEditing(null);
      onChanged();
    } catch (e) { setError(errText(e, 'Could not save the role')); }
    finally { setBusy(false); }
  };
  const remove = async (r: BoardRole) => {
    if (!(await askConfirm(`Delete the "${r.name}" role? ${r.member_count ? `${r.member_count} member${r.member_count === 1 ? '' : 's'} will go back to the default Member permissions.` : ''}`))) return;
    try { await api.delete(`/api/boards/${boardId}/roles/${r.id}`); onChanged(); }
    catch (e) { setError(errText(e, 'Could not delete the role')); }
  };
  const assign = async (m: RoleMember, value: string) => {
    setError('');
    try {
      if (value === 'admin' || value === 'member') {
        if (m.custom_role_id) await api.put(`/api/boards/${boardId}/members/${m.user.id}/custom-role`, { role_id: null });
        if (m.role !== value) await api.put(`/api/boards/${boardId}/members/${m.user.id}`, { role: value });
      } else {
        await api.put(`/api/boards/${boardId}/members/${m.user.id}/custom-role`, { role_id: Number(value.slice(5)) });
      }
      onChanged();
    } catch (e) { setError(errText(e, 'Could not change the role')); }
  };

  const summary = (r: BoardRole) => {
    const on = PERMS.filter((p) => r[p.key]).map((p) => p.label);
    return on.length === PERMS.length ? 'Full access' : on.length === 0 ? 'View only' : on.slice(0, 3).join(' · ') + (on.length > 3 ? ` +${on.length - 3}` : '');
  };
  const valueOf = (m: RoleMember) => (m.custom_role_id ? `role:${m.custom_role_id}` : m.role);
  const sorted = [...members].sort((a, b) => (a.role === 'owner' ? -1 : b.role === 'owner' ? 1 : a.user.full_name.localeCompare(b.user.full_name)));

  return (
    <div className="roles">
      {error && <p className="roles-error" role="alert">{error}</p>}

      <section>
        <header className="roles-head">
          <h4>Roles</h4>
          {canManage && editing === null && <button className="btn-ghost btn-xs" onClick={startNew}><Plus size={12} /> New role</button>}
        </header>

        <ul className="roles-list">
          <li className="roles-item roles-item--fixed"><span className="roles-ic"><Crown size={13} /></span><span><b>Owner</b><small>Everything, always</small></span></li>
          <li className="roles-item roles-item--fixed"><span className="roles-ic"><ShieldCheck size={13} /></span><span><b>Admin</b><small>Full access to the board</small></span></li>
          <li className="roles-item roles-item--fixed"><span className="roles-ic"><UserIcon size={13} /></span><span><b>Member</b><small>Uses the board’s Permissions settings</small></span></li>
          {roles.map((r) => (
            <li key={r.id} className="roles-item">
              <span className="roles-ic" style={{ background: `${r.color}22`, color: r.color }}><span className="roles-dot" style={{ background: r.color }} /></span>
              <span><b>{r.name}</b><small>{r.description || summary(r)}</small></span>
              <em>{r.member_count}</em>
              {canManage && (
                <span className="roles-actions">
                  <button className="btn-ghost btn-icon" onClick={() => startEdit(r)} aria-label={`Edit ${r.name}`}><Pencil size={12} /></button>
                  <button className="btn-ghost btn-icon" onClick={() => remove(r)} aria-label={`Delete ${r.name}`}><Trash2 size={12} /></button>
                </span>
              )}
            </li>
          ))}
          {roles.length === 0 && !canManage && <li className="roles-empty">The owner hasn’t created custom roles yet.</li>}
        </ul>

        {editing !== null && (
          <div className="roles-editor">
            <div className="roles-row">
              <input className="form-input" autoFocus maxLength={40} placeholder="Role name, e.g. QA, Designer, Client" value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
            </div>
            <input className="form-input" maxLength={200} placeholder="What is this role for? (optional)" value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            <div className="roles-colors" role="radiogroup" aria-label="Role colour">
              {COLORS.map((c) => (
                <button key={c} role="radio" aria-checked={draft.color === c} className={draft.color === c ? 'on' : ''} style={{ background: c }} onClick={() => setDraft({ ...draft, color: c })} aria-label={c} />
              ))}
            </div>
            <div className="roles-perms">
              {['Cards', 'Lists', 'Board'].map((g) => (
                <fieldset key={g}>
                  <legend>{g}</legend>
                  {PERMS.filter((p) => p.group === g).map((p) => (
                    <label key={p.key} className="roles-perm">
                      <input type="checkbox" checked={draft[p.key]} onChange={() => setDraft({ ...draft, [p.key]: !draft[p.key] })} />
                      <i className={draft[p.key] ? 'on' : ''}>{draft[p.key] && <Check size={10} strokeWidth={3} />}</i>
                      {p.label}
                    </label>
                  ))}
                </fieldset>
              ))}
            </div>
            <div className="roles-editor-actions">
              <button className="btn-ghost btn-sm" onClick={() => setEditing(null)}><X size={13} /> Cancel</button>
              <button className="btn-primary btn-sm" onClick={save} disabled={busy || !draft.name.trim()}><Check size={13} /> {editing === 'new' ? 'Create role' : 'Save role'}</button>
            </div>
          </div>
        )}
      </section>

      {!hidePeople && <section>
        <header className="roles-head"><h4>People</h4><small>{members.length}</small></header>
        <ul className="roles-people">
          {sorted.map((m) => {
            const custom = roles.find((r) => r.id === m.custom_role_id);
            return (
              <li key={m.user.id}>
                <span className="roles-av" style={{ background: m.user.avatar_color }}>{(m.user.full_name || m.user.username)[0]?.toUpperCase()}</span>
                <span className="roles-person"><b>{m.user.full_name || m.user.username}</b><small>@{m.user.username}</small></span>
                {m.role === 'owner' ? <span className="roles-tag"><Crown size={11} /> Owner</span>
                  : canManage ? (
                    <select className="roles-select" value={valueOf(m)} onChange={(e) => assign(m, e.target.value)} aria-label={`Role for ${m.user.full_name}`}
                      style={custom ? { borderColor: custom.color, color: custom.color } : undefined}>
                      <option value="admin">Admin</option>
                      <option value="member">Member</option>
                      {roles.length > 0 && <optgroup label="Custom roles">{roles.map((r) => <option key={r.id} value={`role:${r.id}`}>{r.name}</option>)}</optgroup>}
                    </select>
                  ) : (
                    <span className="roles-tag" style={custom ? { color: custom.color, borderColor: custom.color } : undefined}>{custom?.name ?? (m.role === 'admin' ? 'Admin' : 'Member')}</span>
                  )}
              </li>
            );
          })}
        </ul>
        {!canManage && <p className="roles-note"><Lock size={11} /> Only the board owner can change roles.</p>}
      </section>}
    </div>
  );
}
