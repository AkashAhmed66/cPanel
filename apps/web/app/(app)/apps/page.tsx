'use client';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Plus } from 'lucide-react';
import Link from 'next/link';
import { useMe } from '@/components/shell';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { appTone, liveUrl, SOURCE_LABEL, type AppView } from '@/lib/apps';

export default function Applications() {
  const me = useMe(); const canManage = me.data?.permissions.includes('apps:manage') ?? false;
  const apps = useQuery({ queryKey: ['apps'], queryFn: () => api<AppView[]>('/apps'), refetchInterval: 4000, retry: false });
  const host = typeof window === 'undefined' ? 'localhost' : window.location.hostname;
  return (
    <div>
      <PageHeader title="Applications" actions={canManage && <Link href="/apps/new" className="btn btn-primary"><Plus size={14} /> New application</Link>} />
      {apps.error instanceof ApiError && <ErrorBanner>{apps.error.message}</ErrorBanner>}
      {apps.isLoading ? <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
        : !apps.data?.length ? <EmptyState title="No applications yet" hint={canManage ? 'Deploy a Docker image, an uploaded project or a Git repository.' : 'Ask an administrator to create one.'} />
        : <div className="card divide-y divide-line">
          {apps.data.map((a) => { const url = liveUrl(a, host); return (
            <div key={a.id} className="flex items-center justify-between gap-4 p-4">
              <Link href={`/apps/${a.id}`} className="min-w-0 flex-1">
                <div className="flex items-center gap-2 font-medium"><span className={`h-2 w-2 rounded-full ${appTone(a.status)}`} />{a.name}<span className="text-xs font-normal capitalize text-mute">{a.status}</span></div>
                <div className="mt-0.5 truncate text-xs text-mute">{SOURCE_LABEL[a.sourceType]} · {a.image ?? a.gitUrl ?? 'uploaded archive'}{a.live ? ` · deployment #${a.live.number}` : ''}</div>
              </Link>
              {url && <a href={url} target="_blank" rel="noreferrer" className="btn"><ExternalLink size={14} /> Open</a>}
            </div>); })}
        </div>}
    </div>
  );
}
