'use client';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useMe } from '@/components/shell';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { dbStatusText, dbTone, type DbView } from '@/lib/databases';

export default function Databases() {
  const me = useMe(); const canManage = me.data?.permissions.includes('databases:manage') ?? false;
  const list = useQuery({ queryKey: ['databases'], queryFn: () => api<DbView[]>('/databases'), refetchInterval: 4000, retry: false });
  return (
    <div>
      <PageHeader title="Databases" actions={canManage && <Link href="/databases/new" className="btn btn-primary"><Plus size={14} /> New database</Link>} />
      {list.error instanceof ApiError && <ErrorBanner>{list.error.message}</ErrorBanner>}
      {list.isLoading ? <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>
        : !list.data?.length ? <EmptyState title="No databases yet" hint={canManage ? 'Create PostgreSQL, MySQL, MariaDB, MongoDB, Redis, Valkey, ClickHouse, Elasticsearch or OpenSearch in one click.' : 'Ask a database administrator to create one.'} />
        : <div className="card divide-y divide-line">{list.data.map((d) => (
          <Link key={d.id} href={`/databases/${d.id}`} className="flex items-center justify-between gap-4 p-4 hover:bg-hover/70">
            <div className="min-w-0">
              <div className="flex items-center gap-2 font-medium"><span className={`h-2 w-2 rounded-full ${dbTone(d)}`} />{d.name}<span className="text-xs font-normal capitalize text-mute">{dbStatusText(d)}</span></div>
              <div className="mt-0.5 truncate text-xs text-mute">{d.engineName} {d.version}{d.database ? ` · ${d.database}` : ''} · {d.memoryMb} MB{d.externalEnabled ? ' · external access' : ''}{d.linkedApps ? ` · ${d.linkedApps} app${d.linkedApps > 1 ? 's' : ''}` : ''}</div>
              {d.status === 'failed' && d.lastError && <div className="mt-1 truncate text-xs text-bad">{d.lastError}</div>}
            </div>
            <span className="rounded border border-line px-2 py-0.5 text-xs text-mute">{d.engineName}</span>
          </Link>))}</div>}
    </div>
  );
}
