import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Blocks } from '@/components/markdown';
import { DOCS } from '@/content/docs/manifest';
import { loadDoc, neighbours } from '@/lib/docs';

export const dynamicParams = false;
export const generateStaticParams = () => DOCS.map((d) => ({ slug: d.slug }));
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) { const slug = (await params).slug; const d = DOCS.find((x) => x.slug === slug); return { title: d ? `${d.title} · Documentation` : 'Documentation' }; }

export default async function DocPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params; const doc = await loadDoc(slug); if (!doc) notFound();
  const { prev, next } = neighbours(slug); const toc = doc.headings.filter((h) => h.level <= 3);
  return (
    <div className="flex gap-8">
      <article className="min-w-0 max-w-3xl flex-1">
        <div className="text-xs uppercase tracking-wider text-mute">{doc.meta.section}</div>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight">{doc.meta.title}</h1>
        <p className="mt-2 text-mute">{doc.meta.summary}</p>
        <div className="mt-2"><Blocks blocks={doc.blocks} /></div>
        <nav aria-label="Previous and next page" className="mt-12 grid gap-3 border-t border-line pt-6 sm:grid-cols-2">
          {prev ? <Link href={`/docs/${prev.slug}`} className="card flex items-center gap-2 p-3 hover:border-accent"><ChevronLeft size={16} /><span><span className="block text-xs text-mute">Previous</span>{prev.title}</span></Link> : <span />}
          {next ? <Link href={`/docs/${next.slug}`} className="card flex items-center justify-end gap-2 p-3 text-right hover:border-accent"><span><span className="block text-xs text-mute">Next</span>{next.title}</span><ChevronRight size={16} /></Link> : <span />}
        </nav>
      </article>
      {toc.length > 1 && <aside className="sticky top-4 hidden max-h-[calc(100vh-6rem)] w-56 shrink-0 self-start overflow-y-auto text-sm xl:block"><div className="mb-2 text-xs font-medium uppercase tracking-wider text-mute">On this page</div>
        <ul className="space-y-1 border-l border-line">{toc.map((h) => <li key={h.id}><a href={`#${h.id}`} className={`block py-0.5 text-mute hover:text-fg ${h.level === 3 ? 'pl-6' : 'pl-3'}`}>{h.text}</a></li>)}</ul></aside>}
    </div>
  );
}
