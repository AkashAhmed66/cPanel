'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import type { NetworkInfo } from '@panel/shared';
import { toast } from '@/lib/store';

export default function Networks() {
  const me = useMe(); const can = me.data?.permissions.includes('docker:manage') ?? false; const qc = useQueryClient();
  const list = useQuery({ queryKey: ['docker-networks'], queryFn: () => api<NetworkInfo[]>('/docker/networks'), retry: false });
  const [del, setDel] = useState<NetworkInfo | null>(null);
  const remove = useMutation({ mutationFn: (id: string) => api(`/docker/networks/${id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Network removed'); qc.invalidateQueries({ queryKey: ['docker-networks'] }); }, onError: (e) => toast.error(e instanceof Error ? e.message : 'Request failed') });
  return (
    <div>
      <PageHeader title="Networks" />
      <p className="mb-4 max-w-2xl text-sm text-mute">Docker networks. Built-in networks and the ones the panel uses (applications, tools, databases, mail) cannot be removed; others can once no container is connected.</p>
      {list.error instanceof ApiError && <ErrorBanner>{list.error.message}</ErrorBanner>}
      {list.isLoading ? <Skeleton className="h-32" /> : !list.data?.length ? <EmptyState title="No networks" />
        : <div className="card overflow-x-auto"><table className="w-full text-sm"><thead className="border-b border-line text-left text-xs text-mute"><tr><th className="px-4 py-2">Network</th><th className="px-4 py-2">Driver</th><th className="px-4 py-2">Containers</th><th /></tr></thead>
          <tbody className="divide-y divide-line">{list.data.map((n) => (
            <tr key={n.id}><td className="px-4 py-2.5"><div className="font-medium">{n.name}</div>{n.protected && <div className="text-xs text-mute">{n.reason}</div>}</td><td className="px-4 py-2.5">{n.driver}</td>
              <td className="px-4 py-2.5 text-xs">{n.containers.length ? n.containers.join(', ') : <span className="text-mute">none</span>}</td>
              <td className="px-4 py-2.5 text-right">{can && <button className="btn px-2 text-bad disabled:opacity-40" disabled={!n.removable} title={n.reason} aria-label={`Remove ${n.name}`} onClick={() => setDel(n)}><Trash2 size={13} /></button>}</td></tr>))}</tbody></table></div>}
      <ConfirmDialog open={!!del} danger title={`Remove network ${del?.name}?`} body="No container is connected to it." confirmLabel="Remove network" onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del.id); setDel(null); }} />
    </div>
  );
}
