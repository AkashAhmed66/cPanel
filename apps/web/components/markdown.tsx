import { AlertTriangle, Info, Lightbulb, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import { CopyButton } from './copy-button';
import type { Block, Callout, Inline } from '@/lib/markdown';

const CALLOUT: Record<Callout, { box: string; icon: ReactNode }> = {
  note: { box: 'border-accent/40 bg-accent/10', icon: <Info size={16} className="mt-0.5 shrink-0 text-accent" /> },
  tip: { box: 'border-ok/40 bg-ok/10', icon: <Lightbulb size={16} className="mt-0.5 shrink-0 text-ok" /> },
  warning: { box: 'border-warn bg-warn/10', icon: <AlertTriangle size={16} className="mt-0.5 shrink-0 text-warn" /> },
  important: { box: 'border-bad/40 bg-bad/10', icon: <ShieldAlert size={16} className="mt-0.5 shrink-0 text-bad" /> },
  plain: { box: 'border-line bg-panel', icon: null },
};

export function Inlines({ c }: { c: Inline[] }) {
  return <>{c.map((i, k) => {
    switch (i.t) {
      case 'text': return <Fragment key={k}>{i.v}</Fragment>;
      case 'code': return <code key={k} className="rounded bg-line/60 px-1 py-0.5 font-mono text-[0.85em]">{i.v}</code>;
      case 'ui': return <kbd key={k} className="whitespace-nowrap rounded border border-line bg-panel px-1.5 py-0.5 font-sans text-[0.85em] font-medium shadow-sm">{i.v}</kbd>;
      case 'strong': return <strong key={k} className="font-semibold"><Inlines c={i.c} /></strong>;
      case 'em': return <em key={k}><Inlines c={i.c} /></em>;
      case 'link': return i.href.startsWith('/') || i.href.startsWith('#') ? <Link key={k} href={i.href} className="text-accent underline underline-offset-2 hover:opacity-80"><Inlines c={i.c} /></Link>
        : <a key={k} href={i.href} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2 hover:opacity-80"><Inlines c={i.c} /></a>;
    }
  })}</>;
}

const H = { 2: 'mt-10 mb-3 border-b border-line pb-2 text-xl font-semibold tracking-tight', 3: 'mt-7 mb-2 text-base font-semibold', 4: 'mt-5 mb-1 text-sm font-semibold uppercase tracking-wide text-mute' } as const;

export function Blocks({ blocks }: { blocks: Block[] }) {
  return <>{blocks.map((b, k) => {
    switch (b.t) {
      case 'heading': { const Tag = (`h${b.level}`) as 'h2' | 'h3' | 'h4'; return <Tag key={k} id={b.id} className={`${H[b.level]} scroll-mt-20`}><a href={`#${b.id}`} className="no-underline hover:underline"><Inlines c={b.c} /></a></Tag>; }
      case 'p': return <p key={k} className="my-3 leading-7"><Inlines c={b.c} /></p>;
      case 'hr': return <hr key={k} className="my-8 border-line" />;
      case 'code': return <div key={k} className="group relative my-4">{b.lang && <div className="absolute left-3 top-1.5 text-[10px] uppercase tracking-wider text-mute">{b.lang}</div>}<pre className={`overflow-x-auto rounded-md border border-line bg-bg p-3 font-mono text-[13px] leading-6 ${b.lang ? 'pt-6' : ''}`}><code>{b.v}</code></pre><CopyButton text={b.v} /></div>;
      case 'list': {
        const Tag = b.ordered ? 'ol' : 'ul';
        return <Tag key={k} start={b.ordered ? b.start : undefined} className={`my-3 space-y-2 pl-6 ${b.ordered ? 'list-decimal' : 'list-disc'} marker:text-mute`}>{b.items.map((it, n) => <li key={n} className="pl-1 leading-7 [&>ol]:mt-2 [&>p]:my-1 [&>ul]:mt-2"><Blocks blocks={it} /></li>)}</Tag>;
      }
      case 'table': return <div key={k} className="my-4 overflow-x-auto rounded-md border border-line"><table className="w-full text-sm"><thead className="bg-panel text-left"><tr>{b.head.map((h, n) => <th key={n} className="border-b border-line px-3 py-2 font-medium"><Inlines c={h} /></th>)}</tr></thead><tbody className="divide-y divide-line">{b.rows.map((r, n) => <tr key={n}>{r.map((c, m) => <td key={m} className="px-3 py-2 align-top"><Inlines c={c} /></td>)}</tr>)}</tbody></table></div>;
      case 'quote': { const s = CALLOUT[b.kind]; return <aside key={k} className={`my-4 flex gap-3 rounded-md border p-3 text-sm ${s.box}`}>{s.icon}<div className="min-w-0 [&>p]:my-1 [&>ul]:my-1"><Blocks blocks={b.c} /></div></aside>; }
    }
  })}</>;
}
