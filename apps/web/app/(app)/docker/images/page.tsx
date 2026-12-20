'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { formatSize, shortId } from '@/lib/admin';
import type { ImageInfo } from '@panel/shared';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

export default function Images() {
  const me = useMe(); const can = me.data?.permissions.includes('docker:manage') ?? false; const qc = useQueryClient();
  const list = useQuery({ queryKey: ['docker-images'], queryFn: () => api<ImageInfo[]>('/docker/images'), retry: false });
  const [del, setDel] = useState<ImageInfo | null>(null); const [prune, setPrune] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['docker-images'] });
  const remove = useMutation({ mutationFn: (id: string) => api(`/docker/images/${encodeURIComponent(id)}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Image removed'); refresh(); }, onError: fail });
  const pruneM = useMutation({ mutationFn: () => api<{ removed: number; bytes: number }>('/docker/images/prune', { method: 'POST' }), onSuccess: (r) => { toast.ok(r.removed ? `Removed ${r.removed} unused image${r.removed > 1 ? 's' : ''}, freed ${formatSize(r.bytes)}` : 'Nothing to remove'); refresh(); }, onError: fail });
  const dangling = (list.data ?? []).filter((i) => i.dangling && i.removable);
  return (
    <div>
      <PageHeader title="Images" actions={can && <button className="btn" disabled={!dangling.length || pruneM.isPending} onClick={() => setPrune(true)}>Remove untagged images ({dangling.length})</button>} />
      <p className="mb-4 max-w-2xl text-sm text-mute">Images on this host. An image used by any container, running or stopped, cannot be removed. Images built by pipelines are named <span className="font-mono">panel/ci-…</span>; remove old ones here once nothing uses them.</p>
      {list.error instanceof ApiError && <ErrorBanner>{list.error.message}</ErrorBanner>}
      {list.isLoading ? <Skeleton className="h-32" /> : !list.data?.length ? <EmptyState title="No images" />
        : <div className="card overflow-x-auto"><table className="w-full text-sm"><thead className="border-b border-line text-left text-xs text-mute"><tr><th className="px-4 py-2">Image</th><th className="px-4 py-2">Size</th><th className="px-4 py-2">Created</th><th className="px-4 py-2">Used by</th><th /></tr></thead>
          <tbody className="divide-y divide-line">{list.data.map((i) => (
            <tr key={i.id}><td className="px-4 py-2.5"><div className="font-medium">{i.tags.length ? i.tags.join(', ') : <span className="text-mute">untagged</span>}</div><div className="font-mono text-xs text-mute">{shortId(i.id)}</div></td>
              <td className="px-4 py-2.5">{formatSize(i.size)}</td><td className="px-4 py-2.5 text-xs text-mute">{new Date(i.created * 1000).toLocaleDateString()}</td>
              <td className="px-4 py-2.5 text-xs">{i.usedBy.length ? i.usedBy.join(', ') : <span className="text-mute">no container</span>}</td>
              <td className="px-4 py-2.5 text-right">{can && <button className="btn px-2 text-bad disabled:opacity-40" disabled={!i.removable} title={i.reason} aria-label={`Remove ${i.tags[0] ?? shortId(i.id)}`} onClick={() => setDel(i)}><Trash2 size={13} /></button>}</td></tr>))}</tbody></table></div>}
      <ConfirmDialog open={!!del} danger title={`Remove ${del?.tags[0] ?? shortId(del?.id ?? '')}?`} body="The image is deleted from this host. It will be downloaded or rebuilt if something needs it again." confirmLabel="Remove image" onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del.id); setDel(null); }} />
      <ConfirmDialog open={prune} title="Remove untagged images?" body={`${dangling.length} untagged image${dangling.length === 1 ? '' : 's'} that no container uses will be deleted.`} confirmLabel="Remove" onCancel={() => setPrune(false)} onConfirm={() => { setPrune(false); pruneM.mutate(); }} />
    </div>
  );
}
