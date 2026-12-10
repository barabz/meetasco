import { useEffect, useMemo, useState } from 'react';
import { File as FileIcon, FileText, Image as ImageIcon, Download } from 'lucide-react';
import { formatDistanceToNow, parseISO } from 'date-fns';
import api from '../api/client';
import Loader from './Loader';

interface MediaFile { id: number; filename: string; size: number; content_type: string; url: string; uploader: string; created_at: string }
interface Group { card_id: number; card_title: string; list_title: string; files: MediaFile[] }
interface Media { total_files: number; total_bytes: number; groups: Group[] }

const isImage = (f: MediaFile) => f.content_type.startsWith('image/');
const fmt = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const src = (f: MediaFile) => `${api.defaults.baseURL}${f.url}`;

export default function MediaPanel({ boardId, onOpenCard }: { boardId: number; onOpenCard: (cardId: number) => void }) {
  const [data, setData] = useState<Media | null>(null);
  const [filter, setFilter] = useState<'all' | 'images' | 'files'>('all');

  useEffect(() => { api.get<Media>(`/api/boards/${boardId}/media`).then((r) => setData(r.data)); }, [boardId]);

  const groups = useMemo(() => (data?.groups ?? [])
    .map((g) => ({ ...g, files: g.files.filter((f) => filter === 'all' || (filter === 'images') === isImage(f)) }))
    .filter((g) => g.files.length), [data, filter]);

  if (!data) return <Loader size="sm" label="Loading files" className="panel-loader" />;
  if (data.total_files === 0) return <p className="panel-empty">No files have been attached to cards on this board yet.</p>;

  return (
    <div className="media-panel">
      <div className="media-top">
        <span>{data.total_files} file{data.total_files === 1 ? '' : 's'} · {fmt(data.total_bytes)}</span>
        <div className="adm-pills">
          {(['all', 'images', 'files'] as const).map((k) => (
            <button key={k} className={`adm-pill${filter === k ? ' is-on' : ''}`} onClick={() => setFilter(k)}>{k[0].toUpperCase() + k.slice(1)}</button>
          ))}
        </div>
      </div>
      {groups.map((g, gi) => (
        <section key={g.card_id} className="media-group" style={{ animationDelay: `${gi * 50}ms` }}>
          <button className="media-card-link" onClick={() => onOpenCard(g.card_id)}>
            <strong>{g.card_title}</strong><small>in {g.list_title}</small>
          </button>
          <div className="media-grid">
            {g.files.map((f) => (
              <a key={f.id} className="media-item" href={src(f)} target="_blank" rel="noreferrer" title={`${f.filename} · ${f.uploader}`}>
                <span className="media-thumb">
                  {isImage(f) ? <img src={src(f)} alt={f.filename} loading="lazy" />
                    : f.content_type.includes('pdf') || f.content_type.startsWith('text') ? <FileText size={26} /> : <FileIcon size={26} />}
                  <i className="media-dl"><Download size={13} /></i>
                </span>
                <span className="media-name">{f.filename}</span>
                <small>{fmt(f.size)} · {formatDistanceToNow(parseISO(f.created_at), { addSuffix: true })}</small>
              </a>
            ))}
          </div>
        </section>
      ))}
      {groups.length === 0 && <p className="panel-empty"><ImageIcon size={14} /> Nothing in this filter.</p>}
    </div>
  );
}
