import { DOCS, docBySlug } from '@/content/docs/manifest';
import { LOADERS } from '@/content/docs/loaders';
import { blockText, outline, parseMarkdown, inlineText, type Block } from './markdown';
import type { SearchEntry } from './docs-search';

export interface LoadedDoc { meta: (typeof DOCS)[number]; blocks: Block[]; headings: ReturnType<typeof outline>; source: string }

export async function loadDoc(slug: string): Promise<LoadedDoc | null> {
  const meta = docBySlug(slug); const load = LOADERS[slug]; if (!meta || !load) return null;
  const source = (await load()).default; const blocks = parseMarkdown(source);
  return { meta, blocks, headings: outline(blocks), source };
}

/** One entry per section (a heading and the text under it) of every page, for the search box. */
export async function buildSearchIndex(): Promise<SearchEntry[]> {
  const out: SearchEntry[] = [];
  for (const d of DOCS) {
    const doc = await loadDoc(d.slug); if (!doc) continue;
    let heading = d.title, anchor = '', text: string[] = [];
    const push = () => { const t = text.join(' ').replace(/\s+/g, ' ').trim(); if (t || anchor) out.push({ slug: d.slug, title: d.title, section: d.section, heading, anchor, text: t.slice(0, 1200) }); };
    for (const b of doc.blocks) {
      if (b.t === 'heading' && b.level <= 3) { push(); heading = inlineText(b.c); anchor = b.id; text = []; } else text.push(blockText(b));
    }
    push();
  }
  return out;
}

/** The pages before and after this one, in reading order. */
export function neighbours(slug: string) {
  const i = DOCS.findIndex((d) => d.slug === slug);
  return { prev: i > 0 ? DOCS[i - 1] : null, next: i >= 0 && i < DOCS.length - 1 ? DOCS[i + 1] : null };
}
