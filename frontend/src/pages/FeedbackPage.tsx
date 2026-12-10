import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Bug, Lightbulb, MessageCircle, Send, Loader2, CheckCircle2, ChevronDown, Inbox } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import api from '../api/client';
import Layout from '../components/Layout';
import RichDescEditor, { type RichDescEditorHandle } from '../components/RichDescEditor';
import { renderMarkdown } from '../utils/markdown';
import Loader from '../components/Loader';

type Kind = 'bug' | 'suggestion' | 'other';
interface Feedback {
  id: number; kind: Kind; title: string; description: string;
  status: 'new' | 'reviewing' | 'planned' | 'resolved' | 'closed'; admin_note: string | null; created_at: string;
}

const KINDS: { key: Kind; label: string; icon: typeof Bug; hint: string }[] = [
  { key: 'bug', label: 'Bug', icon: Bug, hint: 'Something is broken or not working as expected' },
  { key: 'suggestion', label: 'Suggestion', icon: Lightbulb, hint: 'An idea to make meetasco better' },
  { key: 'other', label: 'Other', icon: MessageCircle, hint: 'Anything else you want to tell us' },
];
const FEEDBACK_STATUS: Record<Feedback['status'], string> = {
  new: 'Received', reviewing: 'Reviewing', planned: 'Planned', resolved: 'Resolved', closed: 'Closed',
};
const errText = (e: unknown, fb: string) => {
  const d = (e as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  return typeof d === 'string' ? d : fb;
};
const textLength = (md: string) => md.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/[\s*\-#>`_]+/g, ' ').trim().length;

export default function FeedbackPage() {
  const uid = useId();
  const editor = useRef<RichDescEditorHandle>(null);
  const [kind, setKind] = useState<Kind>('bug');
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [touched, setTouched] = useState({ title: false, desc: false });
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [mine, setMine] = useState<Feedback[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  const load = () => api.get<Feedback[]>('/api/feedback/mine').then(({ data }) => setMine(data)).catch(() => setMine([]));
  useEffect(() => { load(); }, []);

  const titleErr = title.trim().length < 4 ? 'Give it a short title (at least 4 characters).' : title.trim().length > 150 ? 'Keep the title under 150 characters.' : '';
  const descErr = textLength(desc) < 10 ? 'Describe it in a few words (at least 10 characters).' : '';
  const examples = kind === 'bug'
    ? 'What did you do, what did you expect, and what happened instead? Paste a screenshot if you can.'
    : kind === 'suggestion' ? 'What would you like, and how would it help you?' : 'Tell us anything…';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched({ title: true, desc: true });
    setError('');
    if (titleErr || descErr) {
      setError('Please fix the highlighted fields.');
      if (titleErr) document.getElementById(`${uid}-title`)?.focus(); else editor.current?.focus();
      return;
    }
    if (editor.current?.isUploading()) { setError('Wait for your images to finish uploading.'); return; }
    setSending(true);
    try {
      await api.post('/api/feedback', { kind, title: title.trim(), description: desc, page_url: document.referrer || null });
      setSent(true);
      setTitle(''); setDesc(''); setTouched({ title: false, desc: false });
      editor.current?.clear();
      load();
      window.setTimeout(() => setSent(false), 5000);
    } catch (err) {
      setError(errText(err, 'Couldn’t send your feedback. Please try again.'));
    } finally { setSending(false); }
  };

  return (
    <Layout>
      <div className="fb-page">
        <header className="fb-head">
          <h1>Feedback</h1>
          <p>Found a bug or have an idea? Tell us here. The meetasco team reads every message.</p>
        </header>

        <div className="fb-grid">
          <form className="fb-card" onSubmit={submit} noValidate>
            <fieldset className="fb-kinds">
              <legend>What is it about?</legend>
              {KINDS.map(({ key, label, icon: Icon, hint }) => (
                <label key={key} className={`fb-kind${kind === key ? ' on' : ''}`}>
                  <input type="radio" name="kind" value={key} checked={kind === key} onChange={() => setKind(key)} />
                  <Icon size={17} />
                  <span><b>{label}</b><small>{hint}</small></span>
                </label>
              ))}
            </fieldset>

            <div className="fb-field">
              <label htmlFor={`${uid}-title`}>Title</label>
              <input id={`${uid}-title`} className="fb-input" value={title} maxLength={150}
                placeholder={kind === 'bug' ? 'e.g. Cards jump back when I drag them' : 'e.g. Let me filter the calendar by label'}
                onChange={(e) => { setTitle(e.target.value); if (error) setError(''); }}
                onBlur={() => setTouched((t) => ({ ...t, title: true }))}
                aria-invalid={touched.title && !!titleErr || undefined}
                aria-describedby={touched.title && titleErr ? `${uid}-title-err` : undefined} />
              <div className="fb-field-foot">
                {touched.title && titleErr ? <span id={`${uid}-title-err`} className="fb-err">{titleErr}</span> : <span />}
                <span className="fb-count">{title.length}/150</span>
              </div>
            </div>

            <div className="fb-field">
              <label htmlFor={`${uid}-desc`}>Description</label>
              <RichDescEditor ref={editor} id={`${uid}-desc`} placeholder={examples}
                onChange={(md) => { setDesc(md); if (error) setError(''); }}
                onError={(m) => setError(m)}
                invalid={touched.desc && !!descErr}
                describedBy={touched.desc && descErr ? `${uid}-desc-err` : undefined} />
              {touched.desc && descErr && <span id={`${uid}-desc-err`} className="fb-err">{descErr}</span>}
            </div>

            {error && <p className="fb-alert" role="alert">{error}</p>}
            {sent && <p className="fb-sent" role="status"><CheckCircle2 size={16} /> Thanks! Your feedback was sent. You can follow it below.</p>}

            <div className="fb-actions">
              <button type="submit" className="btn-primary" disabled={sending}>
                {sending ? <><Loader2 size={15} className="spin" /> Sending…</> : <><Send size={15} /> Send feedback</>}
              </button>
            </div>
          </form>

          <section className="fb-card fb-mine" aria-labelledby={`${uid}-mine`}>
            <h2 id={`${uid}-mine`}>Your feedback</h2>
            {mine === null ? <Loader size="sm" label="Loading your feedback" className="panel-loader" /> : mine.length === 0 ? (
              <div className="fb-empty"><Inbox size={22} /><p>Nothing sent yet. What you send shows up here with its status.</p></div>
            ) : (
              <ul className="fb-list">
                {mine.map((f) => {
                  const isOpen = open === f.id;
                  const K = KINDS.find((k) => k.key === f.kind) ?? KINDS[2];
                  return (
                    <li key={f.id} className="fb-item">
                      <button className="fb-item-row" onClick={() => setOpen(isOpen ? null : f.id)} aria-expanded={isOpen}>
                        <K.icon size={15} className={`fb-kind-ic fb-kind-ic--${f.kind}`} />
                        <span className="fb-item-main">
                          <strong>{f.title}</strong>
                          <small>{K.label} · {formatDistanceToNow(new Date(f.created_at), { addSuffix: true })}</small>
                        </span>
                        <span className={`fb-status fb-status--${f.status}`}>{FEEDBACK_STATUS[f.status]}</span>
                        <ChevronDown size={15} className={`fb-chev${isOpen ? ' up' : ''}`} />
                      </button>
                      {isOpen && (
                        <div className="fb-item-body">
                          <div className="md-view" dangerouslySetInnerHTML={{ __html: renderMarkdown(f.description) }} />
                          {f.admin_note && <div className="fb-reply"><b>Reply from the team</b><p>{f.admin_note}</p></div>}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>
    </Layout>
  );
}
