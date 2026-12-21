import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Download, Paperclip, ImageOff, Copy, Check, Trash2 } from 'lucide-react';
import { copyImageToClipboard } from '../utils/image';
import api from '../api/client';
import type { Attachment } from '../types';

const IMAGE = /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i;
const isImage = (a: Attachment) => IMAGE.test(a.content_type || '') || /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(a.filename);

// fetched images are kept for the visit, so reopening a card shows them at once
const cache = new Map<number, Promise<string>>();
function imageUrl(id: number): Promise<string> {
  let p = cache.get(id);
  if (!p) {
    // files are private to the board, so they come through the signed-in download link, not a public URL
    p = api.get(`/api/attachments/${id}/download`, { responseType: 'blob' }).then(({ data }) => URL.createObjectURL(data as Blob));
    p.catch(() => cache.delete(id));
    cache.set(id, p);
  }
  return p;
}

/** Thumbnail for an image attachment (click to view it full size); a paperclip for other files. */
export function AttachmentThumb({ a, onOpen }: { a: Attachment; onOpen: (url: string) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const image = isImage(a);
  useEffect(() => {
    if (!image) return;
    let alive = true;
    imageUrl(a.id).then((u) => { if (alive) setUrl(u); }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [a.id, image]);

  if (!image) return <span className="att-thumb att-thumb--file"><Paperclip size={16} /></span>;
  // an image whose file can't be loaded (e.g. uploaded on the live site while this server keeps files elsewhere)
  if (failed) return <span className="att-thumb att-thumb--file" title="Preview unavailable: this server can't find the image file"><ImageOff size={16} /></span>;
  return (
    <button type="button" className="att-thumb" onClick={() => url && onOpen(url)} aria-label={`View ${a.filename}`} title="View image">
      {url ? <img src={url} alt="" /> : <span className="att-thumb-loading" />}
    </button>
  );
}

/** Full-size image viewer, like Trello's: Copy, Download and (when allowed) Delete. Escape or a click outside closes it. */
export function ImageViewer({ url, name, onClose, onDownload, onDelete, deleteLabel = 'Delete' }: {
  url: string; name: string; onClose: () => void; onDownload: () => void; onDelete?: () => void; deleteLabel?: string;
}) {
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle');
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  const copy = async () => {
    try { await copyImageToClipboard(url); setCopied('ok'); } catch { setCopied('fail'); }
    window.setTimeout(() => setCopied('idle'), 1800);
  };
  return createPortal(
    <div className="att-viewer" role="dialog" aria-modal="true" aria-label={name} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <header className="att-viewer-bar">
        <span className="att-viewer-name">{name}</span>
        <button className="att-viewer-btn" onClick={copy}>{copied === 'ok' ? <><Check size={15} /> Copied</> : copied === 'fail' ? 'Copy blocked: right-click the image › Copy image' : <><Copy size={15} /> Copy</>}</button>
        <button className="att-viewer-btn" onClick={onDownload}><Download size={15} /> Download</button>
        {onDelete && <button className="att-viewer-btn att-viewer-btn--danger" onClick={onDelete}><Trash2 size={15} /> {deleteLabel}</button>}
        <button className="att-viewer-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
      </header>
      <img src={url} alt={name} className="att-viewer-img" onMouseDown={(e) => e.stopPropagation()} />
    </div>,
    document.body,
  );
}
