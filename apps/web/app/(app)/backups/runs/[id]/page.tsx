'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { KIND_LABEL, STATUS_TEXT, STATUS_TONE, restoreWarning, verifyState, type BackupRun, type Preview } from '@/lib/backups';
import { formatSize } from '@/lib/admin';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

export default function BackupRunPage() {
  const { id } = useParams<{ id: string }>(); const me = useMe(); const qc = useQueryClient(); const router = useRouter();
  const manage = me.data?.permissions.includes('backups:manage') ?? false; const restore = me.data?.permissions.includes('backups:restore') ?? false;
  const run = useQuery({ queryKey: ['backup-run', id], queryFn: () => api<BackupRun>(`/backups/runs/${id}`), retry: false, refetchInterval: (q) => (q.state.data?.status === 'running' ? 1500 : false) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['backup-run', id] }); qc.invalidateQueries({ queryKey: ['backup-runs'] }); qc.invalidateQueries({ queryKey: ['backup-status'] }); };
  const verify = useMutation({ mutationFn: () => api<{ ok: boolean; problems: string[] }>(`/backups/runs/${id}/verify`, { method: 'POST' }), onSuccess: (r) => { r.ok ? toast.ok('Every file was read back and matches') : toast.error(`Verification failed: ${r.problems[0]}`); refresh(); }, onError: fail });
  const del = useMutation({ mutationFn: () => api(`/backups/runs/${id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Backup deleted'); refresh(); router.replace('/backups'); }, onError: fail });
  const [sel, setSel] = useState<number | null>(null); const [confirmDel, setConfirmDel] = useState(false);
  if (run.error instanceof ApiError && run.error.status === 404) return <EmptyState title="Backup not found" hint="It may have been removed by retention." />;
  if (!run.data) return <Skeleton className="h-24" />;
  const r = run.data; const v = verifyState(r);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><div className="text-xs text-mute"><Link href="/backups" className="hover:underline">Backups</Link> / {new Date(r.startedAt).toLocaleString()}</div>
          <h1 className="mt-1 flex items-center gap-3 text-xl font-semibold tracking-tight"><span className={`h-2.5 w-2.5 rounded-full ${STATUS_TONE[r.status]}`} />{STATUS_TEXT[r.status]}<span className={`rounded border px-2 py-0.5 text-xs font-normal ${v.tone === 'ok' ? 'border-ok/40 text-ok' : v.tone === 'bad' ? 'border-bad/40 text-bad' : 'border-line text-mute'}`}>{v.label}</span></h1>
          <div className="mt-1 text-sm text-mute">{r.sizeBytes ? formatSize(r.sizeBytes) + ' stored · ' : ''}{r.trigger === 'schedule' ? 'scheduled' : 'started manually'}</div></div>
        {manage && r.status !== 'running' && <div className="flex gap-2"><button className="btn" onClick={() => verify.mutate()} disabled={verify.isPending}><ShieldCheck size={14} /> {verify.isPending ? 'Reading it back…' : 'Verify now'}</button><button className="btn text-bad" onClick={() => setConfirmDel(true)}><Trash2 size={14} /> Delete</button></div>}
      </div>
      {r.error && r.status !== 'running' && <ErrorBanner>{r.error}</ErrorBanner>}
      <div className="card divide-y divide-line">
        {!r.items.length ? <div className="p-4 text-sm text-mute">{r.status === 'running' ? 'Working…' : 'Nothing was selected that exists on this server.'}</div> : r.items.map((it, n) => (
          <div key={n} className="flex flex-wrap items-center justify-between gap-3 p-4"><div className="min-w-0"><div className="flex items-center gap-2 font-medium"><span className={`h-2 w-2 rounded-full ${it.ok ? 'bg-ok' : 'bg-bad'}`} />{it.name}<span className="text-xs font-normal text-mute">{KIND_LABEL[it.kind]}{it.ok ? ` · ${formatSize(it.size)}` : ''}</span></div>{it.error && <div className="mt-1 text-xs text-bad">{it.error}</div>}</div>
            {it.ok && restore && r.status !== 'running' && <button className="btn" onClick={() => setSel(n)}>{it.kind === 'panel' ? 'Details' : 'Preview & restore'}</button>}</div>))}
      </div>
      <div><h2 className="mb-2 font-medium">Log</h2><pre className="max-h-72 overflow-auto rounded-md border border-line bg-bg p-3 text-xs leading-relaxed" aria-label="Backup log">{r.log || 'No output.'}</pre></div>
      {sel !== null && <Restore runId={r.id} n={sel} item={r.items[sel]} onClose={() => { setSel(null); refresh(); }} />}
      <ConfirmDialog open={confirmDel} danger title="Delete this backup?" body="Its files are removed from the storage as well. This cannot be undone." confirmLabel="Delete backup" onCancel={() => setConfirmDel(false)} onConfirm={() => { setConfirmDel(false); del.mutate(); }} />
    </div>
  );
}

function Restore({ runId, n, item, onClose }: { runId: string; n: number; item: BackupRun['items'][number]; onClose(): void }) {
  const p = useQuery({ queryKey: ['backup-preview', runId, n], queryFn: () => api<Preview>(`/backups/runs/${runId}/items/${n}/preview`), retry: false, staleTime: Infinity });
  const [typed, setTyped] = useState(''); const [wipe, setWipe] = useState(true);
  const go = useMutation({ mutationFn: () => api(`/backups/runs/${runId}/items/${n}/restore`, { method: 'POST', json: { confirm: typed, wipe } }), onSuccess: () => { toast.ok(`${item.name} restored`); onClose(); }, onError: fail });
  return (
    <div role="dialog" aria-modal="true" aria-label={`Restore ${item.name}`} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"><div className="card flex max-h-[90vh] w-full max-w-2xl flex-col space-y-3 overflow-auto p-5">
      <h2 className="font-semibold">{item.name}</h2>
      {p.isLoading ? <Skeleton className="h-24" /> : p.error ? <ErrorBanner>{p.error instanceof Error ? p.error.message : 'Could not read the backup'}</ErrorBanner> : p.data && <div className="space-y-2 text-sm">
        <div className="text-mute">{formatSize(p.data.size)} of data{p.data.engine ? ` · ${p.data.engine}` : ''}</div>
        {p.data.entries && <div><div className="mb-1 text-xs font-medium">{p.data.totalEntries} item{p.data.totalEntries === 1 ? '' : 's'}{p.data.truncated ? ' (first 300 shown)' : ''}</div><ul className="max-h-48 overflow-auto rounded border border-line p-2 font-mono text-xs">{p.data.entries.map((e, i) => <li key={i} className="flex justify-between gap-3"><span className="truncate">{e.path}</span><span className="text-mute">{e.type === 'directory' ? 'folder' : formatSize(e.size)}</span></li>)}</ul></div>}
        {p.data.zones && <ul className="rounded border border-line p-2 text-xs">{p.data.zones.map((z) => <li key={z.name} className="flex justify-between"><span className="font-mono">{z.name}</span><span className="text-mute">{z.records} records</span></li>)}</ul>}
        {p.data.note && <p className="text-mute">{p.data.note}</p>}</div>}
      {item.kind !== 'panel' && <>
        <div role="alert" className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">{restoreWarning(item.kind)}</div>
        {item.kind === 'volume' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={wipe} onChange={(e) => setWipe(e.target.checked)} />Empty the volume first (otherwise files are added over what is there)</label>}
        <label className="block text-sm font-medium">Type <span className="font-mono">{item.name}</span> to confirm<input className="input mt-1 font-mono" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Type the name to confirm" /></label></>}
      <div className="flex justify-end gap-2"><button className="btn" onClick={onClose}>Close</button>{item.kind !== 'panel' && <button className="btn bg-bad text-white disabled:opacity-40" disabled={typed !== item.name || go.isPending} onClick={() => go.mutate()}>{go.isPending ? 'Restoring…' : 'Restore'}</button>}</div>
    </div></div>
  );
}
