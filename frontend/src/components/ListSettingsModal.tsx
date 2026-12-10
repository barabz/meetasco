import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, SlidersHorizontal, CircleCheck, Lock, Gauge, UserPlus, Bell, Check } from 'lucide-react';
import api from '../api/client';
import type { List, User } from '../types';
import type { BoardRole } from './RolesPanel';

interface Member { user: User; role: string; custom_role_id?: number | null }

const COLORS = ['#94a3b8', '#3b82f6', '#8b5cf6', '#ec4899', '#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6'];
const errText = (e: unknown, fb: string) => (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail || fb;

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className={`ls-switch${on ? ' on' : ''}`} onClick={() => onChange(!on)}>
      <i />
    </button>
  );
}

function PeoplePicker({ members, value, onChange }: { members: Member[]; value: number[]; onChange: (ids: number[]) => void }) {
  const toggle = (id: number) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <div className="ls-people">
      {members.map((m) => {
        const on = value.includes(m.user.id);
        return (
          <button key={m.user.id} type="button" className={`ls-person${on ? ' on' : ''}`} onClick={() => toggle(m.user.id)} aria-pressed={on}>
            <b style={{ background: m.user.avatar_color }}>{m.user.full_name[0]?.toUpperCase()}</b>
            {m.user.full_name.split(' ')[0]}
            {on && <Check size={12} />}
          </button>
        );
      })}
    </div>
  );
}

