import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { undoKey } from '../utils/useHistory';
import { Bold, Italic, List, ListOrdered, ListChecks, Link2, ChevronDown, Type, Heading1, Heading2, Heading3, Pilcrow, Code, SquareCode, Loader2, Maximize2, Copy, Download, Trash2 } from 'lucide-react';
import { inline } from '../utils/markdown';
import { copyImageToClipboard, downloadImage, fileNameOf } from '../utils/image';
import { ImageViewer } from './AttachmentPreview';
import type { Attachment } from '../types';
import api, { API_URL } from '../api/client';
import { showAlert, askText, showToast } from '../utils/dialog';

/**
 * What-you-see-is-what-you-get description editor: checkboxes, bullets, numbers, headings, bold
 * and links show as they will look while you type (like Trello). Underneath it still reads and
 * writes the same markdown the rest of the app uses, one block per line, so nothing else changes.
 * Revision notes stored under a checklist item (indented lines) are kept untouched.
 */
interface Props {
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  autoFocus?: boolean;
  /** where to put the text cursor when the editor opens (a character position in `value`) */
  initialCursor?: number | null;
  /** screen position (clientY) the person clicked, so the page doesn't jump when the editor opens */
  anchorY?: number | null;
  /** the card being edited: pasted / dropped images are uploaded for it */
  cardId?: number;
  /** a pasted / dropped file was also added to the card's attachments */
  onAttachmentAdded?: (a: Attachment) => void;
}

type BType = 'p' | 'h1' | 'h2' | 'h3' | 'ul' | 'ol' | 'check' | 'quote' | 'raw' | 'code';
interface Block { t: BType; text: string; checked?: boolean; kids?: string[]; raw?: string; line: number }

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl';
const ALT = isMac ? '⌥' : 'Alt';
const LISTY: BType[] = ['ul', 'ol', 'check'];

/* ── markdown → blocks ── */
const RE = {
  check: /^ ?(?:[-*]\s+)?\[( |x|X)?\]\s?(.*)$/,
  child: /^ {2}/,
  h: /^(#{1,3})\s+(.*)$/,
  ul: /^\s*[-*]\s+(.*)$/,
  ol: /^\s*\d+\.\s+(.*)$/,
  quote: /^>\s?(.*)$/,
  raw: /^\s*(!\[[^\]]*\]\(\/uploads\/[^)]+\)|-{3,}|\*{3,})\s*$/,
};
function parse(src: string): Block[] {
  const lines = src.replace(/\r/g, '').split('\n');
  const out: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m: RegExpMatchArray | null;
    if (/^\s*```/.test(l)) {                       // ``` code block ``` (kept exactly as typed)
      const start = i;
      const body: string[] = [];
      while (i + 1 < lines.length && !/^\s*```\s*$/.test(lines[i + 1])) body.push(lines[++i]);
      if (i + 1 < lines.length) i++;                // the closing fence
      // one row per code line; touching rows show and save as one block
      (body.length ? body : ['']).forEach((t, k) => out.push({ t: 'code', text: t, line: start + 1 + k }));
      continue;
    }
    if ((m = l.match(RE.check))) {
      const b: Block = { t: 'check', text: m[2], checked: !!m[1] && m[1] !== ' ', line: i, kids: [] };
      while (i + 1 < lines.length && RE.child.test(lines[i + 1])) b.kids!.push(lines[++i]);
      out.push(b);
    } else if (RE.raw.test(l)) out.push({ t: 'raw', text: '', raw: l, line: i });
    else if ((m = l.match(RE.h))) out.push({ t: (`h${m[1].length}`) as BType, text: m[2], line: i });
    else if ((m = l.match(RE.ul))) out.push({ t: 'ul', text: m[1], line: i });
    else if ((m = l.match(RE.ol))) out.push({ t: 'ol', text: m[1], line: i });
    else if ((m = l.match(RE.quote))) out.push({ t: 'quote', text: m[1], line: i });
    else out.push({ t: 'p', text: l, line: i });
  }
  return out;
}

