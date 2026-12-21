'use client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { appTone, type AppView } from '@/lib/apps';
import { STATUSES, STATUS_TEXT, TRIGGER_TEXT, durationText, feedQuery, sourceText, type FeedPage } from '@/lib/deployments';

export default function Deployments() {
  const [app, setApp] = useState(''); const [status, setStatus] = useState('');
  useEffect(() => { const p = new URLSearchParams(window.location.search); setApp(p.get('app') ?? ''); setStatus(p.get('status') ?? ''); }, []); // links from other pages arrive with a filter
  const apps = useQuery({ queryKey: ['apps'], queryFn: () => api<AppView[]>('/apps') });
  const q = useInfiniteQuery({
    queryKey: ['deployment-feed', app, status], initialPageParam: null as string | null, refetchInterval: 10000,
    queryFn: ({ pageParam }) => api<FeedPage>('/deployments' + feedQuery({ app, status, before: pageParam })), getNextPageParam: (last) => last.next,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="max-w-6xl space-y-4">
      <PageHeader title="Deployment history" />
      <p className="max-w-2xl text-sm text-mute">Every deployment of every application, newest first: what was deployed, who started it and how it ended. Open one to read its build log.</p>
      <div className="flex flex-wrap gap-2">
        <label className="text-sm">Application <select className="input ml-1 w-auto" aria-label="Application" value={app} onChange={(e) => setApp(e.target.value)}><option value="">All</option>{(apps.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label className="text-sm">Status <select className="input ml-1 w-auto" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{STATUSES.map((s) => <option key={s} value={s}>{STATUS_TEXT[s]}</option>)}</select></label>
      </div>
      {q.isLoading ? <Skeleton className="h-40" /> : q.isError ? <ErrorBanner>{q.error instanceof Error ? q.error.message : 'Could not load deployments'}</ErrorBanner> : items.length === 0 ? <EmptyState title="No deployments" hint={app || status ? 'Nothing matches these filters.' : 'Deploy an application and it appears here.'} /> : (
        <div className="card overflow-x-auto"><table className="w-full text-sm"><thead className="text-left text-xs text-mute"><tr><th className="p-3">When</th><th className="p-3">Application</th><th className="p-3">Result</th><th className="p-3">Deployed</th><th className="p-3">How</th><th className="p-3">By</th><th className="p-3">Took</th><th /></tr></thead>
          <tbody className="divide-y divide-line">{items.map((d) => (
            <tr key={d.id}>
              <td className="whitespace-nowrap p-3 text-xs text-mute">{new Date(d.createdAt).toLocaleString()}</td>
              <td className="p-3"><Link className="font-medium hover:underline" href={`/apps/${d.appId}`}>{d.appName}</Link> <span className="text-xs text-mute">#{d.number}</span></td>
              <td className="p-3"><span className="inline-flex items-center gap-1.5"><span className={`h-2 w-2 rounded-full ${appTone(d.status)}`} />{STATUS_TEXT[d.status]}</span>{d.error && <div className="max-w-[16rem] truncate text-xs text-bad" title={d.error}>{d.error}</div>}</td>
              <td className="max-w-[18rem] truncate p-3 font-mono text-xs" title={sourceText(d)}>{sourceText(d)}</td>
              <td className="p-3 text-xs text-mute">{TRIGGER_TEXT[d.trigger]}</td><td className="p-3 text-xs text-mute">{d.actorEmail ?? (d.trigger === 'pipeline' ? 'a pipeline' : '')}</td>
              <td className="whitespace-nowrap p-3 text-xs text-mute">{durationText(d.durationMs)}</td>
              <td className="p-3 text-right"><Link className="btn px-2" href={`/apps/${d.appId}?tab=deployments&dep=${d.id}`}>Log</Link></td>
            </tr>))}</tbody></table></div>
      )}
      {q.hasNextPage && <button className="btn" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>{q.isFetchingNextPage ? 'Loading…' : 'Load older deployments'}</button>}
    </div>
  );
}
