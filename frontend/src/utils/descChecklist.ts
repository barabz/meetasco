/**
 * Checklists that live inside a card description (plain text, so nothing new in the DB).
 *
 *   - [ ] Item to check           ← top-level item ("[] " or "[x] " work too)
 *     > Revision · Jane · Dec 8, 2026: Fix the hover colour   ← revision note (indented "> ")
 *     - [ ] Sub-check for the revision                        ← revision sub-item (indented)
 */
export interface SubItem { line: number; checked: boolean; text: string }
export interface Note { line: number; text: string }
export interface DescItem { line: number; checked: boolean; text: string; notes: Note[]; subs: SubItem[]; end: number }
export type Block = { kind: 'md'; text: string } | { kind: 'check'; item: DescItem };

const TOP = /^ ?(?:[-*]\s+)?\[( |x|X)?\]\s?(.*)$/;
const SUB = /^\s{2,}(?:[-*]\s+)?\[( |x|X)?\]\s?(.*)$/;
const NOTE = /^\s{2,}>\s?(.*)$/;

export function splitLines(desc: string) { return desc.replace(/\r/g, '').split('\n'); }

export function parseDescription(desc: string): Block[] {
  const lines = splitLines(desc);
  const blocks: Block[] = [];
  let md: string[] = [];
  const flush = () => { if (md.length) { blocks.push({ kind: 'md', text: md.join('\n') }); md = []; } };
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(TOP);
    if (!m) { md.push(lines[i]); continue; }
    flush();
    const item: DescItem = { line: i, checked: !!m[1] && m[1] !== ' ', text: m[2], notes: [], subs: [], end: i };
    while (i + 1 < lines.length) {
      const n = lines[i + 1].match(NOTE);
      const s = lines[i + 1].match(SUB);
      if (n) item.notes.push({ line: i + 1, text: n[1] });
      else if (s) item.subs.push({ line: i + 1, checked: !!s[1] && s[1] !== ' ', text: s[2] });
      else break;
      i++; item.end = i;
    }
    blocks.push({ kind: 'check', item });
  }
  flush();
  return blocks;
}

export const items = (desc: string) =>
  parseDescription(desc).flatMap((b) => (b.kind === 'check' ? [b.item] : []));

export type RevisionState = 'none' | 'open' | 'resolved';
export function revisionState(it: DescItem): RevisionState {
  if (!it.notes.length) return 'none';
  return !it.checked || it.subs.some((s) => !s.checked) ? 'open' : 'resolved';
}

/** done/total across items and their revision sub-items, plus open revision count. */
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

/** Append a revision note (+ optional sub-checks) under an item and re-open it. */
export function addRevision(desc: string, it: DescItem, note: string, subs: string[], author: string, when: string): string {
  const lines = splitLines(desc);
  const add: string[] = [];
  if (note.trim()) add.push(`  > Revision · ${author} · ${when}: ${note.trim().replace(/\n+/g, ' ')}`);
  else add.push(`  > Revision · ${author} · ${when}`);
  for (const s of subs) if (s.trim()) add.push(`  - [ ] ${s.trim()}`);
  lines.splice(it.end + 1, 0, ...add);
  lines[it.line] = lines[it.line].replace(/\[( |x|X)?\]/, '[ ]');
  return lines.join('\n');
}

/** Split a stored note into who/when/text for display. */
export function parseNote(text: string) {
  const m = text.match(/^Revision · ([^·]+) · ([^:]+)(?::\s*(.*))?$/);
  return m ? { author: m[1].trim(), when: m[2].trim(), body: (m[3] ?? '').trim() } : { author: '', when: '', body: text };
}
