export interface SearchEntry { slug: string; title: string; section: string; heading: string; anchor: string; text: string }
export interface SearchHit { entry: SearchEntry; score: number; snippet: string }

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);

/**
 * Every word of the query must appear (as the start of a word) in the page title, the section heading or its text.
 * Title and heading matches rank above text matches; at most `limit` results.
 */
export function search(index: SearchEntry[], query: string, limit = 8): SearchHit[] {
  const q = words(query); if (!q.length) return [];
  const hits: SearchHit[] = [];
  for (const e of index) {
    const title = words(e.title), head = words(e.heading), text = words(e.text); let score = 0; let ok = true;
    for (const w of q) {
      const t = title.some((x) => x.startsWith(w)), h = head.some((x) => x.startsWith(w)), b = text.some((x) => x.startsWith(w));
      if (!t && !h && !b) { ok = false; break; }
      score += (t ? 6 : 0) + (h ? 4 : 0) + (b ? 1 : 0);
    }
    if (!ok) continue;
    if (e.heading.toLowerCase().includes(q.join(' '))) score += 5;
    hits.push({ entry: e, score, snippet: snippetOf(e.text, q) });
  }
  return hits.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title)).slice(0, limit);
}

export function snippetOf(text: string, q: string[], len = 140): string {
  const low = text.toLowerCase(); let at = -1;
  for (const w of q) { const i = low.indexOf(w); if (i >= 0 && (at < 0 || i < at)) at = i; }
  const from = Math.max(0, (at < 0 ? 0 : at) - 30); const s = text.slice(from, from + len).trim();
  return (from > 0 ? '…' : '') + s + (from + len < text.length ? '…' : '');
}
