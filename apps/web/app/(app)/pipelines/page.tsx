'use client';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useMe } from '@/components/shell';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { RUN_TEXT, RUN_TONE, TRIGGER_TEXT, duration, shortSha, type PipelineView } from '@/lib/pipelines';

export default function Pipelines() {
  const me = useMe(); const can = me.data?.permissions.includes('pipelines:manage') ?? false;
  const list = useQuery({ queryKey: ['pipelines'], queryFn: () => api<PipelineView[]>('/pipelines'), refetchInterval: 5000, retry: false });
  return (
    <div>
      <PageHeader title="CI/CD pipelines" actions={can && <Link href="/pipelines/new" className="btn btn-primary"><Plus size={14} /> New pipeline</Link>} />
      {list.error instanceof ApiError && <ErrorBanner>{list.error.message}</ErrorBanner>}
      {list.isLoading ? <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>
        : !list.data?.length ? <EmptyState title="No pipelines yet" hint={can ? 'A pipeline checks out your repository, runs your tests in a sandbox, builds an image and deploys it, on every push.' : 'Ask someone with pipeline access to create one.'} />
        : <div className="card divide-y divide-line">{list.data.map((p) => (
          <Link key={p.id} href={`/pipelines/${p.id}`} className="flex flex-wrap items-center justify-between gap-4 p-4 hover:bg-hover/70">
            <div className="min-w-0">
              <div className="flex items-center gap-2 font-medium">{p.name}{!p.enabled && <span className="rounded border border-line px-1.5 text-xs font-normal text-mute">off</span>}{!p.valid && <span className="rounded border border-warn px-1.5 text-xs font-normal text-warn">invalid</span>}</div>
              <div className="mt-0.5 truncate text-xs text-mute">{p.gitUrl} · {p.triggers?.push.length ? `push to ${p.triggers.push.join(', ')}` : 'manual'}{p.triggers?.schedule ? ` · ${p.triggers.schedule}` : ''}</div>
            </div>
            {p.lastRun ? <div className="text-right text-xs"><div className="flex items-center justify-end gap-1.5"><span className={`h-2 w-2 rounded-full ${RUN_TONE[p.lastRun.status]}`} />#{p.lastRun.number} {RUN_TEXT[p.lastRun.status]}</div>
              <div className="text-mute">{TRIGGER_TEXT[p.lastRun.trigger]}{p.lastRun.commitSha ? ` · ${shortSha(p.lastRun.commitSha)}` : ''} · {duration(p.lastRun.startedAt, p.lastRun.finishedAt)}</div></div> : <span className="text-xs text-mute">never run</span>}
          </Link>))}</div>}
    </div>
  );
}
