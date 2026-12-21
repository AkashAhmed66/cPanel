/**
 * A small Markdown reader for the built-in documentation. It supports what the guides need and nothing else, and it never produces HTML:
 * it returns a tree that the renderer turns into React elements, so nothing in a document can inject markup or script.
 *
 * Supported: ## to #### headings, paragraphs, bold, italic, `code`, [links](/docs/page#section), [[UI element names]], bullet and numbered
 * lists (nested, with paragraphs and code blocks inside items), fenced code, tables, > quotes (callouts when they start with **Note**,
 * **Tip**, **Warning** or **Important**), and horizontal rules.
 */
export type Inline =
  | { t: 'text'; v: string } | { t: 'code'; v: string } | { t: 'ui'; v: string }
  | { t: 'strong'; c: Inline[] } | { t: 'em'; c: Inline[] } | { t: 'link'; href: string; c: Inline[] };
export type Callout = 'note' | 'tip' | 'warning' | 'important' | 'plain';
export type Block =
  | { t: 'heading'; level: 2 | 3 | 4; id: string; c: Inline[] }
  | { t: 'p'; c: Inline[] }
  | { t: 'list'; ordered: boolean; start: number; items: Block[][] }
  | { t: 'code'; lang: string; v: string }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] }
  | { t: 'quote'; kind: Callout; c: Block[] }
  | { t: 'hr' };

export const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'section';

/** Only addresses that stay inside the panel, or are plain web or mail links. Anything else (javascript:, data:, //host) is dropped and the text is shown without a link. */
export function safeHref(h: string): string | null {
  const s = h.trim();
  if (/^\/(?!\/)/.test(s) || s.startsWith('#')) return s;
  return /^(https?:\/\/|mailto:)[^\s]+$/i.test(s) ? s : null;
}

export function inlineText(c: Inline[]): string {
  return c.map((i) => (i.t === 'text' || i.t === 'code' || i.t === 'ui' ? i.v : inlineText(i.c))).join('');
}

const SPECIAL = /[`[*\\]/;
export function parseInline(src: string): Inline[] {
  const out: Inline[] = []; let buf = ''; let i = 0;
  const flush = () => { if (buf) { out.push({ t: 'text', v: buf }); buf = ''; } };
  while (i < src.length) {
    const ch = src[i];
    if (!SPECIAL.test(ch)) { buf += ch; i++; continue; }
    if (ch === '\\' && i + 1 < src.length && /[\\`*[\]()#|_>-]/.test(src[i + 1])) { buf += src[i + 1]; i += 2; continue; }
    if (ch === '`') { const e = src.indexOf('`', i + 1); if (e > i) { flush(); out.push({ t: 'code', v: src.slice(i + 1, e) }); i = e + 1; continue; } }
    if (ch === '[' && src[i + 1] === '[') { const e = src.indexOf(']]', i + 2); if (e > i + 2) { flush(); out.push({ t: 'ui', v: src.slice(i + 2, e) }); i = e + 2; continue; } }
    if (ch === '*' && src[i + 1] === '*') { const e = src.indexOf('**', i + 2); if (e > i + 2) { flush(); out.push({ t: 'strong', c: parseInline(src.slice(i + 2, e)) }); i = e + 2; continue; } }
    if (ch === '*' && src[i + 1] !== ' ' && src[i + 1] !== '*') { const e = src.indexOf('*', i + 1); if (e > i + 1 && src[e - 1] !== ' ') { flush(); out.push({ t: 'em', c: parseInline(src.slice(i + 1, e)) }); i = e + 1; continue; } }
    if (ch === '[') {
      const close = src.indexOf('](', i + 1);
      if (close > i) { let end = -1; for (let d = 0, k = close + 2; k < src.length; k++) { if (src[k] === '(') d++; else if (src[k] === ')') { if (d === 0) { end = k; break; } d--; } } if (end > close) { const href = safeHref(src.slice(close + 2, end)); const c = parseInline(src.slice(i + 1, close)); flush(); if (href) out.push({ t: 'link', href, c }); else out.push(...c); i = end + 1; continue; } }
    }
    buf += ch; i++;
  }
  flush(); return out;
}

