'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { formatBytes } from '@/lib/databases';
import type { MailStatus, QueueRow } from '@/lib/mail';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');
const when = (s: string | null) => (s ? new Date(s).toLocaleString() : '—');

export default function MailQueue() {
  const me = useMe(); const can = me.data?.permissions.includes('mail:manage') ?? false; const qc = useQueryClient(); const [del, setDel] = useState<QueueRow | null>(null);
  const status = useQuery({ queryKey: ['mail-status'], queryFn: () => api<MailStatus>('/mail/status'), retry: false });
  const running = status.data?.installed && status.data.status === 'running';
  const q = useQuery({ queryKey: ['mail-queue'], enabled: !!running, queryFn: () => api<QueueRow[]>('/mail/queue'), refetchInterval: 5000, retry: false });
  const refresh = () => qc.invalidateQueries({ queryKey: ['mail-queue'] });
  const retry = useMutation({ mutationFn: (id: string) => api(`/mail/queue/${encodeURIComponent(id)}/retry`, { method: 'POST' }), onSuccess: () => { toast.ok('Retrying now'); refresh(); }, onError: fail });
  const remove = useMutation({ mutationFn: (id: string) => api(`/mail/queue/${encodeURIComponent(id)}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Message removed from the queue'); refresh(); }, onError: fail });
  if (status.data && !status.data.installed) return <div><PageHeader title="Mail queue" /><EmptyState title="The mail server is not installed" hint="Install it from the Email overview first." /></div>;
  if (status.data?.installed && !running) return <div><PageHeader title="Mail queue" /><ErrorBanner>The mail server is {status.data.status}.</ErrorBanner></div>;
  return (
    <div>
      <PageHeader title="Mail queue" />
      <p className="mb-4 max-w-2xl text-sm text-mute">Messages waiting to be delivered to other servers. A message leaves the queue when it is delivered, or when it keeps failing and a failure notice is sent to the sender. If a message is being delivered right now it cannot be removed; try again in a moment.</p>
      {q.error instanceof ApiError && <ErrorBanner>{q.error.message}</ErrorBanner>}
      {q.isLoading ? <Skeleton className="h-24" /> : !q.data?.length ? <EmptyState title="The queue is empty" hint="Everything has been delivered." />
        : <div className="card divide-y divide-line">{q.data.map((m) => (
          <div key={m.id} className="flex flex-wrap items-start justify-between gap-3 p-4 text-sm">
            <div className="min-w-0"><div className="font-medium">From {m.from || '(empty sender)'} <span className="text-xs font-normal text-mute">{formatBytes(m.size)}</span></div>
              <ul className="mt-1 space-y-0.5 text-xs">{m.recipients.map((r) => <li key={r.address}>{r.address} <span className="text-mute">· {r.status.toLowerCase()}</span></li>)}</ul>
              <div className="mt-1 text-xs text-mute">Received {when(m.createdAt)} · next attempt {when(m.nextRetry)}</div></div>
            {can && <div className="flex gap-2"><button className="btn" onClick={() => retry.mutate(m.id)}><RefreshCw size={14} /> Retry now</button><button className="btn text-bad" aria-label="Remove from queue" onClick={() => setDel(m)}><Trash2 size={14} /></button></div>}
          </div>))}</div>}
      <ConfirmDialog open={!!del} danger title="Remove this message from the queue?" body="It will not be delivered and no failure notice is sent." confirmLabel="Remove" onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del.id); setDel(null); }} />
    </div>
  );
}
