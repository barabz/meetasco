import { useEffect, useState } from 'react';
import { Megaphone, Plus, Save, X } from 'lucide-react';
import api from '../../api/client';
import { SettingsStatus } from './InsightSections';
import { type TabProps, Toggle, errMsg } from './shared';
import Loader from '../../components/Loader';

interface PriorityDef { name: string; color: string }
interface Settings {
  registration_open: boolean;
  default_collaborator_limit: number;
  min_password_length: number;
  max_upload_mb: number;
  pro_price_php: number;
  announcement: string;
  announcement_level: 'info' | 'warning';
  default_priorities: PriorityDef[];
}

export default function SettingsTab({ canEdit, notify }: TabProps) {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [bMsg, setBMsg] = useState('');
  const [bAud, setBAud] = useState('all');

  useEffect(() => {
    api.get<Settings>('/api/admin/settings').then((r) => { setSaved(r.data); setForm(r.data); });
  }, []);

  if (!form || !saved) return <Loader label="Loading settings" />;
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await api.put<Settings>('/api/admin/settings', form);
      setSaved(data); setForm(data);
      notify('Settings saved');
    } catch (e) { notify(errMsg(e, 'Could not save settings'), true); }
    finally { setSaving(false); }
  };

  const broadcast = async () => {
    try {
      const { data } = await api.post<{ sent: number }>('/api/admin/broadcast', { message: bMsg, audience: bAud });
      setBMsg('');
      notify(`Sent to ${data.sent} user${data.sent === 1 ? '' : 's'}`);
    } catch (e) { notify(errMsg(e, 'Broadcast failed'), true); }
  };

  const updPriority = (i: number, patch: Partial<PriorityDef>) =>
    set('default_priorities', form.default_priorities.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  return (
    <>
    <SettingsStatus />
    <div className="adm-settings">
      <section className="adm-card">
        <h3>Access &amp; limits</h3>
        <div className="adm-switch-row">
          <span>Open registration <small>When off, nobody new can create an account</small></span>
          <Toggle label="Open registration" on={form.registration_open} disabled={!canEdit} onChange={() => set('registration_open', !form.registration_open)} />
        </div>
        <label className="adm-field">Default collaborator limit
          <input className="adm-input adm-input--sm" type="number" min={1} value={form.default_collaborator_limit} disabled={!canEdit}
            onChange={(e) => set('default_collaborator_limit', Number(e.target.value))} />
          <small>Maximum collaborators per board on the Free plan. Invite links are always unlimited; Pro owners have no cap.</small>
        </label>
        <label className="adm-field">Minimum password length
          <input className="adm-input adm-input--sm" type="number" min={4} max={64} value={form.min_password_length} disabled={!canEdit}
            onChange={(e) => set('min_password_length', Number(e.target.value))} />
        </label>
        <label className="adm-field">Pro plan price (₱ per 30 days)
          <input className="adm-input adm-input--sm" type="number" min={20} value={form.pro_price_php} disabled={!canEdit}
            onChange={(e) => set('pro_price_php', Number(e.target.value))} />
          <small>What owners pay through PayMongo for unlimited collaborators.</small>
        </label>
        <label className="adm-field">Max upload size (MB)
          <input className="adm-input adm-input--sm" type="number" min={1} max={500} value={form.max_upload_mb} disabled={!canEdit}
            onChange={(e) => set('max_upload_mb', Number(e.target.value))} />
        </label>
      </section>

      <section className="adm-card">
        <h3>Announcement banner</h3>
        <p className="adm-hint">Shown at the top of the app for everyone until you clear it.</p>
        <textarea className="adm-input" rows={2} maxLength={300} placeholder="e.g. Maintenance tonight at 10 PM" value={form.announcement}
          disabled={!canEdit} onChange={(e) => set('announcement', e.target.value)} />
        <div className="adm-inline">
          <select className="adm-input adm-input--sm" value={form.announcement_level} disabled={!canEdit}
            onChange={(e) => set('announcement_level', e.target.value as 'info' | 'warning')} aria-label="Banner style">
            <option value="info">Info</option>
            <option value="warning">Warning</option>
          </select>
          {form.announcement && canEdit && <button className="btn-ghost btn-sm" onClick={() => set('announcement', '')}>Clear</button>}
        </div>
      </section>

      <section className="adm-card">
        <h3>Default priorities</h3>
        <p className="adm-hint">New boards start with these. Existing boards keep their own.</p>
        <div className="adm-prio-list">
          {form.default_priorities.map((p, i) => (
            <div key={i} className="adm-prio-row">
              <input type="color" value={p.color} disabled={!canEdit} onChange={(e) => updPriority(i, { color: e.target.value })} aria-label={`Color for ${p.name}`} />
              <input className="adm-input" value={p.name} maxLength={40} disabled={!canEdit} onChange={(e) => updPriority(i, { name: e.target.value })} aria-label="Priority name" />
              {canEdit && <button className="btn-ghost btn-icon" aria-label={`Remove ${p.name}`} disabled={form.default_priorities.length <= 1}
                onClick={() => set('default_priorities', form.default_priorities.filter((_, j) => j !== i))}><X size={14} /></button>}
            </div>
          ))}
        </div>
        {canEdit && form.default_priorities.length < 12 && (
          <button className="btn-ghost btn-sm" onClick={() => set('default_priorities', [...form.default_priorities, { name: 'New priority', color: '#64748b' }])}>
            <Plus size={13} /> Add priority
          </button>
        )}
      </section>

      {canEdit && (
        <section className="adm-card">
          <h3>Broadcast a notification</h3>
          <p className="adm-hint">Appears in everyone's notification bell.</p>
          <textarea className="adm-input" rows={2} maxLength={300} placeholder="Message" value={bMsg} onChange={(e) => setBMsg(e.target.value)} />
          <div className="adm-inline">
            <select className="adm-input adm-input--sm" value={bAud} onChange={(e) => setBAud(e.target.value)} aria-label="Audience">
              <option value="all">Everyone</option>
              <option value="owners">Board owners</option>
              <option value="admins">Admins only</option>
            </select>
            <button className="btn-primary btn-sm" disabled={!bMsg.trim()} onClick={broadcast}><Megaphone size={13} /> Send</button>
          </div>
        </section>
      )}

      {canEdit && (
        <div className="adm-savebar" data-dirty={dirty}>
          <span>{dirty ? 'You have unsaved changes' : 'All changes saved'}</span>
          <button className="btn-ghost btn-sm" disabled={!dirty} onClick={() => setForm(saved)}>Discard</button>
          <button className="btn-primary btn-sm" disabled={!dirty || saving} onClick={save}><Save size={13} /> {saving ? 'Saving…' : 'Save settings'}</button>
        </div>
      )}
    </div>
    </>
  );
}