const FENCE = /^\s{0,3}(```|~~~)\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,4})\s+(.+?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const LIST = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const isBlank = (l: string) => l.trim() === '';

function splitRow(l: string): string[] {
  const s = l.trim().replace(/^\|/, '').replace(/\|$/, ''); const cells: string[] = []; let cur = '';
  for (let i = 0; i < s.length; i++) { if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; } else if (s[i] === '|') { cells.push(cur.trim()); cur = ''; } else cur += s[i]; }
  cells.push(cur.trim()); return cells;
}
const startsBlock = (l: string, next: string | undefined) => FENCE.test(l) || HEADING.test(l) || HR.test(l) || /^\s{0,3}>/.test(l) || LIST.test(l) || (l.includes('|') && next !== undefined && TABLE_SEP.test(next));

function calloutOf(c: Block[]): Callout {
  const first = c[0]; const lead = first?.t === 'p' ? first.c[0] : undefined;
  if (lead?.t === 'strong') { const k = inlineText(lead.c).toLowerCase().replace(/[:.]$/, ''); if (k === 'note' || k === 'tip' || k === 'warning' || k === 'important') return k; }
  return 'plain';
}

export function parseBlocks(lines: string[], ids = new Map<string, number>()): Block[] {
  const out: Block[] = []; let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) { i++; continue; }
    const f = FENCE.exec(line);
    if (f) { const body: string[] = []; i++; while (i < lines.length && !new RegExp(`^\\s{0,3}${f[1]}\\s*$`).test(lines[i])) body.push(lines[i++]); i++; const indent = Math.min(...body.filter((l) => l.trim()).map((l) => /^ */.exec(l)![0].length), Infinity); out.push({ t: 'code', lang: f[2], v: body.map((l) => l.slice(Number.isFinite(indent) ? indent : 0)).join('\n') }); continue; }
    const h = HEADING.exec(line);
    if (h) { const level = Math.min(Math.max(h[1].length, 2), 4) as 2 | 3 | 4; const c = parseInline(h[2]); let id = slugify(inlineText(c)); const n = ids.get(id) ?? 0; ids.set(id, n + 1); if (n) id = `${id}-${n + 1}`; out.push({ t: 'heading', level, id, c }); i++; continue; }
    if (HR.test(line) && !LIST.test(line)) { out.push({ t: 'hr' }); i++; continue; }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = splitRow(line).map(parseInline); const rows: Inline[][][] = []; i += 2;
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) rows.push(splitRow(lines[i++]).map(parseInline));
      out.push({ t: 'table', head, rows }); continue;
    }
    if (/^\s{0,3}>/.test(line)) { const inner: string[] = []; while (i < lines.length && /^\s{0,3}>/.test(lines[i])) inner.push(lines[i++].replace(/^\s{0,3}>\s?/, '')); const c = parseBlocks(inner, ids); out.push({ t: 'quote', kind: calloutOf(c), c }); continue; }
    const m = LIST.exec(line);
    if (m) {
      const base = m[1].length; const ordered = /\d/.test(m[2]); const start = ordered ? parseInt(m[2], 10) : 1; const items: Block[][] = [];
      while (i < lines.length) {
        const im = LIST.exec(lines[i]); if (!im || im[1].length !== base || /\d/.test(im[2]) !== ordered) break;
        const contentIndent = base + im[2].length + 1; const body: string[] = [im[3]]; i++;
        while (i < lines.length) {
          const l = lines[i];
          if (isBlank(l)) { let j = i; while (j < lines.length && isBlank(lines[j])) j++; if (j < lines.length && /^ */.exec(lines[j])![0].length >= contentIndent) { for (; i < j; i++) body.push(''); continue; } break; }
          const ind = /^ */.exec(l)![0].length;
          if (ind >= contentIndent) { body.push(l.slice(contentIndent)); i++; continue; }
          if (LIST.test(l) && ind <= base) break;
          if (!isBlank(body[body.length - 1]) && !startsBlock(l, lines[i + 1]) && ind > base) { body.push(l.trim()); i++; continue; } // a wrapped line of the same paragraph
          break;
        }
        items.push(parseBlocks(body, ids));
      }
      out.push({ t: 'list', ordered, start, items }); continue;
    }
    const para: string[] = [line.trim()]; i++;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i], lines[i + 1])) para.push(lines[i++].trim());
    out.push({ t: 'p', c: parseInline(para.join(' ')) });
  }
  return out;
}

export const parseMarkdown = (src: string): Block[] => parseBlocks(src.replace(/\r\n?/g, '\n').split('\n'));

export interface OutlineItem { id: string; text: string; level: 2 | 3 | 4 }
export const outline = (blocks: Block[]): OutlineItem[] => blocks.flatMap((b) => (b.t === 'heading' ? [{ id: b.id, text: inlineText(b.c), level: b.level }] : []));

/** Plain text of a block, for search. */
export function blockText(b: Block): string {
  switch (b.t) {
    case 'heading': case 'p': return inlineText(b.c);
    case 'code': return b.v;
    case 'list': return b.items.map((it) => it.map(blockText).join(' ')).join(' ');
    case 'quote': return b.c.map(blockText).join(' ');
    case 'table': return [...b.head, ...b.rows.flat()].map(inlineText).join(' ');
    default: return '';
  }
}
