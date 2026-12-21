import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Paperclip, Send, X, Play } from 'lucide-react';
import type { Attachment } from '../types';
import api, { API_URL } from '../api/client';
import { showToast } from '../utils/dialog';
import { useHistory, undoKey } from '../utils/useHistory';
import { ImageViewer } from './AttachmentPreview';
import { downloadImage, fileNameOf } from '../utils/image';

/** A screenshot or video in a comment is stored as its own line: ![name](/uploads/cm_…) */
const MEDIA_LINE = /^\s*!\[([^\]]*)\]\((\/uploads\/[A-Za-z0-9._-]+)\)\s*$/;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v)$/i;
const isVideo = (url: string) => VIDEO_EXT.test(url);

type Media = { key: string; name: string; kind: 'image' | 'video'; url?: string; preview?: string; failed?: boolean };
type Draft = { text: string; media: Media[]; caret?: number };

let seq = 0;
const newKey = () => `m${Date.now().toString(36)}${(seq++).toString(36)}`;

/** "text\n![a](/uploads/x.png)" → text + media list */
export function splitComment(content: string): Draft {
  const text: string[] = [];
  const media: Media[] = [];
  for (const line of (content ?? '').replace(/\r/g, '').split('\n')) {
    const m = line.match(MEDIA_LINE);
    if (m) media.push({ key: newKey(), name: m[1] || fileNameOf(m[2]), kind: isVideo(m[2]) ? 'video' : 'image', url: m[2] });
    else text.push(line);
  }
  return { text: text.join('\n').replace(/\n+$/, ''), media };
}

const joinComment = (d: Draft) =>
  [d.text.trim(), ...d.media.filter((m) => m.url).map((m) => `![${m.name.replace(/[[\]]/g, '')}](${m.url})`)].filter(Boolean).join('\n');

const mediaFiles = (list: FileList | null | undefined) =>
  Array.from(list ?? []).filter((f) => f.type.startsWith('image/') || f.type.startsWith('video/') || /\.(png|jpe?g|gif|webp|mp4|webm|mov|m4v)$/i.test(f.name));

interface Props {
  cardId: number;
  variant: 'compose' | 'edit';
  initial?: string;
  placeholder?: string;
  autoFocus?: boolean;
  /** send / save; resolve when done (the compose box then empties itself) */
  onSubmit: (content: string) => Promise<void> | void;
  onCancel?: () => void;
  onAttachmentAdded?: (a: Attachment) => void;
}

/**
 * The comment box: grows with what you type, takes screenshots and videos (paste with Ctrl+V,
 * drop them in, or pick them with the paperclip), and has its own Ctrl+Z / Ctrl+Y history that
 * covers the media too.
 */
