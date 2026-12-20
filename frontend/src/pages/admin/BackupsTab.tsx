import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { DatabaseBackup, Download, Trash2, RotateCcw, Plus, ShieldCheck, X, Loader2 } from 'lucide-react';
import { format, formatDistanceToNow } from 'date-fns';
import api from '../../api/client';
import Loader from '../../components/Loader';
import { type TabProps, errMsg } from './shared';
import { askConfirm } from '../../utils/dialog';

interface Backup { name: string; size: number; created_at: string }
interface Summary { created_at: string; row_count: number; tables: Record<string, number> }

const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function RestoreDialog({ backup, onClose, onDone, notify }: { backup: Backup; onClose: () => void; onDone: () => void; notify: TabProps['notify'] }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get<Summary>(`/api/admin/backups/${backup.name}/summary`).then(({ data }) => setSummary(data)).catch(() => {}); }, [backup.name]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [busy, onClose]);

  const run = async () => {
    if (confirm.trim().toUpperCase() !== 'RESTORE' || busy) return;
    setBusy(true);
    try {
      const { data } = await api.post<{ safety_backup: string }>(`/api/admin/backups/${backup.name}/restore`, { confirm });
      notify(`Restored. Your previous data was saved first as ${data.safety_backup}.`);
      onDone();
      window.setTimeout(() => window.location.reload(), 1200);
    } catch (e) { notify(errMsg(e, 'Restore failed; nothing was changed.'), true); setBusy(false); }
  };

  return createPortal(
    <div className="rev-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="ebm bk-restore" role="alertdialog" aria-modal="true" aria-labelledby="bk-r-title">
        <header className="ebm-head">
          <h2 id="bk-r-title"><RotateCcw size={16} /> Restore this backup?</h2>
          <button className="btn-ghost btn-icon" onClick={onClose} disabled={busy} aria-label="Close"><X size={16} /></button>
        </header>
        <div className="ebm-body">
          <p className="bk-warn"><b>All current data will be replaced</b> with the data from {format(new Date(backup.created_at), 'MMM d, yyyy · h:mm a')}. Boards, cards, accounts and settings created since then will be gone.</p>
          <p className="bk-safe"><ShieldCheck size={15} /> A backup of the current data is made automatically first, so you can undo this.</p>
          {summary && <p className="bk-sum">{summary.row_count.toLocaleString()} rows in {Object.keys(summary.tables).length} tables · {summary.tables.users ?? 0} users · {summary.tables.boards ?? 0} boards · {summary.tables.cards ?? 0} cards</p>}
          <label className="ebm-field">
            <span>Type <b>RESTORE</b> to confirm</span>
            <input className="ls-input" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoFocus disabled={busy}
              onKeyDown={(e) => { if (e.key === 'Enter') run(); }} />
          </label>
        </div>
        <footer className="ebm-foot">
          <button className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn-primary bk-danger-btn" onClick={run} disabled={busy || confirm.trim().toUpperCase() !== 'RESTORE'}>
            {busy ? <><Loader2 size={14} className="spin" /> Restoring…</> : 'Restore backup'}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/** Make, download, delete and restore full database backups. */
export default function BackupsTab({ canEdit, notify }: TabProps) {
  const [list, setList] = useState<Backup[] | null>(null);
  const [making, setMaking] = useState(false);
  const [restoring, setRestoring] = useState<Backup | null>(null);

  const load = useCallback(() => {
    api.get<Backup[]>('/api/admin/backups').then(({ data }) => setList(data)).catch((e) => { setList([]); notify(errMsg(e, 'Could not load backups'), true); });
  }, [notify]);
  useEffect(() => { load(); }, [load]);

  const make = async () => {
    if (making) return;
    setMaking(true);
    try {
      const { data } = await api.post<{ name: string; row_count: number; size: number }>('/api/admin/backups');
      notify(`Backup made: ${data.row_count.toLocaleString()} rows, ${kb(data.size)}`);
      load();
    } catch (e) { notify(errMsg(e, 'Backup failed'), true); }
    finally { setMaking(false); }
  };

  const download = async (b: Backup) => {
    try {
      const res = await api.get(`/api/admin/backups/${b.name}`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = url; a.download = b.name; a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) { notify(errMsg(e, 'Download failed'), true); }
  };

  const remove = async (b: Backup) => {
    if (!(await askConfirm(`Delete the backup from ${format(new Date(b.created_at), 'MMM d, yyyy h:mm a')}? This can't be undone.`))) return;
    try { await api.delete(`/api/admin/backups/${b.name}`); notify('Backup deleted'); load(); }
    catch (e) { notify(errMsg(e, 'Delete failed'), true); }
  };

  const latest = list?.[0];

  return (
    <div className="bk">
      <section className="bk-hero">
        <span className="bk-hero-ic"><DatabaseBackup size={22} /></span>
        <div className="bk-hero-text">
          <h3>Database backups</h3>
          <p>A backup is a full copy of every account, board, card and setting. Make one before big changes. {latest
            ? <>Latest: <b>{formatDistanceToNow(new Date(latest.created_at), { addSuffix: true })}</b>.</>
            : <>There are no backups yet.</>}</p>
        </div>
        {canEdit && (
          <button className="btn-primary" onClick={make} disabled={making}>
            {making ? <><Loader2 size={15} className="spin" /> Backing up…</> : <><Plus size={15} /> Make a backup</>}
          </button>
        )}
      </section>

      <p className="bk-note"><ShieldCheck size={14} /> Backups contain password hashes and personal details. They are stored privately and only system admins can download them. Keep downloaded files somewhere safe.</p>

      {list === null ? <Loader label="Loading backups" /> : list.length === 0 ? (
        <div className="afb-empty"><DatabaseBackup size={24} /><p>No backups yet.</p></div>
      ) : (
        <ul className="bk-list">
          {list.map((b) => (
            <li key={b.name} className="bk-row">
              <span className="bk-ic"><DatabaseBackup size={16} /></span>
              <span className="bk-main">
                <strong>{format(new Date(b.created_at), 'MMM d, yyyy · h:mm a')}{b.name.includes('before-restore') && <em className="adm-tag">safety copy</em>}</strong>
                <small>{formatDistanceToNow(new Date(b.created_at), { addSuffix: true })} · {kb(b.size)} · {b.name}</small>
              </span>
              {canEdit && (
                <span className="bk-actions">
                  <button className="btn-ghost btn-sm" onClick={() => download(b)}><Download size={14} /> Download</button>
                  <button className="btn-ghost btn-sm" onClick={() => setRestoring(b)}><RotateCcw size={14} /> Restore</button>
                  <button className="btn-ghost btn-icon bk-del" onClick={() => remove(b)} aria-label={`Delete backup ${b.name}`} title="Delete"><Trash2 size={14} /></button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {restoring && <RestoreDialog backup={restoring} onClose={() => setRestoring(null)} onDone={() => { setRestoring(null); load(); }} notify={notify} />}
    </div>
  );
}