/* ── pasted HTML → markdown (keeps lists, checkboxes, headings, bold, italics, links) ── */
function htmlToMarkdown(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out: string[] = [];
  let para = '';
  // a bold/italic span cut by a line break leaves "**" with nothing in it: drop those
  const fixMarks = (t: string) => t.replace(/\*\*\s*\*\*/g, '').replace(/(^|\s)\*\*(\s|$)/g, '$1$2').trim();
  const flush = () => { for (const line of para.split('\uE000')) { const t = fixMarks(line.replace(/\s+/g, ' ').trim()); if (t) out.push(t); } para = ''; };
  const gap = () => { flush(); if (out.length && out[out.length - 1] !== '') out.push(''); };
  const BLOCK = /^(P|DIV|SECTION|ARTICLE|HEADER|FOOTER|MAIN|ASIDE|FIGURE|TABLE|TBODY|THEAD|TR|PRE)$/;

  const inl = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/[\s\u00a0]+/g, ' ');
    if (!(node instanceof HTMLElement)) return '';
    const tag = node.tagName;
    if (tag === 'BR') return '\uE000';   // a line break: split into separate lines later
    if (tag === 'UL' || tag === 'OL' || tag === 'INPUT' || tag === 'STYLE' || tag === 'SCRIPT' || tag === 'IMG') return '';
    const inner = Array.from(node.childNodes).map(inl).join('');
    const core = inner.trim();
    if (!core) return inner;
    const lead = inner.startsWith(' ') ? ' ' : '', trail = inner.endsWith(' ') ? ' ' : '';
    const st = node.getAttribute('style') || '';
    const bold = tag === 'B' || tag === 'STRONG' || /font-weight:\s*(bold|[6-9]00)/i.test(st);
    const ital = tag === 'I' || tag === 'EM' || /font-style:\s*italic/i.test(st);
    if (tag === 'A') { const href = node.getAttribute('href') || ''; return /^https?:\/\//.test(href) ? `${lead}[${core}](${href})${trail}` : inner; }
    if (tag === 'CODE') return `${lead}\`${core}\`${trail}`;
    let t = core;
    if (bold && !/^\*\*.*\*\*$/.test(t)) t = `**${t}**`;
    if (ital) t = `_${t}_`;
    return lead + t + trail;
  };

  const list = (el: HTMLElement, ordered: boolean) => {
    flush();
    let n = 0;
    for (const li of Array.from(el.children) as HTMLElement[]) {
      if (li.tagName !== 'LI') continue;
      n++;
      const box = li.querySelector(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"], :scope > label > input[type="checkbox"]') as HTMLInputElement | null;
      const state = li.getAttribute('data-checked') ?? li.getAttribute('aria-checked') ?? (box ? String(box.checked || box.hasAttribute('checked')) : null);
      const textOnly = Array.from(li.childNodes).filter((c) => !(c instanceof HTMLElement && (c.tagName === 'UL' || c.tagName === 'OL')));
      const txt = fixMarks(textOnly.map(inl).join(' ').replace(/\uE000/g, ' ').replace(/\s+/g, ' ').trim());
      const isTask = state !== null || li.classList.contains('task-list-item') || li.getAttribute('data-type') === 'taskItem';
      if (txt) out.push(isTask ? `- [${state === 'true' ? 'x' : ' '}] ${txt}` : ordered ? `${n}. ${txt}` : `- ${txt}`);
      for (const sub of Array.from(li.children) as HTMLElement[]) if (sub.tagName === 'UL' || sub.tagName === 'OL') list(sub, sub.tagName === 'OL');
    }
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { para += node.textContent ?? ''; return; }
    if (!(node instanceof HTMLElement)) return;
    const tag = node.tagName;
    if (/^(STYLE|SCRIPT|META|TITLE|HEAD)$/.test(tag)) return;
    const h = tag.match(/^H([1-6])$/);
    if (h) { gap(); const t = fixMarks(inl(node).replace(/\uE000/g, ' ').trim()); if (t) out.push(`${'#'.repeat(Math.min(3, Number(h[1])))} ${t}`); return; }
    if (tag === 'UL' || tag === 'OL') { list(node, tag === 'OL'); gap(); return; }
    if (tag === 'BLOCKQUOTE') { gap(); const t = fixMarks(inl(node).replace(/\uE000/g, ' ').trim()); if (t) out.push(`> ${t}`); gap(); return; }
    if (tag === 'HR') { gap(); out.push('---'); return; }
    if (tag === 'IMG') { const src = node.getAttribute('src') || ''; if (src) { flush(); out.push(`![](${src})`); } return; }
    if (tag === 'PRE') { gap(); out.push('```', ...(node.textContent ?? '').replace(/\n$/, '').split('\n'), '```'); gap(); return; }
    if (tag === 'BR') { para += '\uE000'; return; }
    if (tag === 'TD' || tag === 'TH') { para += inl(node).trim() + ' | '; return; }
    if (BLOCK.test(tag)) {
      // a block holding only inline content is one paragraph (keeps its bold / italics / links)
      const hasBlocks = Array.from(node.children).some((c) => /^(P|DIV|UL|OL|H[1-6]|BLOCKQUOTE|TABLE|TR|HR|SECTION|ARTICLE|PRE)$/.test(c.tagName)) || node.querySelector('img') !== null;
      if (!hasBlocks) {
        flush();
        for (const line of inl(node).split('\uE000')) { const t = line.replace(/\s*\|\s*$/, '').trim(); if (t) out.push(fixMarks(t)); }
        if (tag === 'P' || tag === 'TR') gap();
        return;
      }
      flush(); node.childNodes.forEach(walk); flush(); if (tag === 'P') gap(); return;
    }
    para += inl(node);
  };
  doc.body.childNodes.forEach(walk);
  flush();
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* ── DOM ↔ blocks ── */
function blockEl(b: Pick<Block, 't' | 'text' | 'checked' | 'kids' | 'raw'>): HTMLDivElement {
  const el = document.createElement('div');
  el.className = `lde-b lde-${b.t}`;
  el.dataset.t = b.t;
  if (b.t === 'check') el.dataset.c = b.checked ? '1' : '0';
  if (b.kids && b.kids.length) { el.dataset.kids = JSON.stringify(b.kids); el.classList.add('has-notes'); }
  if (b.t === 'raw') {
    el.contentEditable = 'false';
    el.dataset.raw = b.raw ?? '';
    const img = (b.raw ?? '').match(/\((\/uploads\/[^)]+)\)/);
    if (img) { const im = document.createElement('img'); im.src = `${API_URL}${img[1]}`; im.alt = ''; el.appendChild(im); }
    else el.appendChild(document.createElement('hr'));
    return el;
  }
  if (b.t === 'code') { el.textContent = b.text; el.spellcheck = false; if (!b.text) el.appendChild(document.createElement('br')); return el; }
  el.innerHTML = inline(b.text) || '<br>';
  return el;
}