export default function CommentBox({ cardId, variant, initial = '', placeholder, autoFocus, onSubmit, onCancel, onAttachmentAdded }: Props) {
  const h = useHistory<Draft>(() => splitComment(initial));
  const draft = h.value;
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [sending, setSending] = useState(false);
  // uploads finish after the draft has moved on (and may sit in undo history): remember results by key
  const [done, setDone] = useState<Record<string, { url?: string; failed?: boolean }>>({});

  const resolve = (m: Media): Media => ({ ...m, ...(done[m.key] ?? {}) });
  const media = draft.media.map(resolve);
  const uploading = media.some((m) => !m.url && !m.failed);

  // grow with the text (up to a limit, then scroll)
  useLayoutEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const max = variant === 'edit' ? Math.round(window.innerHeight * 0.5) : 260;
    el.style.height = `${Math.min(el.scrollHeight + 2, max)}px`;
    el.style.overflowY = el.scrollHeight + 2 > max ? 'auto' : 'hidden';
  }, [draft.text, variant]);

  // after undo / redo, put the cursor back where it was
  useLayoutEffect(() => {
    const el = taRef.current;
    if (el && draft.caret != null && document.activeElement === el && el.selectionStart !== draft.caret) {
      el.setSelectionRange(draft.caret, draft.caret);
    }
  }, [draft]);

  useEffect(() => {
    if (autoFocus && taRef.current) {
      const el = taRef.current;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [autoFocus]);

  const upload = async (file: File, key: string) => {
    const form = new FormData();
    form.append('file', file);
    try {
      const { data } = await api.post(`/api/cards/${cardId}/comment-media`, form, { headers: { 'Content-Type': 'multipart/form-data' } });
      setDone((d) => ({ ...d, [key]: { url: data.url } }));
      if (data.attachment) onAttachmentAdded?.(data.attachment);
    } catch (e) {
      const d = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      setDone((d) => ({ ...d, [key]: { failed: true } }));
      showToast(typeof d === 'string' ? d : `Couldn't upload ${file.name || 'that file'}.`, 'error');
    }
  };

  const addFiles = (files: File[]) => {
    if (!files.length) return;
    const items: Media[] = files.map((f) => ({
      key: newKey(),
      name: f.name && f.name !== 'image.png' ? f.name : `Pasted ${f.type.startsWith('video/') ? 'video' : 'image'}`,
      kind: f.type.startsWith('video/') || VIDEO_EXT.test(f.name) ? 'video' : 'image',
      preview: URL.createObjectURL(f),
    }));
    h.set((d) => ({ ...d, media: [...d.media, ...items] }), { step: true });
    items.forEach((m, i) => upload(files[i], m.key));
  };

  const removeMedia = (key: string) => h.set((d) => ({ ...d, media: d.media.filter((m) => m.key !== key) }), { step: true });

  const submit = async () => {
    const content = joinComment({ ...draft, media });
    if (!content || uploading || sending) return;
    setSending(true);
    try {
      await onSubmit(content);
      if (variant === 'compose') { h.reset({ text: '', media: [] }); setDone({}); }
    } catch {
      /* not sent: keep the draft (the caller already said why) */
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const u = undoKey(e);
    if (u) {
      e.preventDefault();
      e.stopPropagation();
      if (u === 'undo') h.undo(); else h.redo();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
    if (e.key === 'Escape' && onCancel) { e.stopPropagation(); onCancel(); }
  };

  const canSend = !!joinComment({ ...draft, media }) && !uploading && !sending;

  return (
    <div className={`cbox cbox--${variant}${dragOver ? ' is-drop' : ''}`}
      onDragOver={(e) => { if (Array.from(e.dataTransfer.types).includes('Files')) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
      onDrop={(e) => {
        const files = mediaFiles(e.dataTransfer.files);
        setDragOver(false);
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        if (files.length) addFiles(files);
        else showToast('Only images and videos can go in a comment. Use Attachments for other files.', 'error');
      }}>
      <textarea
        ref={taRef}
        className="cbox-input"
        placeholder={placeholder}
        rows={variant === 'edit' ? 4 : 2}
        value={draft.text}
        onChange={(e) => h.set({ ...draft, text: e.target.value, caret: e.target.selectionStart })}
        onKeyDown={onKeyDown}
        onPaste={(e) => {
          const files = mediaFiles(e.clipboardData.files);
          if (!files.length) return;
          e.preventDefault();
          addFiles(files);
        }}
      />

      {media.length > 0 && (
        <div className="cbox-media">
          {media.map((m) => (
            <div key={m.key} className={`cbox-thumb${!m.url && !m.failed ? ' is-loading' : ''}${m.failed ? ' is-failed' : ''}`} title={m.name}>
              {m.kind === 'video'
                ? <><video src={m.preview ?? `${API_URL}${m.url}`} muted preload="metadata" /><span className="cbox-play"><Play size={12} /></span></>
                : <img src={m.preview ?? `${API_URL}${m.url}`} alt={m.name} />}
              {!m.url && !m.failed && <span className="cbox-spin" aria-label="Uploading" />}
              {m.failed && <span className="cbox-fail">Failed</span>}
              <button type="button" className="cbox-remove" aria-label={`Remove ${m.name}`} onClick={() => removeMedia(m.key)}><X size={11} /></button>
            </div>
          ))}
        </div>
      )}

      <div className="cbox-bar">
        <button type="button" className="cbox-attach" onClick={() => fileRef.current?.click()} title="Add a screenshot or video (or paste / drop it here)">
          <Paperclip size={14} /> <span>Image / video</span>
        </button>
        <input ref={fileRef} type="file" accept="image/*,video/*" multiple hidden
          onChange={(e) => { addFiles(mediaFiles(e.target.files)); e.target.value = ''; }} />
        <span className="cbox-hint">{uploading ? 'Uploading…' : dragOver ? 'Drop to add' : ''}</span>
        {variant === 'compose' ? (
          <button type="button" className="cbox-send" onClick={submit} disabled={!canSend} aria-label="Send comment"><Send size={14} /></button>
        ) : (
          <div className="cbox-edit-actions">
            <button type="button" className="btn-ghost btn-xs" onClick={onCancel}>Cancel</button>
            <button type="button" className="btn-primary btn-xs" onClick={submit} disabled={!canSend}>Save</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** A posted comment: its text, then its screenshots (click to open) and videos (play in place). */
export function CommentContent({ content }: { content: string }) {
  const { text, media } = splitComment(content);
  const [open, setOpen] = useState<Media | null>(null);
  return (
    <>
      {text && <p className="comment-content">{text}</p>}
      {media.length > 0 && (
        <div className="comment-media">
          {media.map((m) => m.kind === 'video' ? (
            <video key={m.key} className="comment-video" src={`${API_URL}${m.url}`} controls preload="metadata" playsInline />
          ) : (
            <button key={m.key} type="button" className="comment-img" onClick={() => setOpen(m)} title="Open full size">
              <img src={`${API_URL}${m.url}`} alt={m.name} loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {open && open.url && (
        <ImageViewer url={`${API_URL}${open.url}`} name={open.name} onClose={() => setOpen(null)}
          onDownload={() => downloadImage(`${API_URL}${open.url}`, fileNameOf(open.url!))} />
      )}
    </>
  );
}
