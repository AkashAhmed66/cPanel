'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Play, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { PipelineEditor } from '@/components/pipeline-editor';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import type { AppView } from '@/lib/apps';
import { RUN_TEXT, RUN_TONE, TRIGGER_TEXT, duration, isActive, shortSha, webhookUrl, type PipelineView, type RunView } from '@/lib/pipelines';
import { toast } from '@/lib/store';

type Tab = 'runs' | 'definition' | 'settings';
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');
const copy = (t: string) => { void navigator.clipboard?.writeText(t); toast.ok('Copied'); };

export default function PipelineDetail() {
  const { id } = useParams<{ id: string }>(); const me = useMe(); const qc = useQueryClient(); const router = useRouter();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false; const manage = can('pipelines:manage'); const run = can('pipelines:run');
  const [tab, setTab] = useState<Tab>('runs');
  const p = useQuery({ queryKey: ['pipeline', id], queryFn: () => api<PipelineView>(`/pipelines/${id}`), retry: false, refetchInterval: 8000 });
  const runs = useQuery({ queryKey: ['pipeline-runs', id], queryFn: () => api<RunView[]>(`/pipelines/${id}/runs`), refetchInterval: (q) => (q.state.data?.some((r) => isActive(r.status)) ? 2000 : 8000), retry: false });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['pipeline', id] }); qc.invalidateQueries({ queryKey: ['pipeline-runs', id] }); qc.invalidateQueries({ queryKey: ['pipelines'] }); };
  const start = useMutation({ mutationFn: () => api<RunView>(`/pipelines/${id}/runs`, { method: 'POST', json: {} }), onSuccess: (r) => { toast.ok(`Run #${r.number} started`); refresh(); router.push(`/pipelines/runs/${r.id}`); }, onError: fail });

  if (p.error instanceof ApiError && p.error.status === 404) return <EmptyState title="Pipeline not found" hint="It may have been deleted." />;
  if (!p.data) return <Skeleton className="h-24" />;
  const d = p.data; const tabs: [Tab, string][] = [['runs', 'Runs'], ['definition', 'Pipeline'], ...(manage ? [['settings', 'Settings'] as [Tab, string]] : [])];
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div><div className="text-xs text-mute"><Link href="/pipelines" className="hover:underline">Pipelines</Link> / {d.name}</div>
          <h1 className="mt-1 text-xl font-semibold tracking-tight">{d.name}{!d.enabled && <span className="ml-2 rounded border border-line px-1.5 text-xs font-normal text-mute">off</span>}</h1>
          <div className="mt-1 text-sm text-mute">{d.gitUrl} · branch {d.gitBranch}</div></div>
        {run && <button className="btn btn-primary" disabled={start.isPending || !d.enabled || !d.valid || d.triggers?.manual === false} onClick={() => start.mutate()}><Play size={14} /> Run now</button>}
      </div>
      {d.warnings.length > 0 && <div className="mb-4"><ErrorBanner>{d.warnings.join('. ')}.</ErrorBanner></div>}
      {!d.valid && <div className="mb-4"><ErrorBanner>The pipeline definition is not valid. Fix it on the Pipeline tab.</ErrorBanner></div>}
      <div role="tablist" className="mb-5 flex gap-1 border-b border-line">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? 'border-accent font-medium text-fg' : 'border-transparent text-mute hover:text-fg'}`}>{l}</button>)}</div>
      {tab === 'runs' && <Runs runs={runs.data} loading={runs.isLoading} />}
      {tab === 'definition' && <Definition d={d} manage={manage} onSaved={refresh} />}
      {tab === 'settings' && manage && <Settings d={d} onChanged={refresh} onDeleted={() => { qc.invalidateQueries({ queryKey: ['pipelines'] }); router.replace('/pipelines'); }} />}
    </div>
  );
}

function Runs({ runs, loading }: { runs?: RunView[]; loading: boolean }) {
  if (loading) return <Skeleton className="h-24" />;
  if (!runs?.length) return <EmptyState title="No runs yet" hint="Push to the repository, or press Run now." />;
  return <div className="card divide-y divide-line">{runs.map((r) => (
    <Link key={r.id} href={`/pipelines/runs/${r.id}`} className="flex flex-wrap items-center justify-between gap-3 p-4 hover:bg-hover/70">
      <div className="min-w-0"><div className="flex items-center gap-2 font-medium"><span className={`h-2 w-2 rounded-full ${RUN_TONE[r.status]}`} />#{r.number}<span className="text-xs font-normal text-mute">{RUN_TEXT[r.status]}</span></div>
        <div className="mt-0.5 truncate text-xs text-mute">{TRIGGER_TEXT[r.trigger]} · {r.ref.replace('refs/heads/', '')}{r.commitSha ? ` · ${shortSha(r.commitSha)}` : ''}{r.commitMessage ? ` · ${r.commitMessage}` : ''}</div>
        {r.status === 'failed' && r.error && <div className="mt-1 truncate text-xs text-bad">{r.error}</div>}</div>
      <div className="text-right text-xs text-mute"><div>{duration(r.startedAt, r.finishedAt)}</div><div>{new Date(r.createdAt).toLocaleString()}</div></div>
    </Link>))}</div>;
}

function Definition({ d, manage, onSaved }: { d: PipelineView; manage: boolean; onSaved(): void }) {
  const [yaml, setYaml] = useState(d.yaml); const [dirty, setDirty] = useState(false);
  useEffect(() => { if (!dirty) setYaml(d.yaml); }, [d.yaml, dirty]);
  const save = useMutation({ mutationFn: () => api(`/pipelines/${d.id}`, { method: 'PATCH', json: { yaml } }), onSuccess: () => { toast.ok('Pipeline saved'); setDirty(false); onSaved(); }, onError: fail });
  return (
    <div className="space-y-3">
      <PipelineEditor value={yaml} onChange={(v) => { setYaml(v); setDirty(true); }} readOnly={!manage} />
      {manage && <div className="flex gap-2"><button className="btn btn-primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save'}</button>{dirty && <button className="btn" onClick={() => { setYaml(d.yaml); setDirty(false); }}>Discard changes</button>}</div>}
    </div>
  );
}

function Settings({ d, onChanged, onDeleted }: { d: PipelineView; onChanged(): void; onDeleted(): void }) {
  const apps = useQuery({ queryKey: ['apps'], queryFn: () => api<AppView[]>('/apps'), retry: false });
  const [f, setF] = useState({ name: d.name, gitUrl: d.gitUrl, gitBranch: d.gitBranch, provider: d.provider, appId: d.appId ?? '', gitToken: '' });
  const [secret, setSecret] = useState({ name: '', value: '' }); const [revealed, setRevealed] = useState<string | null>(null); const [del, setDel] = useState(false);
  const save = useMutation({ mutationFn: () => api(`/pipelines/${d.id}`, { method: 'PATCH', json: { name: f.name, gitUrl: f.gitUrl, gitBranch: f.gitBranch, provider: f.provider, appId: f.appId || null, ...(f.gitToken ? { gitToken: f.gitToken } : {}) } }), onSuccess: () => { toast.ok('Saved'); setF({ ...f, gitToken: '' }); onChanged(); }, onError: fail });
  const toggle = useMutation({ mutationFn: (enabled: boolean) => api(`/pipelines/${d.id}`, { method: 'PATCH', json: { enabled } }), onSuccess: onChanged, onError: fail });
  const dropToken = useMutation({ mutationFn: () => api(`/pipelines/${d.id}`, { method: 'PATCH', json: { gitToken: null } }), onSuccess: () => { toast.ok('Token removed'); onChanged(); }, onError: fail });
  const putSecret = useMutation({ mutationFn: () => api(`/pipelines/${d.id}/secrets/${encodeURIComponent(secret.name)}`, { method: 'PUT', json: { value: secret.value } }), onSuccess: () => { toast.ok('Secret saved'); setSecret({ name: '', value: '' }); onChanged(); }, onError: fail });
  const delSecret = useMutation({ mutationFn: (n: string) => api(`/pipelines/${d.id}/secrets/${encodeURIComponent(n)}`, { method: 'DELETE' }), onSuccess: onChanged, onError: fail });
  const rotate = useMutation({ mutationFn: () => api<{ webhookSecret: string }>(`/pipelines/${d.id}/webhook/rotate`, { method: 'POST' }), onSuccess: (r) => { setRevealed(r.webhookSecret); toast.ok('New webhook secret created'); }, onError: fail });
  const clearCache = useMutation({ mutationFn: () => api<{ cleared: number }>(`/pipelines/${d.id}/cache`, { method: 'DELETE' }), onSuccess: (r) => toast.ok(r.cleared ? 'Build caches cleared' : 'This pipeline has no caches'), onError: fail });
  const remove = useMutation({ mutationFn: () => api(`/pipelines/${d.id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Pipeline deleted'); onDeleted(); }, onError: fail });
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(); };
  return (
    <div className="max-w-3xl space-y-5">
      <form onSubmit={submit} className="card space-y-4 p-5">
        <h2 className="font-medium">Repository and deployment</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium">Name<input className="input mt-1" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="block text-sm font-medium">Git host<select className="input mt-1" value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value as typeof f.provider })}><option value="github">GitHub</option><option value="gitlab">GitLab</option><option value="generic">Other / custom</option></select></label>
          <label className="block text-sm font-medium sm:col-span-2">Clone URL<input className="input mt-1 font-mono" value={f.gitUrl} onChange={(e) => setF({ ...f, gitUrl: e.target.value })} /></label>
          <label className="block text-sm font-medium">Default branch<input className="input mt-1 font-mono" value={f.gitBranch} onChange={(e) => setF({ ...f, gitBranch: e.target.value })} /></label>
          <label className="block text-sm font-medium">Deploy to application<select className="input mt-1" value={f.appId} onChange={(e) => setF({ ...f, appId: e.target.value })}><option value="">None</option>{(apps.data ?? []).filter((a) => a.sourceType !== 'compose').map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <label className="block text-sm font-medium sm:col-span-2">Access token {d.hasToken && <span className="font-normal text-mute">(one is saved)</span>}<input className="input mt-1" type="password" autoComplete="off" placeholder={d.hasToken ? 'Enter a new token to replace it' : 'Only needed for private repositories'} value={f.gitToken} onChange={(e) => setF({ ...f, gitToken: e.target.value })} /></label>
        </div>
        <div className="flex flex-wrap gap-2"><button className="btn btn-primary" disabled={save.isPending}>Save</button>{d.hasToken && <button type="button" className="btn" onClick={() => dropToken.mutate()}>Remove saved token</button>}
          <button type="button" className="btn" onClick={() => toggle.mutate(!d.enabled)}>{d.enabled ? 'Turn pipeline off' : 'Turn pipeline on'}</button></div>
      </form>

      <div className="card space-y-3 p-5">
        <h2 className="font-medium">Secrets</h2>
        <p className="text-xs text-mute">Available to a step only when it lists the name under “Secrets to expose”. Values are stored encrypted, hidden in logs and cannot be read back. A step can still print or send a secret it is given, so only give them to steps you trust.</p>
        {d.secrets.length > 0 && <ul className="divide-y divide-line rounded border border-line">{d.secrets.map((s) => <li key={s.name} className="flex items-center justify-between px-3 py-2 text-sm"><span className="font-mono">{s.name}</span><button className="btn px-2 text-bad" aria-label={`Delete ${s.name}`} onClick={() => delSecret.mutate(s.name)}><Trash2 size={13} /></button></li>)}</ul>}
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); putSecret.mutate(); }}>
          <label className="text-xs font-medium">Name<input className="input mt-1 font-mono" required pattern="[A-Za-z_][A-Za-z0-9_]*" placeholder="NPM_TOKEN" value={secret.name} onChange={(e) => setSecret({ ...secret, name: e.target.value })} /></label>
          <label className="min-w-48 flex-1 text-xs font-medium">Value<input className="input mt-1" type="password" required autoComplete="off" value={secret.value} onChange={(e) => setSecret({ ...secret, value: e.target.value })} /></label>
          <button className="btn" disabled={putSecret.isPending}>Save secret</button></form>
      </div>

      <div className="card space-y-3 p-5">
        <h2 className="font-medium">Webhook</h2>
        <div className="flex items-center gap-2"><code className="flex-1 break-all rounded bg-bg px-2 py-1 text-xs">{webhookUrl(origin, d.webhookPath)}</code><button className="btn px-2" aria-label="Copy URL" onClick={() => copy(webhookUrl(origin, d.webhookPath))}><Copy size={12} /></button></div>
        {revealed && <div role="alert" className="rounded-md border border-ok/40 bg-ok/10 p-3 text-xs"><div className="font-medium">New secret (shown once)</div><div className="mt-1 flex items-center gap-2"><code className="break-all">{revealed}</code><button className="btn px-2" aria-label="Copy secret" onClick={() => copy(revealed)}><Copy size={12} /></button></div></div>}
        <button className="btn" onClick={() => rotate.mutate()} disabled={rotate.isPending}>Create a new secret</button>
        <p className="text-xs text-mute">Creating a new secret stops the old one working at once; update it in your Git host.</p>
      </div>

      <div className="card flex flex-wrap items-center justify-between gap-3 p-5"><div><h2 className="font-medium">Build caches</h2><p className="text-xs text-mute">Dependency caches kept between runs. Clear them if a build behaves oddly.</p></div><button className="btn" onClick={() => clearCache.mutate()}>Clear caches</button></div>
      <div className="card border-bad/40 p-5"><h2 className="font-medium">Delete pipeline</h2><p className="mt-1 text-sm text-mute">Removes the pipeline, its run history and secrets. Deployed applications are not touched.</p><button className="btn mt-3 text-bad" onClick={() => setDel(true)}><Trash2 size={14} /> Delete</button></div>
      <ConfirmDialog open={del} danger title={`Delete ${d.name}?`} body="Run history and secrets are deleted. This cannot be undone." confirmLabel="Delete pipeline" onCancel={() => setDel(false)} onConfirm={() => { setDel(false); remove.mutate(); }} />
    </div>
  );
}
