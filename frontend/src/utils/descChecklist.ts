/**
 * Checklists that live inside a card description (plain text, so nothing new in the DB).
 *
 *   - [ ] Item to check                         ← top-level item ("[] " or "[x] " work too)
 *     > Revision · Jane · Dec 8, 2026           ← a revision header (indented "> ")
 *     **What's wrong:** the hover colour         ← the revision's own description (indented 2 spaces,
 *     - [ ] Fix hover                              any markdown; checkboxes count as revision checks)
 *     > Revision · John · Dec 9, 2026           ← another revision
 *     …
 *
 * Older one-line revisions ("  > Revision · who · when: note") still read fine: the note
 * becomes the first line of that revision's description.
 */
export interface SubItem { line: number; checked: boolean; text: string }
export interface Note { line: number; text: string }
export interface Revision {
  index: number;          // 1-based
  headerLine: number;
  author: string;
  when: string;
  body: string;           // de-indented markdown (legacy inline note included as first line)
  bodyStart: number;      // first body line (headerLine + 1)
  end: number;            // last line belonging to this revision
  legacy: boolean;        // old one-line note stored on the header line
  checks: SubItem[];      // absolute line numbers
}
export interface DescItem {
  line: number; checked: boolean; text: string; end: number;
  revisions: Revision[];
  notes: Note[];          // one per revision header (kept for badges)
  subs: SubItem[];        // every revision check
}
export type Block = { kind: 'md'; text: string; start: number } | { kind: 'check'; item: DescItem };

const TOP = /^ ?(?:[-*]\s+)?\[( |x|X)?\]\s?(.*)$/;
const CHILD = /^ {2}/;
const HEADER = /^ {2}>\s?(.*)$/;
const CHECK = /^\s*(?:[-*]\s+)?\[( |x|X)?\]\s?(.*)$/;
const isOn = (c?: string) => !!c && c !== ' ';

export function splitLines(desc: string) { return desc.replace(/\r/g, '').split('\n'); }

/** Split a stored header into who/when(/legacy note). */
export function parseNote(text: string) {
  const m = text.match(/^Revision · ([^·]+) · ([^:]+?)(?::\s*(.*))?$/);
  return m ? { author: m[1].trim(), when: m[2].trim(), body: (m[3] ?? '').trim() } : { author: '', when: '', body: text };
}

export function parseDescription(desc: string): Block[] {
  const lines = splitLines(desc);
  const blocks: Block[] = [];
  let md: string[] = [];
  let mdStart = 0;   // line where the current text block begins (lets a click open the editor at that spot)
  const flush = () => { if (md.length) { blocks.push({ kind: 'md', text: md.join('\n'), start: mdStart }); md = []; } };

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(TOP);
    if (!m) { if (!md.length) mdStart = i; md.push(lines[i]); continue; }
    flush();
    const item: DescItem = { line: i, checked: isOn(m[1]), text: m[2], end: i, revisions: [], notes: [], subs: [] };
    let cur: Revision | null = null;
    let bodyLines: string[] = [];
    const close = () => {
      if (!cur) return;
      cur.body = bodyLines.join('\n').replace(/\s+$/, '');
      item.revisions.push(cur);
      bodyLines = [];
    };
    while (i + 1 < lines.length && CHILD.test(lines[i + 1])) {
      i++;
      const h = lines[i].match(HEADER);
      if (h) {
        close();
        const p = parseNote(h[1]);
        cur = { index: item.revisions.length + 1, headerLine: i, author: p.author, when: p.when, body: '', bodyStart: i + 1, end: i, checks: [], legacy: !!p.body };
        if (p.body) bodyLines.push(p.body);
        item.notes.push({ line: i, text: h[1] });
      } else {
        if (!cur) {   // checks without a header (very old data) → an implicit revision
          cur = { index: item.revisions.length + 1, headerLine: -1, author: '', when: '', body: '', bodyStart: i, end: i, checks: [], legacy: false };
          item.notes.push({ line: i, text: '' });
        }
        const body = lines[i].slice(2);
        bodyLines.push(body);
        const c = body.match(CHECK);
        if (c) { const s = { line: i, checked: isOn(c[1]), text: c[2] }; cur.checks.push(s); item.subs.push(s); }
      }
      if (cur) cur.end = i;
      item.end = i;
    }
    close();
    blocks.push({ kind: 'check', item });
  }
  flush();
  return blocks;
}

export const items = (desc: string) =>
  parseDescription(desc).flatMap((b) => (b.kind === 'check' ? [b.item] : []));

export type RevisionState = 'none' | 'open' | 'resolved';
export function revisionState(it: DescItem): RevisionState {
  if (!it.revisions.length) return 'none';
  return !it.checked || it.subs.some((s) => !s.checked) ? 'open' : 'resolved';
}

/** done/total across items and their revision checks, plus open revision count. */
export function descProgress(desc: string | null | undefined) {
  if (!desc) return { done: 0, total: 0, openRevisions: 0 };
  let done = 0, total = 0, openRevisions = 0;
  for (const it of items(desc)) {
    total++; if (it.checked) done++;
    for (const s of it.subs) { total++; if (s.checked) done++; }
    if (revisionState(it) === 'open') openRevisions++;
  }
  return { done, total, openRevisions };
}

/** Flip the checkbox on a given line. */
export function toggleLine(desc: string, line: number, value?: boolean): string {
  const lines = splitLines(desc);
  lines[line] = lines[line].replace(/\[( |x|X)?\]/, (m) => {
    const on = value ?? !(m === '[x]' || m === '[X]');
    return on ? '[x]' : '[ ]';
  });
  return lines.join('\n');
}

/** Indent a markdown body so it stays attached to its item (blank lines keep the indent). */
const indentBody = (body: string) => body.replace(/\r/g, '').replace(/\s+$/, '').split('\n').map((l) => `  ${l}`);

/** Append a revision (rich markdown body) under an item and re-open it. */
export function addRevision(desc: string, it: DescItem, body: string, author: string, when: string): string {
  const lines = splitLines(desc);
  const add = [`  > Revision · ${author} · ${when}`, ...(body.trim() ? indentBody(body) : [])];
  lines.splice(it.end + 1, 0, ...add);
  lines[it.line] = lines[it.line].replace(/\[( |x|X)?\]/, '[ ]');
  return lines.join('\n');
}

/** Replace a revision's description (also folds a legacy inline note into the body). */
export function updateRevision(desc: string, rev: Revision, body: string): string {
  const lines = splitLines(desc);
  const header = rev.headerLine >= 0 ? [`  > Revision · ${rev.author || 'Someone'} · ${rev.when || ''}`.replace(/ · $/, '')] : [];
  const start = rev.headerLine >= 0 ? rev.headerLine : rev.bodyStart;
  lines.splice(start, rev.end - start + 1, ...header, ...(body.trim() ? indentBody(body) : []));
  return lines.join('\n');
}

/** Remove a revision entirely. */
export function deleteRevision(desc: string, rev: Revision): string {
  const lines = splitLines(desc);
  const start = rev.headerLine >= 0 ? rev.headerLine : rev.bodyStart;
  lines.splice(start, rev.end - start + 1);
  return lines.join('\n');
}

/** Map a line inside a revision body (0-based, as rendered) back to the description line. */
export function bodyLineToAbsolute(rev: Revision, relLine: number): number {
  return rev.legacy ? rev.bodyStart + relLine - 1 : rev.bodyStart + relLine;
}