/** "Manage list": name, colour, and the rules that run when cards enter or leave the list. */
export default function ListSettingsModal({ list, members, roles, onClose, onSaved }: {
  list: List; members: Member[]; roles: BoardRole[]; onClose: () => void; onSaved: (l: List) => void;
}) {
  const [title, setTitle] = useState(list.title);
  const [color, setColor] = useState<string | null>(list.color ?? null);
  const [description, setDescription] = useState(list.description ?? '');
  const [autoComplete, setAutoComplete] = useState(!!list.auto_complete);
  const [reopen, setReopen] = useState(!!list.reopen_on_leave);
  const [limitOn, setLimitOn] = useState(!!list.wip_limit);
  const [limit, setLimit] = useState(String(list.wip_limit ?? 5));
  const [restricted, setRestricted] = useState((list.allowed_roles?.length ?? 0) > 0);
  const [allowed, setAllowed] = useState<string[]>(list.allowed_roles ?? []);
  const [assign, setAssign] = useState<number[]>(list.auto_assign_ids ?? []);
  const [notify, setNotify] = useState<number[]>(list.notify_ids ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const roleOptions = [
    { token: 'admin', name: 'Board admins', color: '#6366f1' },
    { token: 'member', name: 'Members', hint: 'without a custom role', color: '#94a3b8' },
    ...roles.map((r) => ({ token: `role:${r.id}`, name: r.name, color: r.color })),
  ];
  const allOn = roleOptions.every((r) => allowed.includes(r.token));
  const toggleRole = (t: string) => setAllowed((a) => (a.includes(t) ? a.filter((x) => x !== t) : [...a, t]));

  const save = async () => {
    if (!title.trim()) { setError('The list needs a name.'); return; }
    const n = Number(limit);
    if (limitOn && (!Number.isInteger(n) || n < 1 || n > 500)) { setError('The card limit must be a whole number from 1 to 500.'); return; }
    if (restricted && allowed.length === 0) { setError('Pick at least one role, or let everyone add cards.'); return; }
    setBusy(true); setError('');
    try {
      const { data } = await api.put<List>(`/api/lists/${list.id}/settings`, {
        title: title.trim(), color, description,
        auto_complete: autoComplete, reopen_on_leave: reopen,
        wip_limit: limitOn ? n : null,
        allowed_roles: restricted ? allowed : [], restrict_leave: restricted,
        auto_assign_ids: assign, notify_ids: notify,
      });
      onSaved(data);
      onClose();
    } catch (e) { setError(errText(e, 'Could not save the list settings')); setBusy(false); }
  };

  return createPortal(
    <div className="rev-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ls" role="dialog" aria-modal="true" aria-labelledby="ls-title">
        <header className="ls-head">
          <h2 id="ls-title"><SlidersHorizontal size={18} /> Manage list</h2>
          <button className="btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X size={17} /></button>
        </header>

        <div className="ls-body">
          {/* basics */}
          <section className="ls-sec">
            <label className="ls-field">
              <span>Name</span>
              <input className="ls-input" value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <div className="ls-field">
              <span>Colour</span>
              <div className="ls-colors">
                <button type="button" className={`ls-color ls-color--none${!color ? ' on' : ''}`} onClick={() => setColor(null)} aria-label="No colour" />
                {COLORS.map((c) => (
                  <button key={c} type="button" className={`ls-color${color === c ? ' on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={`Colour ${c}`} />
                ))}
              </div>
            </div>
            <label className="ls-field">
              <span>Description <small>shown under the list name</small></span>
              <textarea className="ls-input" rows={2} maxLength={500} value={description} placeholder="e.g. Cards waiting for QA to check"
                onChange={(e) => setDescription(e.target.value)} />
            </label>
          </section>

          {/* done */}
          <section className="ls-sec">
            <div className="ls-rule">
              <span className="ls-ic ls-ic--green"><CircleCheck size={16} /></span>
              <div className="ls-rule-text"><strong>Mark cards as done when they arrive</strong><small>Good for a “Done” or “Released” list.</small></div>
              <Switch on={autoComplete} onChange={setAutoComplete} label="Mark cards as done when they arrive" />
            </div>
            <div className="ls-rule">
              <span className="ls-ic"><CircleCheck size={16} /></span>
              <div className="ls-rule-text"><strong>Mark cards as not done when they leave</strong><small>If a done card is moved back out, it’s reopened.</small></div>
              <Switch on={reopen} onChange={setReopen} label="Mark cards as not done when they leave" />
            </div>
          </section>

          {/* who */}
          <section className="ls-sec">
            <div className="ls-rule">
              <span className="ls-ic ls-ic--violet"><Lock size={15} /></span>
              <div className="ls-rule-text"><strong>Only some roles can move cards in and out</strong><small>Others can still see and open the cards. The board owner can always move them.</small></div>
              <Switch on={restricted} onChange={setRestricted} label="Only some roles can move cards in and out" />
            </div>
            {restricted && (
              <div className="ls-sub">
                <div className="ls-roles">
                  <button type="button" className={`ls-role ls-role--all${allOn ? ' on' : ''}`} aria-pressed={allOn}
                    onClick={() => setAllowed(allOn ? [] : roleOptions.map((r) => r.token))}>
                    All roles {allOn && <Check size={12} />}
                  </button>
                  {roleOptions.map((r) => {
                    const on = allowed.includes(r.token);
                    return (
                      <button key={r.token} type="button" className={`ls-role${on ? ' on' : ''}`} onClick={() => toggleRole(r.token)} aria-pressed={on}>
                        <i style={{ background: r.color }} /> {r.name}{r.hint && <small>{r.hint}</small>}
                        {on && <Check size={12} />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* limit */}
          <section className="ls-sec">
            <div className="ls-rule">
              <span className="ls-ic ls-ic--amber"><Gauge size={16} /></span>
              <div className="ls-rule-text"><strong>Card limit</strong><small>Stops new cards coming in once the list is full, so work doesn’t pile up.</small></div>
              <Switch on={limitOn} onChange={setLimitOn} label="Card limit" />
            </div>
            {limitOn && (
              <div className="ls-sub ls-inline">
                At most <input className="ls-input ls-input--num" type="number" min={1} max={500} value={limit} onChange={(e) => setLimit(e.target.value)} aria-label="Maximum cards" /> cards
                <small>({list.cards.length} in the list now)</small>
              </div>
            )}
          </section>

          {/* people */}
          <section className="ls-sec">
            <div className="ls-rule">
              <span className="ls-ic ls-ic--blue"><UserPlus size={16} /></span>
              <div className="ls-rule-text"><strong>Add people to arriving cards</strong><small>e.g. a QA tester is added to every card that reaches “For QA”.</small></div>
            </div>
            <PeoplePicker members={members} value={assign} onChange={setAssign} />
            <div className="ls-rule">
              <span className="ls-ic ls-ic--brand"><Bell size={15} /></span>
              <div className="ls-rule-text"><strong>Notify when a card arrives</strong><small>They get a notification each time a card is added or moved here.</small></div>
            </div>
            <PeoplePicker members={members} value={notify} onChange={setNotify} />
          </section>

          {error && <p className="dup-msg dup-msg--bad">{error}</p>}
        </div>

        <footer className="ls-foot">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
