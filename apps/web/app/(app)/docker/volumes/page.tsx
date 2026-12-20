'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useMe } from '@/components/shell';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { VOLUME_KIND, formatSize } from '@/lib/admin';
import type { VolumeInfo } from '@panel/shared';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

export default function Volumes() {
  const me = useMe(); const can = me.data?.permissions.includes('docker:manage') ?? false; const qc = useQueryClient();
  const list = useQuery({ queryKey: ['docker-volumes'], queryFn: () => api<VolumeInfo[]>('/docker/volumes'), retry: false });
  const [del, setDel] = useState<VolumeInfo | null>(null); const [typed, setTyped] = useState('');
  const remove = useMutation({ mutationFn: (n: string) => api(`/docker/volumes/${encodeURIComponent(n)}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Volume removed'); qc.invalidateQueries({ queryKey: ['docker-volumes'] }); }, onError: fail });
  return (
    <div>
      <PageHeader title="Volumes" />
      <p className="mb-4 max-w-2xl text-sm text-mute">Data volumes on this host. The panel's own volumes and those of its applications, databases, mail and pipelines are managed by those features and cannot be removed here; only volumes from other projects that no container uses can. Removing a volume deletes its data for good.</p>
      {list.error instanceof ApiError && <ErrorBanner>{list.error.message}</ErrorBanner>}
      {list.isLoading ? <Skeleton className="h-32" /> : !list.data?.length ? <EmptyState title="No volumes" />
        : <div className="card overflow-x-auto"><table className="w-full text-sm"><thead className="border-b border-line text-left text-xs text-mute"><tr><th className="px-4 py-2">Volume</th><th className="px-4 py-2">Belongs to</th><th className="px-4 py-2">Size</th><th className="px-4 py-2">Used by</th><th /></tr></thead>
          <tbody className="divide-y divide-line">{list.data.map((v) => (
            <tr key={v.name}><td className="max-w-xs px-4 py-2.5"><div className="truncate font-mono text-xs" title={v.name}>{v.name}</div></td>
              <td className="px-4 py-2.5 text-xs">{VOLUME_KIND[v.kind] ?? v.kind}{v.owner ? ` · ${v.owner}` : ''}</td><td className="px-4 py-2.5">{formatSize(v.size)}</td>
              <td className="px-4 py-2.5 text-xs">{v.usedBy.length ? v.usedBy.join(', ') : <span className="text-mute">no container</span>}</td>
              <td className="whitespace-nowrap px-4 py-2.5 text-right">{v.access && <Link className="btn mr-1" href={`/files?vol=${encodeURIComponent(v.name)}`}>Browse files</Link>}
                {can && <button className="btn px-2 text-bad disabled:opacity-40" disabled={!v.removable} title={v.reason} aria-label={`Remove ${v.name}`} onClick={() => { setDel(v); setTyped(''); }}><Trash2 size={13} /></button>}</td></tr>))}</tbody></table></div>}
      {del && <div role="dialog" aria-modal="true" aria-label="Remove volume" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"><div className="card w-full max-w-md space-y-3 p-5">
        <h2 className="font-semibold">Delete volume {del.name}?</h2><p className="text-sm text-mute">All data in it is deleted for good and cannot be recovered. Type the volume name to confirm.</p>
        <input className="input font-mono text-xs" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Type the volume name" />
        <div className="flex justify-end gap-2"><button className="btn" onClick={() => setDel(null)}>Cancel</button><button className="btn bg-bad text-white disabled:opacity-40" disabled={typed !== del.name} onClick={() => { remove.mutate(del.name); setDel(null); }}>Delete volume</button></div></div></div>}
    </div>
  );
}
