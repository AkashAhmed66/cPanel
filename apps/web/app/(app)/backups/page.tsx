'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, DatabaseBackup, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { ITEMS, STATUS_TEXT, STATUS_TONE, ageText, verifyState, type BackupRun, type BackupStatus, type BackupTarget } from '@/lib/backups';
import { formatSize } from '@/lib/admin';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

export default function Backups() {
  const me = useMe(); const can = me.data?.permissions.includes('backups:manage') ?? false; const qc = useQueryClient();
  const status = useQuery({ queryKey: ['backup-status'], queryFn: () => api<BackupStatus>('/backups/status'), refetchInterval: 8000, retry: false });
  const targets = useQuery({ queryKey: ['backup-targets'], queryFn: () => api<BackupTarget[]>('/backups/targets'), retry: false });
  const runs = useQuery({ queryKey: ['backup-runs'], queryFn: () => api<BackupRun[]>('/backups/runs'), refetchInterval: (q) => (q.state.data?.some((r) => r.status === 'running') ? 2000 : 10_000), retry: false });
  const [target, setTarget] = useState(''); const [items, setItems] = useState<string[]>(['panel', 'apps', 'databases', 'dns']); const [verify, setVerify] = useState(true);
  const start = useMutation({
    mutationFn: () => api('/backups/runs', { method: 'POST', json: { targetId: target || targets.data?.[0]?.id, items, verify } }),
    onSuccess: () => { toast.ok('Backup started'); qc.invalidateQueries({ queryKey: ['backup-runs'] }); qc.invalidateQueries({ queryKey: ['backup-status'] }); }, onError: fail,
  });
  const submit = (e: FormEvent) => { e.preventDefault(); start.mutate(); };
  const s = status.data; const name = (id: string) => targets.data?.find((t) => t.id === id)?.name ?? '—';
  return (
    <div className="space-y-5">
      <PageHeader title="Backups" actions={<><Link className="btn" href="/backups/targets">Where backups go</Link><Link className="btn" href="/backups/schedules">Schedules</Link></>} />
      {status.error instanceof ApiError && <ErrorBanner>{status.error.message}</ErrorBanner>}
      {s && <div className="grid gap-3 md:grid-cols-3">
        <div className="card p-4"><div className="text-xs text-mute">Last good backup</div><div className="mt-1 font-medium">{s.lastGood ? ageText(s.lastGood.at) : 'none yet'}</div>{s.lastGood && <div className="text-xs text-mute">{verifyState({ status: s.lastGood.status, verifyOk: s.lastGood.verifyOk, verifiedAt: null }).label}</div>}</div>
        <div className="card p-4"><div className="text-xs text-mute">Automatic backups</div><div className="mt-1 font-medium">{s.scheduled ? `${s.scheduled} schedule${s.scheduled > 1 ? 's' : ''} on` : 'none'}</div>{!s.scheduled && <div className="text-xs text-warn">Nothing runs on its own yet.</div>}</div>
        <div className="card p-4"><div className="text-xs text-mute">Encryption key</div><div className="mt-1 flex items-center gap-1.5 font-mono text-sm"><ShieldCheck size={14} className="text-ok" />{s.keyId}</div><div className="text-xs text-mute">Every backup is encrypted with the panel's master key.</div></div>
      </div>}
      <div role="note" className="flex gap-3 rounded-md border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-warn"><AlertTriangle size={16} className="mt-0.5 shrink-0" /><div><strong className="font-medium">Keep a copy of the master key somewhere else.</strong> Backups cannot be read without it, and it is not stored in them. It is the <span className="font-mono">MASTER_KEY</span> setting of this installation (see your <span className="font-mono">.env</span> or <span className="font-mono">credentials.md</span>); the fingerprint above tells you which key a backup needs.</div></div>
      {can && (targets.data?.length ? <form onSubmit={submit} className="card space-y-3 p-4">
        <div className="flex flex-wrap items-end gap-3"><label className="text-sm font-medium">Back up to<select className="input mt-1 min-w-48" value={target || targets.data[0].id} onChange={(e) => setTarget(e.target.value)}>{targets.data.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={verify} onChange={(e) => setVerify(e.target.checked)} />Check it afterwards by reading it back</label></div>
        <fieldset className="grid gap-2 sm:grid-cols-2">{ITEMS.map((i) => <label key={i.id} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={items.includes(i.id)} onChange={(e) => setItems(e.target.checked ? [...items, i.id] : items.filter((x) => x !== i.id))} /><span><span className="font-medium">{i.label}</span><span className="block text-xs text-mute">{i.hint}</span></span></label>)}</fieldset>
        <button className="btn btn-primary" disabled={start.isPending || !items.length || s?.running}><DatabaseBackup size={14} /> {s?.running ? 'A backup is running…' : 'Back up now'}</button>
      </form> : <EmptyState title="Choose where backups go first" hint="Add a target: a folder on this server, S3-compatible storage or an SFTP server." />)}
      <div>
        <h2 className="mb-2 font-medium">History</h2>
        {runs.isLoading ? <Skeleton className="h-24" /> : !runs.data?.length ? <EmptyState title="No backups yet" /> : <div className="card divide-y divide-line">{runs.data.map((r) => { const v = verifyState(r); return (
          <Link key={r.id} href={`/backups/runs/${r.id}`} className="flex flex-wrap items-center justify-between gap-3 p-4 hover:bg-hover/70">
            <div className="min-w-0"><div className="flex items-center gap-2 font-medium"><span className={`h-2 w-2 rounded-full ${STATUS_TONE[r.status]}`} />{STATUS_TEXT[r.status]}<span className="text-xs font-normal text-mute">{new Date(r.startedAt).toLocaleString()} · {r.trigger === 'schedule' ? 'scheduled' : 'manual'} · {name(r.targetId)}</span></div>
              <div className="mt-0.5 text-xs text-mute">{r.items.length} item{r.items.length === 1 ? '' : 's'}{r.sizeBytes ? ` · ${formatSize(r.sizeBytes)}` : ''}</div>{r.error && r.status !== 'running' && <div className="mt-1 truncate text-xs text-bad">{r.error}</div>}</div>
            <span className={`rounded border px-2 py-0.5 text-xs ${v.tone === 'ok' ? 'border-ok/40 text-ok' : v.tone === 'bad' ? 'border-bad/40 text-bad' : 'border-line text-mute'}`}>{v.label}</span></Link>); })}</div>}
      </div>
    </div>
  );
}
