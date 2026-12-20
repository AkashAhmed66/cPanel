'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { TARGET_LABEL, type BackupTarget } from '@/lib/backups';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');
const blank = { name: '', kind: 'local', subdir: 'backups', endpoint: '', region: 'us-east-1', bucket: '', accessKeyId: '', secretAccessKey: '', prefix: '', forcePathStyle: false, host: '', port: '22', username: '', password: '', privateKey: '', remotePath: '/backups', hostFingerprint: '' };

export default function Targets() {
  const me = useMe(); const can = me.data?.permissions.includes('backups:manage') ?? false; const qc = useQueryClient();
  const list = useQuery({ queryKey: ['backup-targets'], queryFn: () => api<BackupTarget[]>('/backups/targets'), retry: false });
  const [f, setF] = useState(blank); const [error, setError] = useState(''); const [result, setResult] = useState(''); const [del, setDel] = useState<BackupTarget | null>(null);
  const config = () => f.kind === 'local' ? { kind: 'local', subdir: f.subdir }
    : f.kind === 's3' ? { kind: 's3', ...(f.endpoint ? { endpoint: f.endpoint } : {}), region: f.region, bucket: f.bucket, accessKeyId: f.accessKeyId, secretAccessKey: f.secretAccessKey, prefix: f.prefix, forcePathStyle: f.forcePathStyle }
      : { kind: 'sftp', host: f.host, port: Number(f.port) || 22, username: f.username, ...(f.password ? { password: f.password } : {}), ...(f.privateKey ? { privateKey: f.privateKey } : {}), remotePath: f.remotePath, ...(f.hostFingerprint ? { hostFingerprint: f.hostFingerprint } : {}) };
  const probe = useMutation({ mutationFn: () => api<{ ok: boolean; detail?: string; error?: string; fingerprint?: string }>('/backups/targets/probe', { method: 'POST', json: { config: config() } }), onSuccess: (r) => { setError(''); setResult(r.ok ? `Works: ${r.detail}${r.fingerprint ? ` · server key ${r.fingerprint} will be pinned when you save` : ''}` : ''); if (!r.ok) setError(r.error ?? 'Could not reach it'); }, onError: (e) => setError(e instanceof Error ? e.message : 'Failed') });
  const create = useMutation({ mutationFn: () => api('/backups/targets', { method: 'POST', json: { name: f.name, config: config() } }), onSuccess: () => { toast.ok('Target saved'); setF(blank); setResult(''); qc.invalidateQueries({ queryKey: ['backup-targets'] }); }, onError: (e) => { setResult(''); setError(e instanceof Error ? e.message : 'Could not save'); } });
  const remove = useMutation({ mutationFn: (id: string) => api(`/backups/targets/${id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Target removed'); qc.invalidateQueries({ queryKey: ['backup-targets'] }); }, onError: fail });
  const retest = useMutation({ mutationFn: (id: string) => api<{ ok: boolean; detail?: string; error?: string }>(`/backups/targets/${id}/test`, { method: 'POST' }), onSuccess: (r) => (r.ok ? toast.ok(r.detail ?? 'Works') : toast.error(r.error ?? 'Failed')), onError: fail });
  const set = (k: keyof typeof blank, v: string | boolean) => setF({ ...f, [k]: v });
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); create.mutate(); };
  const L = ({ label, children }: { label: string; children: React.ReactNode }) => <label className="block text-sm font-medium">{label}<div className="mt-1">{children}</div></label>;
  return (
    <div className="max-w-4xl space-y-5">
      <PageHeader title="Backup targets" actions={<Link className="btn" href="/backups">Back to backups</Link>} />
      <p className="max-w-2xl text-sm text-mute">Where backups are stored. A folder on this server is quick but does not survive losing the server: keep at least one copy somewhere else.</p>
      {list.error instanceof ApiError && <ErrorBanner>{list.error.message}</ErrorBanner>}
      {list.isLoading ? <Skeleton className="h-20" /> : list.data?.length ? <div className="card divide-y divide-line">{list.data.map((t) => (
        <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 p-4"><div><div className="font-medium">{t.name}</div><div className="text-xs text-mute">{TARGET_LABEL[t.kind]} · {t.kind === 'local' ? String(t.config.subdir) : t.kind === 's3' ? `${String(t.config.bucket)}${t.config.endpoint ? ` @ ${String(t.config.endpoint)}` : ''}` : `${String(t.config.username)}@${String(t.config.host)}:${String(t.config.remotePath)}`}{t.kind === 'sftp' && t.config.hostFingerprint ? ' · host key pinned' : ''}</div></div>
          {can && <div className="flex gap-2"><button className="btn" onClick={() => retest.mutate(t.id)}>Test</button><button className="btn px-2 text-bad" aria-label={`Remove ${t.name}`} onClick={() => setDel(t)}><Trash2 size={13} /></button></div>}</div>))}</div> : <EmptyState title="No targets yet" />}
      {can && <form onSubmit={submit} className="card space-y-3 p-5"><h2 className="font-medium">Add a target</h2>
        <div className="grid gap-3 sm:grid-cols-2"><L label="Name"><input className="input" required maxLength={60} value={f.name} onChange={(e) => set('name', e.target.value)} /></L>
          <L label="Type"><select className="input" value={f.kind} onChange={(e) => { set('kind', e.target.value); setResult(''); setError(''); }}><option value="local">Folder on this server</option><option value="s3">S3-compatible storage</option><option value="sftp">SFTP server</option></select></L></div>
        {f.kind === 'local' && <L label="Folder name"><input className="input font-mono" required pattern="[a-z0-9][a-z0-9._-]*" value={f.subdir} onChange={(e) => set('subdir', e.target.value)} /></L>}
        {f.kind === 's3' && <div className="grid gap-3 sm:grid-cols-2"><L label="Bucket"><input className="input font-mono" required value={f.bucket} onChange={(e) => set('bucket', e.target.value)} /></L><L label="Folder in the bucket (optional)"><input className="input font-mono" value={f.prefix} onChange={(e) => set('prefix', e.target.value)} /></L>
          <L label="Access key ID"><input className="input font-mono" required autoComplete="off" value={f.accessKeyId} onChange={(e) => set('accessKeyId', e.target.value)} /></L><L label="Secret access key"><input className="input" type="password" required autoComplete="off" value={f.secretAccessKey} onChange={(e) => set('secretAccessKey', e.target.value)} /></L>
          <L label="Endpoint (leave empty for Amazon S3)"><input className="input font-mono" placeholder="https://s3.example.com" value={f.endpoint} onChange={(e) => set('endpoint', e.target.value)} /></L><L label="Region"><input className="input" value={f.region} onChange={(e) => set('region', e.target.value)} /></L>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.forcePathStyle} onChange={(e) => set('forcePathStyle', e.target.checked)} />Path-style addressing (MinIO and many self-hosted services)</label></div>}
        {f.kind === 'sftp' && <div className="grid gap-3 sm:grid-cols-2"><L label="Host"><input className="input font-mono" required value={f.host} onChange={(e) => set('host', e.target.value)} /></L><L label="Port"><input className="input" type="number" value={f.port} onChange={(e) => set('port', e.target.value)} /></L>
          <L label="User name"><input className="input" required autoComplete="off" value={f.username} onChange={(e) => set('username', e.target.value)} /></L><L label="Folder on the server"><input className="input font-mono" required value={f.remotePath} onChange={(e) => set('remotePath', e.target.value)} /></L>
          <L label="Password"><input className="input" type="password" autoComplete="off" value={f.password} onChange={(e) => set('password', e.target.value)} /></L><L label="or private key"><textarea className="input h-16 font-mono text-xs" value={f.privateKey} onChange={(e) => set('privateKey', e.target.value)} /></L>
          <div className="sm:col-span-2"><L label="Server key fingerprint (optional)"><input className="input font-mono" placeholder="SHA256:…" value={f.hostFingerprint} onChange={(e) => set('hostFingerprint', e.target.value)} /></L><p className="mt-1 text-xs text-mute">Leave it empty to trust the server's key the first time and pin it; later connections to a different key are refused.</p></div></div>}
        {result && <div role="status" className="rounded-md border border-ok/40 bg-ok/10 px-3 py-2 text-xs text-ok">{result}</div>}{error && <ErrorBanner>{error}</ErrorBanner>}
        <div className="flex gap-2"><button type="button" className="btn" disabled={probe.isPending} onClick={() => { setError(''); probe.mutate(); }}>{probe.isPending ? 'Testing…' : 'Test connection'}</button><button className="btn btn-primary" disabled={create.isPending}>Save target</button></div></form>}
      <ConfirmDialog open={!!del} danger title={`Remove ${del?.name}?`} body="Only the setting is removed, and only if it holds no backups." confirmLabel="Remove" onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del.id); setDel(null); }} />
    </div>
  );
}
