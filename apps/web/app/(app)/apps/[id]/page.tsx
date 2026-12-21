'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Play, RefreshCw, RotateCcw, Rocket, Square, Trash2, Upload } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { appTone, isActive, liveUrl, SOURCE_LABEL, type AppView, type ComposeCheck, type DeploymentView, type EnvItem, type ServiceView } from '@/lib/apps';
import { toast } from '@/lib/store';

type Tab = 'overview' | 'deployments' | 'logs' | 'env' | 'settings';
const TABS: [Tab, string][] = [['overview', 'Overview'], ['deployments', 'Deployments'], ['logs', 'Logs'], ['env', 'Environment'], ['settings', 'Settings']];
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');
const when = (s: string) => new Date(s).toLocaleString();

function Badge({ status }: { status: string }) {
  return <span className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-xs capitalize"><span className={`h-1.5 w-1.5 rounded-full ${appTone(status)}`} />{status}</span>;
}

/** Streams a deployment's build log by polling with an offset while the deployment is active. */
function BuildLog({ id, active }: { id: string; active: boolean }) {
  const [text, setText] = useState(''); const offset = useRef(0); const box = useRef<HTMLPreElement>(null);
  useEffect(() => { setText(''); offset.current = 0; }, [id]);
  useQuery({
    queryKey: ['dlog', id, active], refetchInterval: active ? 1500 : false, staleTime: 0,
    queryFn: async () => {
      const d = await api<{ log: string }>(`/deployments/${id}?offset=${offset.current}`);
      if (d.log) { offset.current += d.log.length; setText((t) => t + d.log); }
      return d.log.length;
    },
  });
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [text]);
  return <pre ref={box} className="max-h-96 overflow-auto rounded-md border border-line bg-bg p-3 text-xs leading-relaxed" aria-label="Deployment log">{text || (active ? 'Waiting for output…' : 'No log output.')}</pre>;
}

