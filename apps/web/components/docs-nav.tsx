'use client';
import { Search } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useRef, useState } from 'react';
import { DOCS, SECTIONS } from '@/content/docs/manifest';
import { search, type SearchEntry, type SearchHit } from '@/lib/docs-search';

export function DocsSearch() {
  const [q, setQ] = useState(''); const [hits, setHits] = useState<SearchHit[]>([]); const index = useRef<SearchEntry[] | null>(null); const [failed, setFailed] = useState(false);
  const load = async () => { if (index.current) return; try { index.current = await (await fetch('/docs/search-index.json')).json(); } catch { setFailed(true); } };
  const run = (v: string) => { setQ(v); setHits(index.current ? search(index.current, v) : []); };
  return (
    <div className="relative">
      <label className="relative block"><span className="sr-only">Search the documentation</span><Search size={14} className="pointer-events-none absolute left-2.5 top-2.5 text-mute" />
        <input type="search" className="input pl-8" placeholder="Search the documentation" value={q} onFocus={() => void load()} onChange={(e) => { void load().then(() => run(e.target.value)); run(e.target.value); }} /></label>
      {failed && <div className="mt-1 text-xs text-bad">Search is not available right now.</div>}
      {q.trim().length > 1 && (
        <div className="absolute left-0 right-0 z-20 mt-1 max-h-96 overflow-y-auto rounded-md border border-line bg-panel shadow-lg" role="listbox" aria-label="Search results">
          {hits.length === 0 ? <div className="p-3 text-sm text-mute">Nothing found for “{q}”.</div> : hits.map((h, k) => (
            <Link key={k} role="option" aria-selected={false} href={`/docs/${h.entry.slug}${h.entry.anchor ? '#' + h.entry.anchor : ''}`} onClick={() => setQ('')} className="block border-b border-line p-2.5 last:border-0 hover:bg-line/50">
              <div className="text-sm font-medium">{h.entry.heading}{h.entry.heading !== h.entry.title && <span className="font-normal text-mute"> · {h.entry.title}</span>}</div>
              <div className="mt-0.5 text-xs text-mute">{h.snippet}</div></Link>))}
        </div>)}
    </div>
  );
}

export function DocsNav() {
  const path = usePathname();
  return (
    <nav aria-label="Documentation" className="space-y-4 text-sm">
      <DocsSearch />
      <Link href="/docs" className={`block rounded-md px-2 py-1 font-medium hover:bg-line/50 ${path === '/docs' ? 'bg-accent/15 text-accent' : ''}`}>All topics</Link>
      {SECTIONS.map((s) => (
        <div key={s}><div className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wider text-mute">{s}</div>
          {DOCS.filter((d) => d.section === s).map((d) => <Link key={d.slug} href={`/docs/${d.slug}`} aria-current={path === `/docs/${d.slug}` ? 'page' : undefined} className={`block rounded-md px-2 py-1 hover:bg-line/50 ${path === `/docs/${d.slug}` ? 'bg-accent/15 font-medium text-accent' : ''}`}>{d.title}</Link>)}</div>))}
    </nav>
  );
}
