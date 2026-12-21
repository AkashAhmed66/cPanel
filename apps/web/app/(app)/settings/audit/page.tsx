'use client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { actorLabel, auditQuery, metaSummary, type AuditPage } from '@/lib/audit';

export default function Audit() {
  const [filter, setFilter] = useState(''); const [applied, setApplied] = useState('');
  const q = useInfiniteQuery({
    queryKey: ['audit', applied], initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api<AuditPage>('/audit' + auditQuery({ action: applied, before: pageParam })),
    getNextPageParam: (last) => last.next,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const submit = (e: FormEvent) => { e.preventDefault(); setApplied(filter.trim()); };
  return (
    <div className="max-w-5xl space-y-4">
      <PageHeader title="Audit log" />
      <p className="max-w-2xl text-sm text-mute">Who did what, newest first. Passwords, tokens and keys are never recorded. Filter by the start of an action name, for example <span className="font-mono">backup.</span>, <span className="font-mono">update.</span> or <span className="font-mono">auth.</span>.</p>
      <form onSubmit={submit} className="flex gap-2"><input className="input max-w-xs" aria-label="Action starts with" placeholder="action starts with…" value={filter} onChange={(e) => setFilter(e.target.value)} /><button className="btn">Filter</button>{applied && <button type="button" className="btn" onClick={() => { setFilter(''); setApplied(''); }}>Clear</button>}</form>
      {q.isLoading ? <Skeleton className="h-40" /> : q.isError ? <ErrorBanner>{q.error instanceof Error ? q.error.message : 'Could not load the audit log'}</ErrorBanner> : items.length === 0 ? <EmptyState title="Nothing recorded yet" /> : (
        <div className="card overflow-x-auto"><table className="w-full text-sm"><thead className="text-left text-xs text-mute"><tr><th className="p-3">When</th><th className="p-3">Who</th><th className="p-3">Action</th><th className="p-3">Target</th><th className="p-3">Details</th></tr></thead>
          <tbody className="divide-y divide-line">{items.map((i) => <tr key={i.id}><td className="whitespace-nowrap p-3 text-xs text-mute">{new Date(i.createdAt).toLocaleString()}</td><td className="p-3">{actorLabel(i)}</td><td className="p-3 font-mono text-xs">{i.action}</td><td className="max-w-[10rem] truncate p-3 font-mono text-xs text-mute" title={i.target ?? ''}>{i.target ?? ''}</td><td className="p-3 text-xs text-mute">{metaSummary(i.meta)}</td></tr>)}</tbody></table></div>
      )}
      {q.hasNextPage && <button className="btn" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>{q.isFetchingNextPage ? 'Loading…' : 'Load older entries'}</button>}
    </div>
  );
}
