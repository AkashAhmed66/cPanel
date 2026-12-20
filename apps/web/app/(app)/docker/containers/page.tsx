'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import type { ContainerSummary } from '@panel/shared';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { toast } from '@/lib/store';

const dot = (s: string) => (s === 'running' ? 'bg-ok' : s === 'exited' ? 'bg-bad' : 'bg-warn');

export default function Containers() {
  const me = useMe(); const qc = useQueryClient(); const canTerminal = me.data?.permissions.includes('terminal:use') ?? false;
  const canManage = me.data?.permissions.includes('docker:manage') ?? false;
  const [filter, setFilter] = useState(''); const [confirm, setConfirm] = useState<ContainerSummary | null>(null); const [logsFor, setLogsFor] = useState<ContainerSummary | null>(null);
  const list = useQuery({ queryKey: ['containers'], queryFn: () => api<ContainerSummary[]>('/docker/containers'), refetchInterval: 5000, retry: false });
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: string }) => api(`/docker/containers/${encodeURIComponent(id)}/${action}`, { method: 'POST' }),
    onSuccess: (_d, v) => { toast.ok(`Container ${v.action} requested`); qc.invalidateQueries({ queryKey: ['containers'] }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Action failed'),
  });
  const logs = useQuery({ queryKey: ['logs', logsFor?.name], enabled: !!logsFor, queryFn: () => api<string>(`/docker/containers/${encodeURIComponent(logsFor!.name)}/logs?tail=200`), refetchInterval: 4000 });
  const rows = (list.data ?? []).filter((c) => (c.name + c.image).toLowerCase().includes(filter.toLowerCase()));

  return (
    <div>
      <PageHeader title="Containers" actions={<input className="input w-56" placeholder="Filter…" aria-label="Filter containers" value={filter} onChange={(e) => setFilter(e.target.value)} />} />
      {list.error instanceof ApiError && list.error.status === 503 && <ErrorBanner>The host agent is unreachable, so containers cannot be listed.</ErrorBanner>}
      {list.isLoading ? <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div>
        : rows.length === 0 ? <EmptyState title="No containers" hint={filter ? 'No container matches your filter.' : 'Deployed applications and services will show up here.'} />
        : <div className="card overflow-hidden"><table className="w-full text-sm"><thead className="border-b border-line text-left text-xs text-mute"><tr><th className="p-3">Name</th><th>Image</th><th>Status</th><th>Ports</th><th className="pr-3 text-right">Actions</th></tr></thead><tbody>
          {rows.map((c) => (
            <tr key={c.id} className="border-b border-line last:border-0">
              <td className="p-3 font-medium">{c.name}</td><td className="text-mute">{c.image}</td>
              <td><span className="inline-flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${dot(c.state)}`} />{c.status}</span></td>
              <td className="text-mute">{c.ports.filter((p) => p.public).map((p) => `${p.public}→${p.private}`).join(', ') || '—'}</td>
              <td className="pr-3 text-right"><div className="flex justify-end gap-1">
                <button className="btn" onClick={() => setLogsFor(c)}>Logs</button>
                {canTerminal && c.state === 'running' && (!!c.labels?.['panel.app'] || (c.labels?.['panel.managed'] === 'true' && !!c.labels?.['panel.db.engine'])) && <Link className="btn" href={`/terminal?container=${encodeURIComponent(c.name)}`}>Terminal</Link>}
                {canManage && (c.state === 'running'
                  ? <><button className="btn" disabled={act.isPending} onClick={() => act.mutate({ id: c.name, action: 'restart' })}>Restart</button><button className="btn btn-danger" onClick={() => setConfirm(c)}>Stop</button></>
                  : <button className="btn btn-primary" disabled={act.isPending} onClick={() => act.mutate({ id: c.name, action: 'start' })}>Start</button>)}
              </div></td>
            </tr>))}
        </tbody></table></div>}
      <ConfirmDialog open={!!confirm} danger title={`Stop ${confirm?.name}?`} body="The container will stop serving traffic until it is started again." confirmLabel="Stop container"
        onCancel={() => setConfirm(null)} onConfirm={() => { if (confirm) act.mutate({ id: confirm.name, action: 'stop' }); setConfirm(null); }} />
      {logsFor && <div className="fixed inset-y-0 right-0 z-40 flex w-full max-w-2xl flex-col border-l border-line bg-panel shadow-xl">
        <div className="flex items-center justify-between border-b border-line p-3"><div className="font-medium">Logs · {logsFor.name}</div><button className="btn" onClick={() => setLogsFor(null)}>Close</button></div>
        <pre className="flex-1 overflow-auto p-3 text-xs">{logs.isLoading ? 'Loading…' : logs.error ? 'Could not load logs.' : (logs.data || 'No log output.')}</pre></div>}
    </div>
  );
}
