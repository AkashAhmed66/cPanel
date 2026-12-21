import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DOCS, SECTIONS } from '../content/docs/manifest';
import { LOADERS } from '../content/docs/loaders';
import { NAV } from './nav';
import { inlineText, parseMarkdown, type Block, type Inline } from './markdown';

/**
 * Checks the documentation against the code, so it cannot drift or invent things:
 *   - every UI name written as [[Name]] must be text that exists in the web app's source;
 *   - every link must go to a page and a heading that exist;
 *   - every sidebar entry must be documented;
 *   - structure rules (no raw HTML, no skipped heading levels, tables well formed, no placeholders).
 * To check only some pages while writing them:  DOC_SLUGS=applications,pipelines npx vitest run lib/docs-content.test.ts
 */
const ROOT = path.resolve(__dirname, '..'); const CONTENT = path.join(ROOT, 'content/docs');
const only = process.env.DOC_SLUGS?.split(',').map((s) => s.trim()).filter(Boolean);
const slugs = only ?? DOCS.map((d) => d.slug);
const read = (slug: string) => fs.readFileSync(path.join(CONTENT, `${slug}.md`), 'utf8');

function walk(dir: string, out: string[] = []) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.next') walk(p, out); } else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) && !p.includes(`${path.sep}content${path.sep}`)) out.push(p); } return out; }
const corpus = ['app', 'components', 'lib'].flatMap((d) => walk(path.join(ROOT, d))).map((f) => fs.readFileSync(f, 'utf8')).join('\n');

function visit(blocks: Block[], onInline: (i: Inline) => void, onBlock: (b: Block) => void) {
  const inl = (c: Inline[]) => c.forEach((i) => { onInline(i); if (i.t === 'strong' || i.t === 'em' || i.t === 'link') inl(i.c); });
  for (const b of blocks) {
    onBlock(b);
    if (b.t === 'heading' || b.t === 'p') inl(b.c); else if (b.t === 'list') b.items.forEach((it) => visit(it, onInline, onBlock)); else if (b.t === 'quote') visit(b.c, onInline, onBlock);
    else if (b.t === 'table') { b.head.forEach(inl); b.rows.forEach((r) => r.forEach(inl)); }
  }
}
const parsed = new Map<string, Block[]>(); const blocksOf = (s: string) => { if (!parsed.has(s)) parsed.set(s, parseMarkdown(read(s))); return parsed.get(s)!; };
const anchors = (s: string) => { const a = new Set<string>(); visit(blocksOf(s), () => undefined, (b) => { if (b.t === 'heading') a.add(b.id); }); return a; };
const pageExists = (p: string) => { const rel = p.replace(/\/+$/, ''); return [path.join(ROOT, 'app/(app)', rel, 'page.tsx'), path.join(ROOT, 'app', rel, 'page.tsx')].some((f) => fs.existsSync(f)); };
const OUTSIDE = new Set(['/api/docs', '/api/docs-json']);

describe('documentation: files and table of contents', () => {
  it('has one file and one loader per page, and no stray files', () => {
    const files = fs.readdirSync(CONTENT).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, '')).sort();
    expect(files).toEqual(DOCS.map((d) => d.slug).sort()); expect(Object.keys(LOADERS).sort()).toEqual(files);
  });
  it('has unique readable slugs, titles in a known section, and a summary', () => {
    expect(new Set(DOCS.map((d) => d.slug)).size).toBe(DOCS.length);
    for (const d of DOCS) { expect(d.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/); expect(SECTIONS as readonly string[]).toContain(d.section); expect(d.title.length).toBeGreaterThan(3); expect(d.summary.length).toBeGreaterThan(30); }
  });
  it('documents every sidebar entry: each has its name written as [[Name]] on some page', () => {
    if (only) return;
    const mentioned = new Set<string>(); for (const s of slugs) visit(blocksOf(s), (i) => { if (i.t === 'ui') mentioned.add(i.v); }, () => undefined);
    const missing = NAV.flatMap((g) => g.items).map((i) => i.label).filter((l) => l !== 'Documentation' && !mentioned.has(l));
    expect(missing).toEqual([]);
  });
});

describe.each(slugs)('documentation page: %s', (slug) => {
  const src = () => read(slug);
  it('is a real page: long enough, no placeholders, no first-level heading', () => {
    expect(src().length).toBeGreaterThan(2500); expect(src()).not.toMatch(/\b(TODO|TBD|FIXME|lorem ipsum|coming soon|being written|not been written)\b/i); expect(src()).not.toMatch(/^# /m);
    expect(blocksOf(slug).filter((b) => b.t === 'heading' && b.level === 2).length).toBeGreaterThanOrEqual(4);
  });
  it('uses plain Markdown: no raw HTML, no images, closed code fences, no skipped heading levels, well-formed tables', () => {
    const text = src().replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
    expect(text.match(/<\/?[a-zA-Z][^>\n]*>/g) ?? []).toEqual([]); expect(text).not.toMatch(/!\[[^\]]*\]\(/); expect((src().match(/^\s*```/gm) ?? []).length % 2).toBe(0);
    let last = 1; visit(blocksOf(slug), () => undefined, (b) => { if (b.t === 'heading') { expect(b.level).toBeLessThanOrEqual(last + 1); last = b.level; } if (b.t === 'table') for (const r of b.rows) expect(r.length).toBe(b.head.length); });
  });
  it('names only things that exist in the interface: every [[Name]] is text in the web app', () => {
    const bad = new Set<string>(); visit(blocksOf(slug), (i) => { if (i.t === 'ui' && (!i.v.trim() || !corpus.includes(i.v))) bad.add(i.v); }, () => undefined);
    expect([...bad]).toEqual([]);
  });
  it('links only to pages and headings that exist', () => {
    const bad: string[] = [];
    visit(blocksOf(slug), (i) => {
      if (i.t !== 'link') return; const [p, hash = ''] = i.href.split('#'); const clean = p.split('?')[0];
      if (!p && hash) { if (!anchors(slug).has(hash)) bad.push(i.href); return; }
      if (clean.startsWith('/docs/')) { const target = clean.slice(6); if (!DOCS.some((d) => d.slug === target) || (hash && !anchors(target).has(hash))) bad.push(i.href); return; }
      if (clean === '/docs') return; if (clean.startsWith('/')) { if (!OUTSIDE.has(clean) && !pageExists(clean)) bad.push(i.href); }
    }, () => undefined);
    expect(bad).toEqual([]);
  });
  it('has headings that are unique and a heading text for every anchor', () => {
    const ids: string[] = []; visit(blocksOf(slug), () => undefined, (b) => { if (b.t === 'heading') { expect(inlineText(b.c).trim().length).toBeGreaterThan(0); ids.push(b.id); } });
    expect(new Set(ids).size).toBe(ids.length);
  });
});
