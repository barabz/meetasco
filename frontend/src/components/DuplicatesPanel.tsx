import { useState } from 'react';
import { GitMerge, X, ScanSearch, Lock } from 'lucide-react';
import api from '../api/client';
import type { DuplicateFlag } from './duplicates';
import SimilarityCompare from './SimilarityCompare';

const errText = (e: unknown, fb: string) => (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail || fb;

interface Props {
  boardId: number;
  items: DuplicateFlag[];
  canMerge: boolean;
  onReview: (f: DuplicateFlag) => void;
  onChanged: () => void;
}

/** Board tool: possible duplicate cards, with score, why, and what to do about them. */
export default function DuplicatesPanel({ boardId, items, canMerge, onReview, onChanged }: Props) {
  const [busy, setBusy] = useState<number | 'scan' | null>(null);
  const [msg, setMsg] = useState('');

  const dismiss = async (f: DuplicateFlag) => {
    setBusy(f.id); setMsg('');
    try { await api.post(`/api/duplicates/${f.id}/dismiss`); onChanged(); }
    catch (e) { setMsg(errText(e, 'Could not dismiss')); }
    finally { setBusy(null); }
  };
  const scan = async () => {
    setBusy('scan'); setMsg('');
    try {
      const { data } = await api.post<{ new: number }>(`/api/boards/${boardId}/duplicates/scan`);
      setMsg(data.new ? `Found ${data.new} new possible duplicate${data.new === 1 ? '' : 's'}.` : 'No new duplicates found.');
      onChanged();
    } catch (e) { setMsg(errText(e, 'Scan failed')); }
    finally { setBusy(null); }
  };

  return (
    <div className="dup">
      <div className="dup-intro">
        <p>New and edited cards are compared with everything on this board. Close matches show up here, and the owner plus anyone with the <b>Merge duplicates</b> permission is notified.</p>
        {canMerge && <button className="btn-ghost btn-sm" onClick={scan} disabled={busy === 'scan'}><ScanSearch size={13} /> {busy === 'scan' ? 'Scanning…' : 'Scan board'}</button>}
      </div>
      {msg && <p className="dup-msg">{msg}</p>}

      {items.length === 0 ? (
        <div className="dup-empty"><GitMerge size={20} /><p>No possible duplicates right now.</p></div>
      ) : (
        <ul className="dup-list">
          {items.map((f) => (
            <li key={f.id} className="dup-item">
              <div className="dup-item-head">
                <span className={`dup-badge${f.score >= 70 ? ' hi' : f.score >= 55 ? ' mid' : ''}`}>{f.score}% similar</span>
                <small>{f.score >= 70 ? 'Very likely the same task' : f.score >= 55 ? 'Probably the same task' : 'Might be the same task'}</small>
              </div>
              <SimilarityCompare flag={f} compact />
              <div className="dup-meta">
                <small>{f.created_by ? `Created by ${f.created_by}` : 'Found by scan'}</small>
                {canMerge ? (
                  <span className="dup-actions">
                    <button className="btn-ghost btn-xs" onClick={() => dismiss(f)} disabled={busy === f.id}><X size={12} /> Not a duplicate</button>
                    <button className="btn-primary btn-xs" onClick={() => onReview(f)}><GitMerge size={12} /> Review & merge</button>
                  </span>
                ) : <small className="dup-lock"><Lock size={11} /> The owner decides</small>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
