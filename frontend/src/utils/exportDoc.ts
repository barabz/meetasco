/**
 * Export markdown-ish content to Word (.docx) or PDF without any extra packages.
 *  - .docx: a minimal Office Open XML package zipped in the browser (stored, no compression).
 *  - PDF:   a styled print view in a hidden iframe; the browser's "Save as PDF" makes the file.
 */
import { renderMarkdown, inline } from './markdown';

export interface DocSection { heading?: string; meta?: string; markdown: string }
export interface DocSpec { title: string; subtitle?: string; status?: string; sections: DocSection[] }

// ── markdown → simple blocks ────────────────────────────────────────────────
type Run = { text: string; bold?: boolean; italic?: boolean; code?: boolean };
type Block =
  | { kind: 'h'; level: 1 | 2 | 3; runs: Run[] }
  | { kind: 'p' | 'quote'; runs: Run[] }
  | { kind: 'bullet'; runs: Run[]; depth: number }
  | { kind: 'num'; n: number; runs: Run[]; depth: number }
  | { kind: 'check'; done: boolean; runs: Run[]; depth: number };

function runs(src: string): Run[] {
  const out: Run[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (m.index > last) out.push({ text: src.slice(last, m.index) });
    const t = m[0];
    if (t.startsWith('**')) out.push({ text: t.slice(2, -2), bold: true });
    else if (t.startsWith('`')) out.push({ text: t.slice(1, -1), code: true });
    else out.push({ text: t.slice(1, -1), italic: true });
    last = m.index + t.length;
  }
  if (last < src.length) out.push({ text: src.slice(last) });
  return out.length ? out : [{ text: '' }];
}