export default function AppDetail() {
  const { id } = useParams<{ id: string }>(); const router = useRouter(); const qc = useQueryClient(); const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const [tab, setTab] = useState<Tab>('overview'); const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => { const p = new URLSearchParams(window.location.search); const t = TABS.find(([k]) => k === p.get('tab')); if (t) setTab(t[0]); if (p.get('dep')) setSelected(p.get('dep')); }, []); // links from the deployment history open the log directly
  const [confirmDelete, setConfirmDelete] = useState(false); const [wipeVolumes, setWipeVolumes] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const app = useQuery({ queryKey: ['app', id], queryFn: () => api<AppView>(`/apps/${id}`), refetchInterval: (q) => (q.state.data && isActive(q.state.data.status) ? 1500 : 5000), retry: false });
  const deps = useQuery({ queryKey: ['deps', id], queryFn: () => api<DeploymentView[]>(`/apps/${id}/deployments`), refetchInterval: app.data && isActive(app.data.status) ? 1500 : 6000 });
  const services = useQuery({ queryKey: ['services', id], enabled: app.data?.sourceType === 'compose' && !!app.data.live, queryFn: () => api<ServiceView[]>(`/apps/${id}/services`), refetchInterval: 5000, retry: false });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['app', id] }); qc.invalidateQueries({ queryKey: ['deps', id] }); qc.invalidateQueries({ queryKey: ['apps'] }); };

  const deploy = useMutation({ mutationFn: (file?: File) => file ? api<DeploymentView>(`/apps/${id}/deploy/upload`, { method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' } }) : api<DeploymentView>(`/apps/${id}/deploy`, { method: 'POST' }),
    onSuccess: (d) => { toast.ok(`Deployment #${d.number} started`); setSelected(d.id); setTab('deployments'); refresh(); }, onError: fail });
  const life = useMutation({ mutationFn: (a: 'start' | 'stop' | 'restart') => api(`/apps/${id}/${a}`, { method: 'POST' }), onSuccess: (_d, a) => { toast.ok(`Application ${a} requested`); refresh(); }, onError: fail });
  const rollback = useMutation({ mutationFn: (deploymentId: string) => api<DeploymentView>(`/apps/${id}/rollback`, { method: 'POST', json: { deploymentId } }), onSuccess: (d) => { toast.ok(`Rolling back (deployment #${d.number})`); setSelected(d.id); refresh(); }, onError: fail });
  const del = useMutation({ mutationFn: () => api(`/apps/${id}${wipeVolumes ? '?volumes=true' : ''}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Application deleted'); qc.invalidateQueries({ queryKey: ['apps'] }); router.replace('/apps'); }, onError: fail });

  if (app.error instanceof ApiError && app.error.status === 404) return <EmptyState title="Application not found" hint="It may have been deleted." />;
  if (!app.data) return <Skeleton className="h-24" />;
  const a = app.data; const url = liveUrl(a, window.location.hostname); const busy = isActive(a.status);
  const sel = selected ?? deps.data?.[0]?.id ?? null; const selDep = deps.data?.find((d) => d.id === sel);

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-xs text-mute"><Link href="/apps" className="hover:underline">Applications</Link> / {a.name}</div>
          <h1 className="mt-1 flex items-center gap-3 text-xl font-semibold tracking-tight">{a.name} <Badge status={a.status} /></h1>
          <div className="mt-1 text-sm text-mute">{SOURCE_LABEL[a.sourceType]} · {a.image ?? a.gitUrl ?? 'uploaded archive'}</div>
        </div>
        <div className="flex flex-wrap gap-2">
          {url && <a className="btn" href={url} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Open</a>}
          {can('apps:deploy') && <>
            {a.sourceType === 'upload'
              ? <><input ref={fileRef} type="file" hidden accept=".zip,.tar,.gz,.tgz" onChange={(e) => { const f = e.target.files?.[0]; if (f) deploy.mutate(f); e.target.value = ''; }} />
                <button className="btn btn-primary" disabled={busy || deploy.isPending} onClick={() => fileRef.current?.click()}><Upload size={14} /> Upload & deploy</button></>
              : <button className="btn btn-primary" disabled={busy || deploy.isPending} onClick={() => deploy.mutate(undefined)}><Rocket size={14} /> {a.live ? 'Redeploy' : 'Deploy'}</button>}
            {a.live && (a.status === 'stopped' ? <button className="btn" disabled={busy} onClick={() => life.mutate('start')}><Play size={14} /> Start</button>
              : <><button className="btn" disabled={busy} onClick={() => life.mutate('restart')}><RefreshCw size={14} /> Restart</button><button className="btn" disabled={busy} onClick={() => life.mutate('stop')}><Square size={14} /> Stop</button></>)}
          </>}
          {can('apps:manage') && <button className="btn btn-danger" disabled={busy} onClick={() => setConfirmDelete(true)}><Trash2 size={14} /> Delete</button>}
        </div>
      </div>

      <div role="tablist" className="mb-5 flex gap-1 border-b border-line">
        {TABS.map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? 'border-accent font-medium text-fg' : 'border-transparent text-mute hover:text-fg'}`}>{label}</button>)}
      </div>

      {tab === 'overview' && <div className="grid gap-4 md:grid-cols-2">
        <div className="card space-y-2 p-5 text-sm">
          <h2 className="font-medium">Runtime</h2>
          <Row k="Status"><Badge status={a.status} /></Row>
          <Row k="Live deployment">{a.live ? `#${a.live.number}` : '—'}</Row>
          <Row k="Address">{url ? <a className="text-accent hover:underline" href={url} target="_blank" rel="noreferrer">{url}</a> : '—'}</Row>
          <Row k={a.sourceType === 'compose' ? 'Stack' : 'Container'}>{a.live?.containerName ?? '—'}</Row>
        </div>
        {a.sourceType === 'compose' ? <div className="card p-5 text-sm">
          <h2 className="mb-2 font-medium">Services</h2>
          {!services.data?.length ? <div className="text-mute">{a.live ? 'Loading…' : 'Deploy the stack to see its services.'}</div> : <div className="divide-y divide-line">{services.data.map((s) => (
            <div key={s.service} className="flex items-center justify-between gap-3 py-1.5"><span className="flex items-center gap-2 font-medium"><span className={`h-2 w-2 rounded-full ${s.state === 'running' ? 'bg-ok' : s.state === 'exited' && s.exitCode === 0 ? 'bg-mute' : 'bg-bad'}`} />{s.service}</span>
              <span className="text-xs text-mute">{s.state}{s.health ? ` · ${s.health}` : ''}{s.ports.length ? ` · ${s.ports.map((p) => `${p.public}→${p.private}`).join(', ')}` : ''}</span></div>))}</div>}
          <Row k="Restart policy">per service in the file</Row>
        </div> : <div className="card space-y-2 p-5 text-sm">
          <h2 className="font-medium">Configuration</h2>
          <Row k="Container port">{a.port ?? 'auto-detect'}</Row><Row k="Host port">{a.hostPort ?? 'random'}</Row>
          <Row k="Memory">{a.memoryMb ? `${a.memoryMb} MB` : 'unlimited'}</Row><Row k="CPU">{a.cpus ?? 'unlimited'}</Row><Row k="Restart policy">{a.restart}</Row>
          {a.sourceType === 'git' && <Row k="Branch">{a.gitBranch ?? 'default'}</Row>}
        </div>}
        {deps.data?.[0] && <div className="card p-5 md:col-span-2"><h2 className="mb-2 text-sm font-medium">Latest deployment #{deps.data[0].number} <Badge status={deps.data[0].status} /></h2>
          {deps.data[0].error && <div className="mb-2 text-sm text-bad">{deps.data[0].error}</div>}<BuildLog id={deps.data[0].id} active={isActive(deps.data[0].status)} /></div>}
      </div>}

      {tab === 'deployments' && (!deps.data?.length ? <EmptyState title="No deployments yet" hint="Deploy the application to see its history here." /> :
        <div className="grid gap-4 lg:grid-cols-[22rem_1fr]">
          <div className="card divide-y divide-line self-start">
            {deps.data.map((d) => (
              <button key={d.id} onClick={() => setSelected(d.id)} className={`block w-full p-3 text-left hover:bg-line/40 ${sel === d.id ? 'bg-line/50' : ''}`}>
                <div className="flex items-center justify-between"><span className="font-medium">#{d.number}{d.trigger === 'rollback' ? ' · rollback' : ''}</span><Badge status={d.status} /></div>
                <div className="mt-0.5 truncate text-xs text-mute">{d.commit ? `${d.commit.slice(0, 8)}${d.commitSubject ? ' ' + d.commitSubject : ''}` : d.imageRef ?? 'pending'} · {when(d.createdAt)}</div>
              </button>))}
          </div>
          {selDep && <div className="space-y-3">
            <div className="flex items-center justify-between"><h2 className="font-medium">Deployment #{selDep.number}</h2>
              {can('apps:deploy') && selDep.status === 'superseded' && <button className="btn" disabled={busy || rollback.isPending} onClick={() => rollback.mutate(selDep.id)}><RotateCcw size={14} /> Roll back to this</button>}</div>
            {selDep.error && <ErrorBanner>{selDep.error}</ErrorBanner>}
            <BuildLog id={selDep.id} active={isActive(selDep.status)} />
          </div>}
        </div>)}

      {tab === 'logs' && <RuntimeLogs id={id} running={a.status === 'running'} hasLive={!!a.live} services={a.sourceType === 'compose' ? (services.data ?? []).map((s) => s.service) : []} />}
      {tab === 'env' && <EnvTab id={id} canEdit={can('apps:manage')} compose={a.sourceType === 'compose'} />}
      {tab === 'settings' && <SettingsTab app={a} canEdit={can('apps:manage')} onSaved={refresh} />}

      <ConfirmDialog open={confirmDelete} danger title={`Delete ${a.name}?`} body={<div className="space-y-3"><p>This removes the application, its deployment history and its containers. This cannot be undone.</p>{a.sourceType === 'compose' && <label className="flex items-start gap-2 text-fg"><input type="checkbox" className="mt-1" checked={wipeVolumes} onChange={(e) => setWipeVolumes(e.target.checked)} /><span>Also delete the stack&apos;s data volumes <span className="block text-xs text-mute">Databases and uploaded files will be lost. Leave unchecked to keep the data.</span></span></label>}</div>} confirmLabel="Delete application"
        onCancel={() => setConfirmDelete(false)} onConfirm={() => { setConfirmDelete(false); del.mutate(); }} />
    </div>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) { return <div className="flex justify-between gap-4"><span className="text-mute">{k}</span><span className="text-right">{children}</span></div>; }

function RuntimeLogs({ id, running, hasLive, services }: { id: string; running: boolean; hasLive: boolean; services: string[] }) {
  const [svc, setSvc] = useState('');
  const logs = useQuery({ queryKey: ['rtlogs', id, svc], enabled: hasLive, refetchInterval: running ? 3000 : false, queryFn: () => api<string>(`/apps/${id}/logs?tail=300${svc ? `&service=${encodeURIComponent(svc)}` : ''}`), retry: false });
  if (!hasLive) return <EmptyState title="No running deployment" hint="Runtime logs appear once the application has been deployed." />;
  return <div className="space-y-3">{services.length > 0 && <label className="text-sm">Service <select className="input ml-2 w-auto" value={svc} onChange={(e) => setSvc(e.target.value)}><option value="">All services</option>{services.map((s) => <option key={s}>{s}</option>)}</select></label>}<pre className="max-h-[32rem] overflow-auto rounded-md border border-line bg-bg p-3 text-xs leading-relaxed" aria-label="Runtime log">{logs.isLoading ? 'Loading…' : logs.error ? 'Could not load logs.' : logs.data || 'No log output.'}</pre></div>;
}

function EnvTab({ id, canEdit, compose }: { id: string; canEdit: boolean; compose: boolean }) {
  const qc = useQueryClient(); const [key, setKey] = useState(''); const [value, setValue] = useState(''); const [secret, setSecret] = useState(true);
  const env = useQuery({ queryKey: ['env', id], queryFn: () => api<EnvItem[]>(`/apps/${id}/env`) });
  const save = useMutation({ mutationFn: () => api(`/apps/${id}/env`, { method: 'PUT', json: { key: key.trim(), value, secret } }), onSuccess: () => { setKey(''); setValue(''); toast.ok('Saved. Redeploy to apply.'); qc.invalidateQueries({ queryKey: ['env', id] }); }, onError: fail });
  const del = useMutation({ mutationFn: (k: string) => api(`/apps/${id}/env/${encodeURIComponent(k)}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['env', id] }), onError: fail });
  return (
    <div className="space-y-4">
      <p className="text-sm text-mute">Variables are encrypted at rest and applied the next time you deploy. Secret values are never shown again.{compose && ' In a compose app they are available to the file as ${NAME} (for example ${DB_PASSWORD}).'}</p>
      {canEdit && <form className="card flex flex-wrap items-end gap-3 p-4" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <label className="text-sm font-medium">Name<input className="input mt-1 w-48 font-mono" required placeholder="DATABASE_URL" value={key} onChange={(e) => setKey(e.target.value)} /></label>
        <label className="min-w-48 flex-1 text-sm font-medium">Value<input className="input mt-1 font-mono" required type={secret ? 'password' : 'text'} autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} /></label>
        <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={secret} onChange={(e) => setSecret(e.target.checked)} /> Secret</label>
        <button className="btn btn-primary" disabled={save.isPending}>Save</button>
      </form>}
      {!env.data?.length ? <EmptyState title="No environment variables" /> :
        <div className="card divide-y divide-line">{env.data.map((v) => (
          <div key={v.key} className="flex items-center justify-between gap-3 p-3 text-sm"><span className="font-mono font-medium">{v.key}</span>
            <span className="min-w-0 flex-1 truncate text-right font-mono text-mute">{v.secret ? '••••••••' : v.value}</span>
            {canEdit && <button className="btn" aria-label={`Delete ${v.key}`} onClick={() => del.mutate(v.key)}><Trash2 size={14} /></button>}</div>))}</div>}
    </div>
  );
}

function SettingsTab({ app, canEdit, onSaved }: { app: AppView; canEdit: boolean; onSaved(): void }) {
  const init = { routeService: app.routeService ?? '', port: app.port?.toString() ?? '', hostPort: app.hostPort?.toString() ?? '', memoryMb: app.memoryMb?.toString() ?? '', cpus: app.cpus?.toString() ?? '', restart: app.restart, image: app.image ?? '', gitBranch: app.gitBranch ?? '', gitToken: '' };
  const [f, setF] = useState(init); const set = (k: keyof typeof init) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const n = (v: string) => (v.trim() === '' ? null : Number(v));
  const save = useMutation({
    mutationFn: () => api(`/apps/${app.id}`, { method: 'PATCH', json: { port: n(f.port), ...(app.sourceType === 'compose' ? { routeService: f.routeService.trim() || undefined } : {}), hostPort: n(f.hostPort), memoryMb: n(f.memoryMb), cpus: n(f.cpus), restart: f.restart, ...(app.sourceType === 'image' ? { image: f.image.trim() } : {}), ...(app.sourceType === 'git' ? { gitBranch: f.gitBranch.trim() || undefined, ...(f.gitToken ? { gitToken: f.gitToken } : {}) } : {}) } }),
    onSuccess: () => { toast.ok('Settings saved. Redeploy to apply.'); setF({ ...f, gitToken: '' }); onSaved(); }, onError: fail,
  });
  return (
    <div className="space-y-6">
    <form className="card max-w-2xl space-y-4 p-5" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      <p className="text-sm text-mute">Changes apply to the next deployment.</p>
      {app.sourceType === 'image' && <label className="block text-sm font-medium">Image<input className="input mt-1" required value={f.image} onChange={set('image')} disabled={!canEdit} /></label>}
      {app.sourceType === 'git' && <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium">Branch<input className="input mt-1" value={f.gitBranch} onChange={set('gitBranch')} disabled={!canEdit} /></label>
        <label className="block text-sm font-medium">Access token <span className="font-normal text-mute">{app.hasGitToken ? '(set; enter a new one to replace)' : '(none)'}</span><input className="input mt-1" type="password" autoComplete="off" value={f.gitToken} onChange={set('gitToken')} disabled={!canEdit} /></label></div>}
      {app.sourceType === 'compose' && <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium">Service to expose <span className="font-normal text-mute">(for domains)</span><input className="input mt-1" placeholder="web" value={f.routeService} onChange={set('routeService')} disabled={!canEdit} /></label>
        <label className="block text-sm font-medium">Its container port<input className="input mt-1" type="number" min={1} max={65535} placeholder="80" value={f.port} onChange={set('port')} disabled={!canEdit} /></label></div>}
      {app.sourceType !== 'compose' && <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium">Container port<input className="input mt-1" type="number" min={1} max={65535} value={f.port} onChange={set('port')} disabled={!canEdit} /></label>
        <label className="block text-sm font-medium">Fixed host port<input className="input mt-1" type="number" min={1024} max={65535} placeholder="random" value={f.hostPort} onChange={set('hostPort')} disabled={!canEdit} /></label>
        <label className="block text-sm font-medium">Memory limit, MB<input className="input mt-1" type="number" min={16} value={f.memoryMb} onChange={set('memoryMb')} disabled={!canEdit} /></label>
        <label className="block text-sm font-medium">CPU limit<input className="input mt-1" type="number" min={0.1} step={0.1} value={f.cpus} onChange={set('cpus')} disabled={!canEdit} /></label>
        <label className="block text-sm font-medium">Restart policy<select className="input mt-1" value={f.restart} onChange={set('restart')} disabled={!canEdit}>{['unless-stopped', 'always', 'on-failure', 'no'].map((r) => <option key={r}>{r}</option>)}</select></label>
      </div>}
      {canEdit && <div className="flex justify-end"><button className="btn btn-primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save settings'}</button></div>}
    </form>
    {app.sourceType === 'compose' && <ComposeEditor app={app} canEdit={canEdit} onSaved={onSaved} />}
    </div>
  );
}

function ComposeEditor({ app, canEdit, onSaved }: { app: AppView; canEdit: boolean; onSaved(): void }) {
  const [text, setText] = useState<string | null>(null); const [check, setCheck] = useState<ComposeCheck | null>(null); const [error, setError] = useState('');
  const loaded = useQuery({ queryKey: ['compose', app.id], enabled: canEdit, queryFn: async () => { const r = await api<{ compose: string }>(`/apps/${app.id}/compose`); setText(r.compose); return r.compose; }, staleTime: Infinity });
  const save = useMutation({ mutationFn: () => api(`/apps/${app.id}`, { method: 'PATCH', json: { compose: text } }), onSuccess: () => { toast.ok('Compose file saved. Redeploy to apply.'); setError(''); onSaved(); }, onError: (e) => setError(e instanceof Error ? e.message : 'Could not save') });
  const validate = useMutation({ mutationFn: () => api<ComposeCheck>('/apps/validate-compose', { method: 'POST', json: { compose: text } }), onSuccess: (r) => { setCheck(r); setError(''); }, onError: (e) => { setCheck(null); setError(e instanceof Error ? e.message : 'Validation failed'); } });
  if (!canEdit) return <div className="card max-w-2xl p-5 text-sm text-mute">Only users who can manage applications can view or edit the compose file.</div>;
  return (
    <div className="card max-w-3xl space-y-3 p-5">
      <h2 className="font-medium">Compose file</h2>
      {loaded.isLoading || text === null ? <Skeleton className="h-40" /> : <textarea className="input h-80 font-mono text-xs" spellCheck={false} aria-label="Compose file" value={text} onChange={(e) => { setText(e.target.value); setCheck(null); }} />}
      {error && <div role="alert" className="rounded-md border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</div>}
      <div className="flex items-center justify-between gap-3"><span className="text-sm text-ok">{check?.ok ? `Valid: ${check.services.map((s) => s.name).join(', ')}` : ''}</span>
        <div className="flex gap-2"><button type="button" className="btn" disabled={validate.isPending || text === null} onClick={() => validate.mutate()}>Validate</button><button type="button" className="btn btn-primary" disabled={save.isPending || text === null} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save compose file'}</button></div></div>
    </div>
  );
}
