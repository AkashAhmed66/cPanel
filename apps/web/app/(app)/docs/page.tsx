import Link from 'next/link';
import { DocsSearch } from '@/components/docs-nav';
import { DOCS, SECTIONS } from '@/content/docs/manifest';

export const metadata = { title: 'Documentation' };

export default function DocsHome() {
  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight">Documentation</h1>
      <p className="mt-2 max-w-2xl text-mute">How to do everything in the panel, step by step, with the options, limits and fixes for when something goes wrong. If you are new, start with <Link className="text-accent underline underline-offset-2" href="/docs/welcome">Welcome</Link> and then <Link className="text-accent underline underline-offset-2" href="/docs/quick-start">Quick start</Link>.</p>
      <div className="mt-5 max-w-md lg:hidden"><DocsSearch /></div>
      <div className="mt-8 space-y-8">
        {SECTIONS.map((s) => (
          <section key={s}><h2 className="mb-3 text-sm font-medium uppercase tracking-wider text-mute">{s}</h2>
            <div className="grid gap-3 sm:grid-cols-2">{DOCS.filter((d) => d.section === s).map((d) => (
              <Link key={d.slug} href={`/docs/${d.slug}`} className="card block p-4 hover:border-accent"><div className="font-medium">{d.title}</div><div className="mt-1 text-sm text-mute">{d.summary}</div></Link>))}</div></section>))}
      </div>
    </div>
  );
}