export function toBlocks(md: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of md.replace(/\r/g, '').split('\n')) {
    if (!raw.trim()) continue;
    const depth = Math.floor((raw.match(/^\s*/)![0].length) / 2);
    const line = raw.trim();
    let m;
    if ((m = line.match(/^(#{1,3})\s+(.*)$/))) blocks.push({ kind: 'h', level: m[1].length as 1 | 2 | 3, runs: runs(m[2]) });
    else if ((m = line.match(/^(?:[-*]\s+)?\[( |x|X)?\]\s?(.*)$/))) blocks.push({ kind: 'check', done: !!m[1] && m[1] !== ' ', runs: runs(m[2]), depth });
    else if ((m = line.match(/^[-*]\s+(.*)$/))) blocks.push({ kind: 'bullet', runs: runs(m[1]), depth });
    else if ((m = line.match(/^(\d+)\.\s+(.*)$/))) blocks.push({ kind: 'num', n: Number(m[1]), runs: runs(m[2]), depth });
    else if ((m = line.match(/^>\s?(.*)$/))) blocks.push({ kind: 'quote', runs: runs(m[1]) });
    else blocks.push({ kind: 'p', runs: runs(line) });
  }
  return blocks;
}

// ── DOCX ─────────────────────────────────────────────────────────────────────
const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function wRun(r: Run, extra = '') {
  const pr = [
    '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>',
    r.bold ? '<w:b/>' : '', r.italic ? '<w:i/>' : '',
    r.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:shd w:val="clear" w:fill="F2F1ED"/>' : '',
    extra,
  ].join('');
  return `<w:r><w:rPr>${pr}</w:rPr><w:t xml:space="preserve">${x(r.text)}</w:t></w:r>`;
}
function wPara(content: string, { after = 120, before = 0, left = 0, shade = '' } = {}) {
  return `<w:p><w:pPr><w:spacing w:before="${before}" w:after="${after}"/>${left ? `<w:ind w:left="${left}"/>` : ''}${shade}</w:pPr>${content}</w:p>`;
}
function blocksToXml(blocks: Block[]) {
  return blocks.map((b) => {
    const body = (extra = '') => b.runs.map((r) => wRun(r, extra)).join('');
    switch (b.kind) {
      case 'h': {
        const size = b.level === 1 ? 32 : b.level === 2 ? 28 : 24;
        return wPara(b.runs.map((r) => wRun({ ...r, bold: true }, `<w:sz w:val="${size}"/>`)).join(''), { before: 200, after: 80 });
      }
      case 'check': return wPara(wRun({ text: b.done ? '☑  ' : '☐  ' }, '<w:sz w:val="24"/>') + body(b.done ? '<w:color w:val="6F6A62"/>' : ''), { left: 240 + b.depth * 360, after: 60 });
      case 'bullet': return wPara(wRun({ text: '•  ' }) + body(), { left: 240 + b.depth * 360, after: 60 });
      case 'num': return wPara(wRun({ text: `${b.n}.  ` }) + body(), { left: 240 + b.depth * 360, after: 60 });
      case 'quote': return wPara(body('<w:i/><w:color w:val="4F4B45"/>'), { left: 360, shade: '<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="D7D3CB"/></w:pBdr>' });
      default: return wPara(body());
    }
  }).join('');
}

function documentXml(spec: DocSpec) {
  const parts: string[] = [];
  parts.push(wPara(wRun({ text: 'meetasco.' }, '<w:b/><w:color w:val="FF7A1A"/><w:sz w:val="20"/>'), { after: 60 }));
  parts.push(wPara(wRun({ text: spec.title, bold: true }, '<w:sz w:val="40"/>'), { after: 60 }));
  const sub = [spec.subtitle, spec.status].filter(Boolean).join('  ·  ');
  if (sub) parts.push(wPara(wRun({ text: sub }, '<w:color w:val="6F6A62"/><w:sz w:val="20"/>'), { after: 240 }));
  for (const s of spec.sections) {
    if (s.heading) parts.push(wPara(wRun({ text: s.heading, bold: true }, '<w:sz w:val="28"/><w:color w:val="141414"/>'), { before: 280, after: 40 }));
    if (s.meta) parts.push(wPara(wRun({ text: s.meta }, '<w:color w:val="6F6A62"/><w:sz w:val="18"/>'), { after: 120 }));
    parts.push(s.markdown.trim() ? blocksToXml(toBlocks(s.markdown)) : wPara(wRun({ text: 'No details.' }, '<w:i/><w:color w:val="6F6A62"/>')));
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${parts.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;
}

// tiny "stored" zip writer
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (d: Uint8Array) => { let c = 0xffffffff; for (const b of d) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files: { name: string; data: string }[]): Blob {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const name = enc.encode(f.name), data = enc.encode(f.data), crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint16(10, dosTime, true); local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
    cen.setUint16(12, dosTime, true); cen.setUint16(14, dosDate, true);
    cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
    cen.setUint16(28, name.length, true); cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cenSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cenSize, true); end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)] as BlobPart[],
    { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

export function safeFileName(s: string) { return s.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'export'; }

export function exportDocx(spec: DocSpec, fileName = safeFileName(spec.title)) {
  const blob = zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' },
    { name: 'word/document.xml', data: documentXml(spec) },
  ]);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${fileName}.docx`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ── PDF (print view) ─────────────────────────────────────────────────────────
function mdToPrintHtml(md: string) {
  // render checklist lines as boxes, everything else with the app's markdown renderer
  const lines = md.replace(/\r/g, '').split('\n');
  let html = '', buf: string[] = [];
  const flush = () => { if (buf.length) { html += renderMarkdown(buf.join('\n')); buf = []; } };
  for (const l of lines) {
    const m = l.match(/^(\s*)(?:[-*]\s+)?\[( |x|X)?\]\s?(.*)$/);
    if (m) { flush(); const on = !!m[2] && m[2] !== ' '; html += `<div class="chk${on ? ' on' : ''}" style="margin-left:${Math.floor(m[1].length / 2) * 18}px"><span class="box">${on ? '✓' : ''}</span><span>${inline(m[3])}</span></div>`; }
    else buf.push(l);
  }
  flush();
  return html;
}

export function exportPdf(spec: DocSpec) {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const body = spec.sections.map((s) => `
    <section>
      ${s.heading ? `<h2>${esc(s.heading)}</h2>` : ''}
      ${s.meta ? `<p class="meta">${esc(s.meta)}</p>` : ''}
      <div class="md">${s.markdown.trim() ? mdToPrintHtml(s.markdown) : '<p class="meta"><em>No details.</em></p>'}</div>
    </section>`).join('');
  const doc = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(spec.title)}</title><style>
    @page { size: A4; margin: 18mm; }
    * { box-sizing: border-box; }
    body { font: 12pt/1.55 'Segoe UI', Inter, Arial, sans-serif; color: #141414; margin: 0; }
    .brand { color: #ff7a1a; font-weight: 700; letter-spacing: -0.02em; font-size: 11pt; }
    .brand i { display: inline-block; width: 5px; height: 5px; border-radius: 50%; background: #141414; margin-left: 1px; }
    h1 { font-size: 21pt; margin: 4px 0 2px; letter-spacing: -0.02em; }
    .sub { color: #6f6a62; font-size: 10pt; margin-bottom: 14px; }
    .status { display: inline-block; padding: 2px 9px; border-radius: 999px; background: #ffe3ec; color: #b0284f; font-weight: 600; font-size: 9pt; }
    .status.ok { background: #ddf5e6; color: #1d7340; }
    section { border-top: 1px solid #e7e4de; padding-top: 10px; margin-top: 12px; break-inside: avoid-page; }
    h2 { font-size: 13pt; margin: 0 0 2px; }
    .meta { color: #6f6a62; font-size: 9.5pt; margin: 0 0 6px; }
    .md h3, .md h4, .md h5 { margin: 10px 0 4px; }
    .md p { margin: 4px 0; } .md ul, .md ol { margin: 4px 0; padding-left: 20px; }
    .md code { font-family: Consolas, monospace; background: #f2f1ed; padding: 0 4px; border-radius: 3px; }
    .md blockquote { margin: 6px 0; padding-left: 10px; border-left: 3px solid #d7d3cb; color: #4f4b45; }
    .chk { display: flex; gap: 8px; align-items: flex-start; margin: 3px 0; }
    .chk .box { width: 13px; height: 13px; border: 1.5px solid #8a857c; border-radius: 3px; display: inline-grid; place-items: center; font-size: 9px; line-height: 1; flex-shrink: 0; margin-top: 3px; }
    .chk.on .box { background: #15834a; border-color: #15834a; color: #fff; }
    .chk.on > span:last-child { color: #6f6a62; text-decoration: line-through; }
    footer { margin-top: 18px; color: #9a9389; font-size: 8.5pt; }
  </style></head><body>
    <div class="brand">meetasco<i></i></div>
    <h1>${esc(spec.title)}</h1>
    <div class="sub">${spec.subtitle ? esc(spec.subtitle) : ''} ${spec.status ? `<span class="status${/pass|revised/i.test(spec.status) ? ' ok' : ''}">${esc(spec.status)}</span>` : ''}</div>
    ${body}
    <footer>Exported ${new Date().toLocaleString()}</footer>
  </body></html>`;

  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(frame);
  const w = frame.contentWindow!;
  w.document.open(); w.document.write(doc); w.document.close();
  setTimeout(() => {
    w.focus(); w.print();
    setTimeout(() => frame.remove(), 1500);
  }, 250);
}