function inlineMd(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
  if (!(node instanceof HTMLElement)) return '';
  if (node.tagName === 'BR') return '';
  const inner = Array.from(node.childNodes).map(inlineMd).join('');
  if (!inner.trim()) return inner;
  const tag = node.tagName;
  const lead = inner.match(/^\s*/)![0], trail = inner.match(/\s*$/)![0], core = inner.trim();
  if (tag === 'B' || tag === 'STRONG') return `${lead}**${core}**${trail}`;
  if (tag === 'I' || tag === 'EM') return `${lead}_${core}_${trail}`;
  if (tag === 'CODE') return `${lead}\`${core}\`${trail}`;
  if (tag === 'A') { const href = node.getAttribute('href') || ''; return /^https?:\/\//.test(href) ? `${lead}[${core}](${href})${trail}` : inner; }
  return inner;
}

function serialize(root: HTMLElement): string {
  const lines: string[] = [];
  let n = 0;
  for (const el of Array.from(root.children) as HTMLElement[]) {
    const t = (el.dataset.t || 'p') as BType;
    if (t !== 'ol') n = 0;
    if (t === 'raw') { lines.push(el.dataset.raw || ''); continue; }
    if (t === 'code') {
      const prevCode = (el.previousElementSibling as HTMLElement | null)?.dataset.t === 'code';
      const nextCode = (el.nextElementSibling as HTMLElement | null)?.dataset.t === 'code';
      if (!prevCode) lines.push('```');
      lines.push(...(el.textContent ?? '').replace(/\u00a0/g, ' ').split('\n'));
      if (!nextCode) lines.push('```');
      continue;
    }
    const text = Array.from(el.childNodes).map(inlineMd).join('').replace(/\s+$/, '');
    switch (t) {
      case 'h1': lines.push(`# ${text}`); break;
      case 'h2': lines.push(`## ${text}`); break;
      case 'h3': lines.push(`### ${text}`); break;
      case 'ul': lines.push(`- ${text}`); break;
      case 'ol': lines.push(`${++n}. ${text}`); break;
      case 'quote': lines.push(`> ${text}`); break;
      case 'check': {
        lines.push(`- [${el.dataset.c === '1' ? 'x' : ' '}] ${text}`);
        if (el.dataset.kids) { try { lines.push(...(JSON.parse(el.dataset.kids) as string[])); } catch { /* ignore */ } }
        break;
      }
      default: lines.push(text);
    }
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  while (lines.length && lines[0] === '') lines.shift();
  return lines.join('\n');
}

/** The editor always keeps a line you can type in before and after every image, and never ends up empty. */
function ensureShape(root: HTMLElement) {
  for (const n of Array.from(root.childNodes)) {
    if (!(n instanceof HTMLElement) || !n.classList.contains('lde-b')) {
      if (n.nodeType === Node.TEXT_NODE && !(n.textContent ?? '').trim()) { n.remove(); continue; }
      if (n instanceof HTMLElement && n.tagName === 'BR') { n.remove(); continue; }
      const wrap = blockEl({ t: 'p', text: '' }); wrap.replaceChildren();
      n.replaceWith(wrap); wrap.appendChild(n);
    }
  }
  const empty = () => blockEl({ t: 'p', text: '' });
  for (const el of Array.from(root.children) as HTMLElement[]) {
    if (el.dataset.t !== 'raw') continue;
    const prev = el.previousElementSibling as HTMLElement | null;
    const next = el.nextElementSibling as HTMLElement | null;
    if (!prev || prev.dataset.t === 'raw') el.before(empty());
    if (!next) el.after(empty());
  }
  if (!root.firstElementChild) root.appendChild(empty());
}

/* ── caret helpers ── */
const currentBlock = (root: HTMLElement): HTMLElement | null => {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  let n: Node | null = sel.getRangeAt(0).startContainer;
  while (n && n.parentNode !== root) n = n.parentNode;
  return n instanceof HTMLElement ? n : null;
};
const selectedBlocks = (root: HTMLElement): HTMLElement[] => {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return [];
  const r = sel.getRangeAt(0);
  return (Array.from(root.children) as HTMLElement[]).filter((el) => r.intersectsNode(el));
};
const offsetInBlock = (el: HTMLElement): number => {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return 0;
  const r = document.createRange();
  r.selectNodeContents(el);
  r.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
  return r.toString().length;
};
function placeCaret(el: HTMLElement, offset: number) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = offset;
  let node = walker.nextNode();
  const r = document.createRange();
  while (node) {
    const len = node.textContent?.length ?? 0;
    if (left <= len) { r.setStart(node, left); r.collapse(true); break; }
    left -= len;
    node = walker.nextNode();
  }
  if (!node) { r.selectNodeContents(el); r.collapse(false); }
  const sel = window.getSelection();
  sel?.removeAllRanges(); sel?.addRange(r);
}
const scrollParent = (el: HTMLElement | null): HTMLElement | null => {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (/(auto|scroll)/.test(s.overflowY) && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
};

function Item({ icon, label, keys, run }: { icon: React.ReactNode; label: string; keys: string; run: () => void }) {
  return <button type="button" role="menuitem" onClick={run}>{icon}<span>{label}</span><kbd>{keys}</kbd></button>;
}

export default function LiveDescEditor({ value, onChange, onBlur, autoFocus, initialCursor, anchorY, cardId, onAttachmentAdded }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<'text' | 'list' | null>(null);
  const [empty, setEmpty] = useState(!value.trim());
  const last = useRef(value);
  // an image picked in the editor: outlined, with View / Copy / Download / Remove
  const [selImg, setSelImg] = useState<HTMLElement | null>(null);
  const [barPos, setBarPos] = useState<{ top: number; right?: number; left?: number } | null>(null);
  const [viewer, setViewer] = useState<{ url: string; name: string; el: HTMLElement } | null>(null);
  const [copyNote, setCopyNote] = useState('');

  // ── Undo / redo: the editor builds its own lines, so the browser's history can't follow it.
  // Every change is recorded here (typing in quick succession is one step; pastes, images and
  // formatting are steps of their own) and Ctrl+Z / Ctrl+Y walk through it.
  type Snap = { html: string; block: number; offset: number };
  const hist = useRef<{ past: Snap[]; future: Snap[]; cur: Snap | null; at: number }>({ past: [], future: [], cur: null, at: 0 });
  const snap = (el: HTMLElement): Snap => {
    const b = currentBlock(el);
    return { html: el.innerHTML, block: b ? Array.prototype.indexOf.call(el.children, b) : -1, offset: b ? offsetInBlock(b) : 0 };
  };
  const record = (el: HTMLElement, typing: boolean) => {
    const h = hist.current, s = snap(el), now = Date.now();
    if (!h.cur) { h.cur = s; return; }
    if (h.cur.html === s.html) { h.cur = s; return; }            // only the cursor moved
    if (!typing || now - h.at > 800) { h.past.push(h.cur); if (h.past.length > 200) h.past.shift(); }
    h.cur = s; h.future = []; h.at = typing ? now : 0;
  };
  const restore = (s: Snap) => {
    const el = root.current; if (!el) return;
    selectImage(null);
    el.innerHTML = s.html;
    el.querySelectorAll('.lde-raw.is-selected').forEach((n) => n.classList.remove('is-selected'));
    const md = serialize(el);
    last.current = md;
    setEmpty(!md.trim());
    onChange(md);
    el.focus({ preventScroll: true });
    const b = (el.children[s.block] ?? el.lastElementChild) as HTMLElement | null;
    if (b && b.dataset.t !== 'raw') placeCaret(b, s.offset);
  };
  const undo = () => {
    const h = hist.current, el = root.current;
    if (!el) return;
    if (h.cur && h.cur.html !== el.innerHTML) record(el, false);   // something not yet recorded
    const p = h.past.pop(); if (!p || !h.cur) return;
    h.future.push(h.cur); h.cur = p; h.at = 0; restore(p);
  };
  const redo = () => {
    const h = hist.current;
    const n = h.future.pop(); if (!n || !h.cur) return;
    h.past.push(h.cur); h.cur = n; h.at = 0; restore(n);
  };

  const emit = (typing = false) => {
    const el = root.current; if (!el) return;
    ensureShape(el);
    const md = serialize(el);
    last.current = md;
    setEmpty(!md.trim());
    onChange(md);
    record(el, typing);
  };

  // build the editor once from the markdown, then put the cursor where the person clicked
  useLayoutEffect(() => {
    const el = root.current; if (!el) return;
    const blocks = parse(value);
    el.replaceChildren(...(blocks.length ? blocks : [{ t: 'p' as BType, text: '', line: 0 }]).map(blockEl));
    ensureShape(el);
    hist.current = { past: [], future: [], cur: { html: el.innerHTML, block: -1, offset: 0 }, at: 0 };
    if (initialCursor == null) { if (autoFocus) { el.focus(); const lastB = el.lastElementChild as HTMLElement; if (lastB) placeCaret(lastB, Infinity); } return; }
    // which line, and how far into its visible text?
    const before = value.replace(/\r/g, '').slice(0, initialCursor);
    const lineNo = before.split('\n').length - 1;
    const lineSrc = value.replace(/\r/g, '').split('\n')[lineNo] ?? '';
    let bi = blocks.findIndex((b, i) => b.line <= lineNo && (i + 1 >= blocks.length || blocks[i + 1].line > lineNo));
    if (bi < 0) bi = blocks.length - 1;
    const target = el.children[bi] as HTMLElement | undefined;
    if (!target) return;
    const inLineSrc = lineSrc.slice(0, before.length - before.lastIndexOf('\n') - 1);
    const plain = target.textContent ?? '';
    let k = 0;                                                     // visible characters before the cursor
    for (const ch of inLineSrc) { if (k < plain.length && ch === plain[k]) k++; }
    el.focus({ preventScroll: true });
    placeCaret(target, k);
    // keep the clicked line at the same spot on screen
    const sel = window.getSelection();
    const rect = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : target.getBoundingClientRect();
    const sp = scrollParent(el);
    const top = rect.top || target.getBoundingClientRect().top;
    if (sp && anchorY != null) sp.scrollTop += top - anchorY;
    else target.scrollIntoView({ block: 'nearest' });
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  // a change from outside (another person, a revision popup) while not typing: rebuild
  useEffect(() => {
    const el = root.current;
    if (!el || value === last.current || document.activeElement === el) return;
    last.current = value;
    el.replaceChildren(...parse(value).map(blockEl));
    setEmpty(!value.trim());
    record(el, false);
  }, [value]);   // eslint-disable-line react-hooks/exhaustive-deps

  // "Undo" / "Redo" from the right-click menu go through the same history
  useEffect(() => {
    const el = root.current; if (!el) return;
    const before = (e: InputEvent) => {
      if (e.inputType === 'historyUndo') { e.preventDefault(); undo(); }
      else if (e.inputType === 'historyRedo') { e.preventDefault(); redo(); }
    };
    el.addEventListener('beforeinput', before);
    return () => el.removeEventListener('beforeinput', before);
  });

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menu]);

  /* ── block operations ── */
  const setType = (el: HTMLElement, t: BType) => {
    el.dataset.t = t;
    el.className = `lde-b lde-${t}${el.dataset.kids ? ' has-notes' : ''}`;
    if (t === 'code') { const plain = el.textContent ?? ''; el.textContent = plain; if (!plain) el.appendChild(document.createElement('br')); }   // code is plain text
    if (t === 'check') el.dataset.c = el.dataset.c || '0'; else delete el.dataset.c;
  };
  const setBlocks = (t: BType) => {
    const el = root.current; if (!el) return;
    const sel = window.getSelection();
    const saved = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    const blocks = selectedBlocks(el).filter((b) => b.dataset.t !== 'raw');
    if (!blocks.length) return;
    const all = blocks.every((b) => b.dataset.t === t);
    blocks.forEach((b) => setType(b, all ? 'p' : t));
    if (saved) { sel!.removeAllRanges(); sel!.addRange(saved); }
    el.focus();
    emit();
  };
  const newBlockAfter = (ref: HTMLElement, t: BType, content?: DocumentFragment) => {
    const nb = blockEl({ t, text: '', checked: false });
    nb.replaceChildren();
    if (content && content.textContent) nb.appendChild(content); else nb.appendChild(document.createElement('br'));
    ref.after(nb);
    return nb;
  };

  const imgOf = (raw: HTMLElement) => raw.querySelector('img');
  const selectImage = (raw: HTMLElement | null) => {
    selImg?.classList.remove('is-selected');
    setSelImg(raw);
    if (!raw) { setBarPos(null); return; }
    raw.classList.add('is-selected');
    window.getSelection()?.removeAllRanges();
    root.current?.focus({ preventScroll: true });
    const wrap = root.current?.parentElement;
    const img = imgOf(raw);
    if (wrap && img) {
      const w = wrap.getBoundingClientRect(), r = img.getBoundingClientRect();
      // line the bar up with the image's right edge; a narrow image gets it from its left edge instead, so it has room
      const BAR = 340;
      if (Math.min(r.right, w.right) - w.left - 8 >= BAR) setBarPos({ top: r.top - w.top + 8, right: Math.max(8, w.right - Math.min(r.right, w.right) + 8) });
      else setBarPos({ top: r.top - w.top + 8, left: Math.max(8, Math.min(r.left - w.left + 8, w.width - BAR - 8)) });
    }
  };
  const caretTo = (blk: Element | null, atEnd: boolean) => {
    if (!(blk instanceof HTMLElement)) return;
    selectImage(null);
    root.current?.focus({ preventScroll: true });
    placeCaret(blk, atEnd ? Infinity : 0);
  };
  const removeImage = (raw: HTMLElement) => {
    const next = raw.nextElementSibling ?? raw.previousElementSibling;
    selectImage(null);
    raw.remove();
    emit();
    caretTo(next && next.parentElement ? next : root.current?.lastElementChild ?? null, false);
  };
  const imageName = (raw: HTMLElement) => fileNameOf(raw.dataset.raw?.match(/\(([^)]+)\)/)?.[1] ?? 'image.png');
  const copySelected = async (raw: HTMLElement) => {
    const img = imgOf(raw); if (!img) return;
    try { await copyImageToClipboard(img.src); setCopyNote('Copied'); } catch { setCopyNote('Blocked: right-click › Copy image'); }
    window.setTimeout(() => setCopyNote(''), 1800);
  };
  const downloadSelected = (raw: HTMLElement) => { const img = imgOf(raw); if (img) void downloadImage(img.src, imageName(raw)); };
  const viewSelected = (raw: HTMLElement) => { const img = imgOf(raw); if (img) setViewer({ url: img.src, name: imageName(raw), el: raw }); };

  /** Is the cursor on the first / last line of its block? (used to hop over images with the arrow keys) */
  const onEdgeLine = (blk: HTMLElement, edge: 'top' | 'bottom') => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return true;
    const r = sel.getRangeAt(0).getBoundingClientRect();
    const b = blk.getBoundingClientRect();
    if (!r.height) return true;                       // empty line
    const lh = parseFloat(getComputedStyle(blk).lineHeight) || 22;
    return edge === 'top' ? r.top - b.top < lh * 0.9 : b.bottom - r.bottom < lh * 0.9;
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = root.current!;
    const u = undoKey(e);
    if (u) { e.preventDefault(); e.stopPropagation(); if (u === 'undo') undo(); else redo(); return; }
    // an image is selected: delete it, step off it, or leave it be
    if (selImg) {
      if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); removeImage(selImg); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); caretTo(selImg.nextElementSibling, false); return; }
      if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); caretTo(selImg.previousElementSibling, true); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); selectImage(null); return; }
      if ((isMac ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === 'c') { e.preventDefault(); void copySelected(selImg); return; }
      if (e.key.length === 1) { e.preventDefault(); return; }   // typing doesn't replace a picked image
    }
    const here = currentBlock(el);
    // the arrow keys hop over images instead of getting stuck at them
    if (here && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.shiftKey) {
      const down = e.key === 'ArrowDown';
      let n = (down ? here.nextElementSibling : here.previousElementSibling) as HTMLElement | null;
      if (n?.dataset.t === 'raw' && onEdgeLine(here, down ? 'bottom' : 'top')) {
        e.preventDefault();
        while (n && n.dataset.t === 'raw') n = (down ? n.nextElementSibling : n.previousElementSibling) as HTMLElement | null;
        caretTo(n, !down);
        return;
      }
    }
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (mod) {
      const k = e.key.toLowerCase();
      if (!e.shiftKey && !e.altKey && k === 'b') { e.preventDefault(); document.execCommand('bold'); emit(); return; }
      if (!e.shiftKey && !e.altKey && k === 'i') { e.preventDefault(); document.execCommand('italic'); emit(); return; }
      if (!e.shiftKey && !e.altKey && k === 'k') { e.preventDefault(); addLink(); return; }
      if (!e.shiftKey && !e.altKey && k === 'e') { e.preventDefault(); toggleInlineCode(); return; }
      if (e.altKey && !e.shiftKey && e.code === 'KeyC') { e.preventDefault(); setBlocks('code'); return; }
      if (e.shiftKey && !e.altKey && e.code === 'Digit8') { e.preventDefault(); setBlocks('ul'); return; }
      if (e.shiftKey && !e.altKey && e.code === 'Digit7') { e.preventDefault(); setBlocks('ol'); return; }
      if (e.shiftKey && !e.altKey && e.code === 'Digit9') { e.preventDefault(); setBlocks('check'); return; }
      if (e.altKey && !e.shiftKey && ['Digit0', 'Digit1', 'Digit2', 'Digit3'].includes(e.code)) {
        e.preventDefault(); setBlocks((['p', 'h1', 'h2', 'h3'] as BType[])[Number(e.code.slice(5))]); return;
      }
    }
    const blk = currentBlock(el);
    if (!blk) return;
    const t = blk.dataset.t as BType;
    if (e.key === 'Enter') {
      e.preventDefault();
      const isEmpty = !(blk.textContent ?? '').trim();
      if ((LISTY.includes(t) || t === 'code') && isEmpty) { setType(blk, 'p'); emit(); return; }   // Enter on an empty item / code line ends it
      const sel = window.getSelection()!;
      const r = sel.getRangeAt(0);
      r.deleteContents();
      const tail = document.createRange();
      tail.setStart(r.startContainer, r.startOffset);
      tail.setEnd(blk, blk.childNodes.length);
      const frag = tail.extractContents();
      if (!blk.textContent) blk.replaceChildren(document.createElement('br'));
      const nt: BType = LISTY.includes(t) || t === 'quote' || t === 'code' ? t : 'p';
      const nb = newBlockAfter(blk, nt, frag);
      placeCaret(nb, 0);
      emit();
      return;
    }
    if (e.key === 'Delete' && window.getSelection()?.isCollapsed && offsetInBlock(blk) >= (blk.textContent ?? '').length) {
      const next = blk.nextElementSibling as HTMLElement | null;
      if (next?.dataset.t === 'raw') { e.preventDefault(); selectImage(next); return; }
    }
    if (e.key === 'Backspace' && offsetInBlock(blk) === 0 && window.getSelection()?.isCollapsed) {
      if (t !== 'p') { e.preventDefault(); setType(blk, 'p'); emit(); return; }        // first remove the list / heading
      const prev = blk.previousElementSibling as HTMLElement | null;
      if (prev?.dataset.t === 'raw') {
        e.preventDefault();
        // an empty line right after an image goes away; the image is picked so a second Backspace removes it
        if (!(blk.textContent ?? '').trim() && blk.nextElementSibling) { blk.remove(); emit(); }
        selectImage(prev);
        return;
      }
      if (prev && prev.dataset.t !== 'raw') {
        e.preventDefault();
        const at = (prev.textContent ?? '').length;
        if (prev.lastChild?.nodeName === 'BR') prev.lastChild.remove();
        while (blk.firstChild) { if (blk.firstChild.nodeName === 'BR') blk.firstChild.remove(); else prev.appendChild(blk.firstChild); }
        blk.remove();
        if (!prev.firstChild) prev.appendChild(document.createElement('br'));
        placeCaret(prev, at);
        emit();
      }
    }
  };

  // typing "[] ", "- ", "1. " or "# " at the start of a plain line turns it into that block
  const onInput = () => {
    const el = root.current!;
    // keep every top-level child a block (the browser sometimes adds bare text or spans)
    for (const n of Array.from(el.childNodes)) {
      if (!(n instanceof HTMLElement) || !n.classList.contains('lde-b')) {
        const wrap = blockEl({ t: 'p', text: '' }); wrap.replaceChildren();
        n.replaceWith(wrap); wrap.appendChild(n);
      }
    }
    const blk = currentBlock(el);
    if (blk && blk.dataset.t === 'p') {
      const text = (blk.textContent ?? '').replace(/\u00a0/g, ' ');
      const rules: [RegExp, BType][] = [[/^```$/, 'code'], [/^\[ ?\] /, 'check'], [/^[-*] /, 'ul'], [/^1\. /, 'ol'], [/^### /, 'h3'], [/^## /, 'h2'], [/^# /, 'h1'], [/^> /, 'quote']];
      for (const [re, t] of rules) {
        const m = text.match(re);
        if (m && offsetInBlock(blk) === m[0].length) {
          const walker = document.createTreeWalker(blk, NodeFilter.SHOW_TEXT);
          let left = m[0].length;
          for (let n = walker.nextNode(); n && left > 0; n = walker.nextNode()) {
            const take = Math.min(left, n.textContent!.length);
            n.textContent = n.textContent!.slice(take); left -= take;
          }
          setType(blk, t);
          if (!blk.textContent) blk.replaceChildren(document.createElement('br'));
          placeCaret(blk, 0);
          break;
        }
      }
    }
    emit(true);
  };

  // clicking a checkbox ticks it; the click never moves the cursor there
  const boxHit = (e: React.MouseEvent) => {
    const blk = (e.target as HTMLElement).closest('.lde-check') as HTMLElement | null;
    if (!blk) return null;
    const r = blk.getBoundingClientRect();
    return e.clientX - r.left < 28 ? blk : null;
  };
  const onMouseDown = (e: React.MouseEvent) => {
    if (boxHit(e)) { e.preventDefault(); return; }
    const raw = (e.target as HTMLElement).closest('.lde-raw') as HTMLElement | null;
    if (raw && imgOf(raw)) {
      e.preventDefault();
      if (e.detail >= 2 || selImg === raw) viewSelected(raw);
      selectImage(raw);
      return;
    }
    if (selImg) selectImage(null);
  };
  const onClick = (e: React.MouseEvent) => {
    const blk = boxHit(e);
    if (!blk) return;
    blk.dataset.c = blk.dataset.c === '1' ? '0' : '1';
    emit();
  };

  const [uploading, setUploading] = useState(0);

  /** Upload an image for this card; returns its /uploads/ path, or null if it couldn't be saved. */
  const uploadImage = async (blob: Blob, name = 'image.png'): Promise<string | null> => {
    if (!cardId) return null;
    const form = new FormData();
    form.append('file', blob, name);
    try {
      const { data } = await api.post<{ url: string; attachment?: Attachment }>(`/api/cards/${cardId}/images`, form, { headers: { 'Content-Type': 'multipart/form-data' } });
      if (data.attachment) onAttachmentAdded?.(data.attachment);   // it's in the attachments too
      return data.url;
    } catch (e) {
      const d = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      showToast(typeof d === 'string' ? d : "Couldn't add the image", 'error');
      return null;
    }
  };

  /** Images that came from elsewhere (Trello, web pages, pasted data) are copied into meetasco's storage. */
  const resolveImages = async (md: string): Promise<string> => {
    const lines = md.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
      if (!m || m[2].startsWith('/uploads/')) continue;
      const src = m[2];
      let saved: string | null = null;
      try {
        const res = await fetch(src);                          // works for data: images and most public images
        if (res.ok) { const blob = await res.blob(); if (blob.type.startsWith('image/')) saved = await uploadImage(blob, niceName(blob, 'pasted-image' + (blob.type.includes('png') ? '.png' : '.jpg'))); }
      } catch { /* the site doesn't allow copying its images (e.g. Trello's private files) */ }
      lines[i] = saved ? `![${m[1]}](${saved})` : /^https?:/.test(src) ? `[Image](${src})` : '';
    }
    return lines.join('\n');
  };

  /** Put markdown at the cursor (or at a saved spot), splitting the current line around it. */
  const insertMarkdown = (md: string, at?: Range | null) => {
    const el = root.current!;
    el.focus({ preventScroll: true });
    const sel = window.getSelection()!;
    if (at) { sel.removeAllRanges(); sel.addRange(at); }
    if (!sel.rangeCount) { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); sel.addRange(r); }
    if (!sel.isCollapsed) sel.deleteFromDocument();
    ensureShape(el);
    let cur = currentBlock(el);
    if (!cur || cur.dataset.t === 'raw') {
      // the cursor wasn't on a line (e.g. right after deleting an image): paste at the end
      cur = el.lastElementChild as HTMLElement;
      if (cur.dataset.t === 'raw') { const nb = blockEl({ t: 'p', text: '' }); cur.after(nb); cur = nb; }
      const r = document.createRange(); r.selectNodeContents(cur); r.collapse(false);
      sel.removeAllRanges(); sel.addRange(r);
    }
    // what follows the cursor goes after the inserted text
    const tail = document.createRange();
    tail.setStart(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
    tail.setEnd(cur, cur.childNodes.length);
    const rest = tail.extractContents();
    const blocks = parse(md);
    const curEmpty = !(cur.textContent ?? '').trim() && cur.dataset.t !== 'raw';
    let first = 0;
    if (blocks.length && blocks[0].t === 'p' && !curEmpty && cur.dataset.t !== 'code' && cur.dataset.t !== 'raw') {
      // a plain first line continues the line being typed
      if (cur.lastChild?.nodeName === 'BR') cur.lastChild.remove();
      const tmp = document.createElement('div'); tmp.innerHTML = inline(blocks[0].text);
      while (tmp.firstChild) cur.appendChild(tmp.firstChild);
      first = 1;
    }
    let last = cur;
    blocks.slice(first).forEach((b, i) => {
      const nb = blockEl(b);
      if (i === 0 && curEmpty && first === 0) { cur.replaceWith(nb); }
      else last.after(nb);
      last = nb;
    });
    if (last.dataset.t === 'raw') {                           // keep typing on a fresh line under an image
      const nb = blockEl({ t: 'p', text: '' }); last.after(nb); last = nb;
    }
    const pos = (last.textContent ?? '').length;
    if (rest.textContent) { if (last.lastChild?.nodeName === 'BR') last.lastChild.remove(); last.appendChild(rest); }
    if (!last.firstChild) last.appendChild(document.createElement('br'));
    placeCaret(last, pos);
    emit();
  };

  /** Screenshots arrive named "image.png": give them a readable name with the local date and time. */
  const niceName = (f: File | Blob, fallback = 'image.png') => {
    const n = (f as File).name || fallback;
    if (!/^(image|blob|pasted-image)\.(png|jpe?g|gif|webp)$/i.test(n)) return n;
    const d = new Date(), p = (x: number) => String(x).padStart(2, '0');
    const ext = n.slice(n.lastIndexOf('.'));
    return `Pasted image ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}${ext}`;
  };

  const addImageFiles = async (files: File[], at: Range | null) => {
    setUploading((n) => n + files.length);
    const lines: string[] = [];
    for (const f of files) {
      const url = await uploadImage(f, niceName(f));
      if (url) lines.push(`![](${url})`);
      setUploading((n) => n - 1);
    }
    if (lines.length) insertMarkdown(lines.join('\n'), at);
  };

  /** Files that can't show inside the description (PDFs, documents…) go to the card's attachments. */
  const attachFiles = async (files: File[]) => {
    if (!cardId || !files.length) return;
    setUploading((n) => n + files.length);
    let added = 0;
    for (const f of files) {
      const form = new FormData();
      form.append('file', f, f.name);
      try {
        const { data } = await api.post<Attachment>(`/api/cards/${cardId}/attachments`, form, { headers: { 'Content-Type': 'multipart/form-data' } });
        onAttachmentAdded?.(data); added++;
      } catch (e) {
        const d = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
        showToast(typeof d === 'string' ? `${f.name}: ${d}` : `Couldn't attach ${f.name}`, 'error');
      } finally { setUploading((n) => n - 1); }
    }
    if (added) showToast(added === 1 ? `Added ${files[0].name} to attachments` : `Added ${added} files to attachments`);
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const others = Array.from(e.clipboardData.files).filter((f) => !f.type.startsWith('image/'));
    if (others.length) { e.preventDefault(); void attachFiles(others); return; }
    const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
    const html = e.clipboardData.getData('text/html');
    const text = e.clipboardData.getData('text/plain');
    const sel = window.getSelection();
    const at = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    // a screenshot or copied image file: upload it (the browser would otherwise insert a copy that's never saved)
    if (files.length && !text.trim()) { e.preventDefault(); void addImageFiles(files, at); return; }
    // formatted copies (Trello, Google Docs, Word, web pages) carry HTML: keep their bullets, checkboxes,
    // headings, bold, italics, links, code and images. Plain text is read as markdown.
    const md = html ? htmlToMarkdown(html) : text.replace(/\r/g, '');
    if (!md && !text) { e.preventDefault(); return; }
    e.preventDefault();
    if (/^!\[[^\]]*\]\((?!\/uploads\/)/m.test(md)) {
      setUploading((n) => n + 1);
      void resolveImages(md).then((done) => { setUploading((n) => n - 1); insertMarkdown(done, at); });
    } else insertMarkdown(md || text, at);
  };

  const onDrop = (e: React.DragEvent) => {
    const all = Array.from(e.dataTransfer.files);
    if (!all.length) return;
    e.preventDefault();
    const others = all.filter((f) => !f.type.startsWith('image/'));
    if (others.length) void attachFiles(others);
    const files = all.filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    const d = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null; caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
    let at: Range | null = null;
    if (d.caretRangeFromPoint) at = d.caretRangeFromPoint(e.clientX, e.clientY);
    else if (d.caretPositionFromPoint) { const p = d.caretPositionFromPoint(e.clientX, e.clientY); if (p) { at = document.createRange(); at.setStart(p.offsetNode, p.offset); } }
    void addImageFiles(files, at && root.current?.contains(at.startContainer) ? at : null);
  };

  /** Inline `code`: wrap the selection, or unwrap it if it's already code. */
  const toggleInlineCode = () => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const r = sel.getRangeAt(0);
    const inCode = (r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer as HTMLElement : r.commonAncestorContainer.parentElement)?.closest('code');
    if (inCode && root.current?.contains(inCode)) {
      inCode.replaceWith(...Array.from(inCode.childNodes));
    } else {
      if (r.collapsed) return;
      const code = document.createElement('code');
      code.appendChild(r.extractContents());
      r.insertNode(code);
      sel.removeAllRanges(); const after = document.createRange(); after.selectNodeContents(code); sel.addRange(after);
    }
    emit();
  };

  const addLink = async () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) { void showAlert('Select the words you want to turn into a link, then click the link button again.', 'Select some text first'); return; }
    const saved = sel.getRangeAt(0).cloneRange();      // the dialog takes focus; put the selection back afterwards
    const url = await askText({ title: 'Add a link', message: 'Paste the web address for the selected words.', initial: 'https://', placeholder: 'https://example.com', confirmLabel: 'Add link' });
    if (!url || !/^https?:\/\/\S+$/.test(url.trim())) return;
    root.current?.focus();
    const s2 = window.getSelection(); s2?.removeAllRanges(); s2?.addRange(saved);
    document.execCommand('createLink', false, url.trim());
    emit();
  };

  return (
    <div className="desc-editor lde-wrap">
      <div className="desc-tools" onMouseDown={(e) => e.preventDefault()}>
        <div className="dt-group">
          <button type="button" className={menu === 'text' ? 'on' : ''} onClick={() => setMenu(menu === 'text' ? null : 'text')} aria-haspopup="menu" aria-expanded={menu === 'text'} title="Text style">
            <Type size={15} /><ChevronDown size={12} />
          </button>
          {menu === 'text' && (
            <div className="dt-menu" role="menu" onMouseDown={(e) => e.stopPropagation()}>
              <Item icon={<Pilcrow size={15} />} label="Normal text" keys={`${MOD}+${ALT}+0`} run={() => { setMenu(null); setBlocks('p'); }} />
              <Item icon={<Heading1 size={15} />} label="Heading 1" keys={`${MOD}+${ALT}+1`} run={() => { setMenu(null); setBlocks('h1'); }} />
              <Item icon={<Heading2 size={15} />} label="Heading 2" keys={`${MOD}+${ALT}+2`} run={() => { setMenu(null); setBlocks('h2'); }} />
              <Item icon={<Heading3 size={15} />} label="Heading 3" keys={`${MOD}+${ALT}+3`} run={() => { setMenu(null); setBlocks('h3'); }} />
              <Item icon={<SquareCode size={15} />} label="Code block" keys={`${MOD}+${ALT}+C`} run={() => { setMenu(null); setBlocks('code'); }} />
            </div>
          )}
        </div>
        <span className="dt-sep" />
        <button type="button" onClick={() => { document.execCommand('bold'); emit(); }} title={`Bold (${MOD}+B)`} aria-label="Bold"><Bold size={15} /></button>
        <button type="button" onClick={() => { document.execCommand('italic'); emit(); }} title={`Italic (${MOD}+I)`} aria-label="Italic"><Italic size={15} /></button>
        <button type="button" onClick={toggleInlineCode} title={`Code (${MOD}+E)`} aria-label="Code"><Code size={15} /></button>
        <span className="dt-sep" />
        <div className="dt-group">
          <button type="button" className={menu === 'list' ? 'on' : ''} onClick={() => setMenu(menu === 'list' ? null : 'list')} aria-haspopup="menu" aria-expanded={menu === 'list'} title="Lists">
            <List size={15} /><ChevronDown size={12} />
          </button>
          {menu === 'list' && (
            <div className="dt-menu" role="menu" onMouseDown={(e) => e.stopPropagation()}>
              <Item icon={<List size={15} />} label="Bulleted list" keys={`${MOD}+Shift+8`} run={() => { setMenu(null); setBlocks('ul'); }} />
              <Item icon={<ListOrdered size={15} />} label="Numbered list" keys={`${MOD}+Shift+7`} run={() => { setMenu(null); setBlocks('ol'); }} />
              <Item icon={<ListChecks size={15} />} label="Checklist" keys={`${MOD}+Shift+9`} run={() => { setMenu(null); setBlocks('check'); }} />
            </div>
          )}
        </div>
        <button type="button" onClick={() => setBlocks('check')} title={`Checklist (${MOD}+Shift+9, or type [] then space)`} aria-label="Checklist"><ListChecks size={15} /></button>
        <button type="button" onClick={addLink} title={`Link (${MOD}+K)`} aria-label="Link"><Link2 size={15} /></button>
        {uploading > 0 && <span className="lde-uploading" role="status"><Loader2 size={13} className="spin" /> Uploading…</span>}
        <span className="desc-tools-hint"><kbd>[]</kbd> + space = checklist · <kbd>-</kbd> + space = bullet</span>
      </div>
      <div
        ref={root}
        className={`lde${empty ? ' is-empty' : ''}`}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="Description"
        data-placeholder="Add a description… Type [] and a space for a checklist item, - and a space for a bullet."
        spellCheck
        onKeyDown={onKeyDown}
        onInput={onInput}
        onPaste={onPaste}
        onDrop={onDrop}
        onMouseDown={onMouseDown}
        onClick={onClick}
        onBlur={(e) => {
          if (e.relatedTarget && e.currentTarget.parentElement?.contains(e.relatedTarget as Node)) return;
          if (viewer) return;                       // the image viewer took focus
          selectImage(null);
          onBlur?.();
        }}
      />
      {selImg && barPos && (
        <div className="lde-imgbar" style={{ top: barPos.top, right: barPos.right ?? 'auto', left: barPos.left ?? 'auto' }} onMouseDown={(e) => e.preventDefault()} role="toolbar" aria-label="Image">
          <button type="button" onClick={() => viewSelected(selImg)} title="View larger (double-click the image)"><Maximize2 size={14} /> View</button>
          <button type="button" onClick={() => copySelected(selImg)} title={`Copy (${MOD}+C)`}><Copy size={14} /> {copyNote || 'Copy'}</button>
          <button type="button" onClick={() => downloadSelected(selImg)} title="Download"><Download size={14} /> Download</button>
          <button type="button" className="danger" onClick={() => removeImage(selImg)} title="Remove from description (Backspace)"><Trash2 size={14} /> Remove</button>
        </div>
      )}
      {viewer && (
        <ImageViewer url={viewer.url} name="Image in description" onClose={() => setViewer(null)}
          onDownload={() => void downloadImage(viewer.url, viewer.name)}
          deleteLabel="Remove from description"
          onDelete={() => { const raw = viewer.el; setViewer(null); removeImage(raw); }} />
      )}
    </div>
  );
}
