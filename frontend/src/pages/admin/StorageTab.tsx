import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import api from '../../api/client';
import { StorageInsights } from './InsightSections';
import { type TabProps, errMsg, fmtBytes, timeAgo } from './shared';
import Loader from '../../components/Loader';
import { askConfirm } from '../../utils/dialog';

interface Storage {
  total_bytes: number;
  file_count: number;
  max_upload_mb: number;
  by_board: { board_id: number; title: string; bytes: number; files: number }[];
  by_user: { user_id: number; name: string; bytes: number; files: number }[];
  largest: { id: number; filename: string; size: number; board_title: string; card_title: string; uploader: string; created_at: string }[];
}

function Bars({ rows, labelKey }: { rows: { bytes: number; files: number; [k: string]: unknown }[]; labelKey: string }) {
  const max = Math.max(1, ...rows.map((r) => r.bytes));
  return (
    <ul className="adm-bars">
      {rows.map((r, i) => (
        <li key={i}>
          <span className="adm-bars-label">{String(r[labelKey])}</span>
          <span className="adm-bars-track"><i style={{ width: `${(r.bytes / max) * 100}%` }} /></span>
          <span className="adm-bars-val">{fmtBytes(r.bytes)} <small>· {r.files} file{r.files === 1 ? '' : 's'}</small></span>
        </li>
      ))}
    </ul>
  );
}

export default function StorageTab({ canEdit, notify }: TabProps) {
  const [data, setData] = useState<Storage | null>(null);
  const load = useCallback(() => api.get<Storage>('/api/admin/storage').then((r) => setData(r.data)), []);
  useEffect(() => { load(); }, [load]);

  const remove = async (id: number, name: string) => {
    if (!(await askConfirm(`Delete "${name}" for everyone? This cannot be undone.`))) return;
    try { await api.delete(`/api/admin/attachments/${id}`); await load(); notify(`Deleted ${name}`); }
    catch (e) { notify(errMsg(e, 'Delete failed'), true); }
  };

  if (!data) return <Loader label="Loading storage" />;

  return (
    <>
    <StorageInsights />
    <div className="admin-section">

      <div className="adm-two-col">
        <section className="adm-chart"><header><h3>By board</h3></header>{data.by_board.length ? <Bars rows={data.by_board} labelKey="title" /> : <p className="admin-muted">No files yet.</p>}</section>
        <section className="adm-chart"><header><h3>By uploader</h3></header>{data.by_user.length ? <Bars rows={data.by_user} labelKey="name" /> : <p className="admin-muted">No files yet.</p>}</section>
      </div>

      <h2>Largest files</h2>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead><tr><th>File</th><th>Size</th><th>Board / card</th><th>Uploaded by</th><th>When</th>{canEdit && <th aria-label="Actions" />}</tr></thead>
          <tbody>
            {data.largest.map((f) => (
              <tr key={f.id}>
                <td><strong>{f.filename}</strong></td>
                <td className="adm-nowrap">{fmtBytes(f.size)}</td>
                <td className="admin-muted">{f.board_title} › {f.card_title}</td>
                <td>{f.uploader}</td>
                <td className="admin-muted">{timeAgo(f.created_at)}</td>
                {canEdit && <td><button className="btn-ghost btn-sm admin-danger" onClick={() => remove(f.id, f.filename)}><Trash2 size={14} /> Delete</button></td>}
              </tr>
            ))}
          </tbody>
        </table>
        {data.largest.length === 0 && <p className="admin-empty">No attachments have been uploaded.</p>}
      </div>
    </div>
    </>
  );
}
