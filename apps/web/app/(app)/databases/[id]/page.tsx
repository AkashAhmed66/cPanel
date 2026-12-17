'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, Eye, EyeOff, Play, RefreshCw, RotateCcw, Square, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import type { AppView } from '@/lib/apps';
import { busy, dbStatusText, dbTone, formatBytes, type DbBackupRow, type DbConnection, type DbLinkRow, type DbStats, type DbUserRow, type DbView } from '@/lib/databases';
import { toast } from '@/lib/store';

type Tab = 'overview' | 'users' | 'databases' | 'backups' | 'apps' | 'logs' | 'settings';
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');
const copy = (t: string) => { void navigator.clipboard?.writeText(t); toast.ok('Copied'); };
const when = (s: string) => new Date(s).toLocaleString();

export default function DatabaseDetail() {
  const { id } = useParams<{ id: string }>(); const me = useMe(); const qc = useQueryClient(); const router = useRouter();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false; const canManage = can('databases:manage');
  const [tab, setTab] = useState<Tab>('overview');
  const db = useQuery({ queryKey: ['db', id], queryFn: () => api<DbView>(`/databases/${id}`), retry: false, refetchInterval: (q) => (q.state.data && busy(q.state.data.status) ? 1500 : 5000) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['db', id] }); qc.invalidateQueries({ queryKey: ['databases'] }); };
  const life = useMutation({ mutationFn: (a: 'start' | 'stop' | 'restart') => api(`/databases/${id}/${a}`, { method: 'POST' }), onSuccess: (_d, a) => { toast.ok(`Database ${a} requested`); refresh(); }, onError: fail });

  if (db.error instanceof ApiError && db.error.status === 404) return <EmptyState title="Database not found" hint="It may have been deleted." />;
  if (!db.data) return <Skeleton className="h-24" />;
  const d = db.data; const sql = d.capabilities?.users === 'sql'; const isBusy = busy(d.status);
  const tabs: [Tab, string][] = [['overview', 'Overview'], ...(sql ? [['users', 'Users'] as [Tab, string], ['databases', 'Databases'] as [Tab, string]] : []), ['backups', 'Backups'], ['apps', 'Applications'], ['logs', 'Logs'], ...(canManage ? [['settings', 'Settings'] as [Tab, string]] : [])];

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-xs text-mute"><Link href="/databases" className="hover:underline">Databases</Link> / {d.name}</div>
          <h1 className="mt-1 flex items-center gap-3 text-xl font-semibold tracking-tight">{d.name}<span className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-xs font-normal capitalize"><span className={`h-1.5 w-1.5 rounded-full ${dbTone(d)}`} />{dbStatusText(d)}</span></h1>
          <div className="mt-1 text-sm text-mute">{d.engineName} {d.version}{d.database ? ` · database ${d.database}` : ''}</div>
        </div>
        {canManage && (d.status === 'running' || d.status === 'stopped') && <div className="flex gap-2">
          {d.status === 'stopped' ? <button className="btn btn-primary" disabled={life.isPending} onClick={() => life.mutate('start')}><Play size={14} /> Start</button>
            : <><button className="btn" disabled={life.isPending} onClick={() => life.mutate('restart')}><RefreshCw size={14} /> Restart</button><button className="btn" disabled={life.isPending} onClick={() => life.mutate('stop')}><Square size={14} /> Stop</button></>}
        </div>}
      </div>
      {d.lastError && d.status !== 'failed' && <div className="mb-4"><ErrorBanner>{d.lastError}</ErrorBanner></div>}
      {d.status === 'failed' && <div className="mb-4"><ErrorBanner>The database could not be created: {d.lastError ?? 'unknown error'}</ErrorBanner></div>}

      <div role="tablist" className="mb-5 flex flex-wrap gap-1 border-b border-line">
        {tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? 'border-accent font-medium text-fg' : 'border-transparent text-mute hover:text-fg'}`}>{l}</button>)}
      </div>

      {tab === 'overview' && <Overview d={d} canManage={canManage} />}
      {tab === 'users' && sql && <Users d={d} canManage={canManage} />}
      {tab === 'databases' && sql && <Databases d={d} canManage={canManage} />}
      {tab === 'backups' && <Backups d={d} canManage={canManage} disabled={isBusy} onChanged={refresh} />}
      {tab === 'apps' && <Apps d={d} canManage={canManage} onChanged={refresh} />}
      {tab === 'logs' && <Logs d={d} />}
      {tab === 'settings' && canManage && <Settings d={d} onChanged={refresh} onDeleted={() => { qc.invalidateQueries({ queryKey: ['databases'] }); router.replace('/databases'); }} />}
    </div>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) { return <div className="flex justify-between gap-4"><span className="text-mute">{k}</span><span className="min-w-0 text-right">{children}</span></div>; }

function Overview({ d, canManage }: { d: DbView; canManage: boolean }) {
  const stats = useQuery({ queryKey: ['db-stats', d.id, d.status], enabled: d.status === 'running', queryFn: () => api<DbStats>(`/databases/${d.id}/stats`), refetchInterval: 5000, retry: false });
  const log = useQuery({ queryKey: ['db-log', d.id, d.status], enabled: d.status === 'creating' || d.status === 'failed', queryFn: () => api<{ log: string }>(`/databases/${d.id}/log`), refetchInterval: d.status === 'creating' ? 1500 : false });
  const [show, setShow] = useState(false);
  const conn = useQuery({ queryKey: ['db-conn', d.id], enabled: show && canManage, queryFn: () => api<DbConnection>(`/databases/${d.id}/connection`), staleTime: 0, gcTime: 0 });
  const s = stats.data;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {(d.status === 'creating' || d.status === 'failed') && <div className="card p-5 md:col-span-2"><h2 className="mb-2 text-sm font-medium">{d.status === 'creating' ? 'Setting up…' : 'Setup log'}</h2><pre className="max-h-64 overflow-auto rounded-md border border-line bg-bg p-3 text-xs leading-relaxed" aria-label="Provisioning log">{log.data?.log || 'Waiting for output…'}</pre></div>}
      <div className="card space-y-2 p-5 text-sm">
        <h2 className="font-medium">Status</h2>
        <Row k="State"><span className="capitalize">{dbStatusText(d)}</span></Row>
        <Row k="Health check">{d.health ?? '—'}</Row>
        <Row k="Server version">{s?.version ? <span className="font-mono text-xs">{s.version.slice(0, 48)}</span> : '—'}</Row>
        <Row k="CPU">{s?.cpuPercent != null ? `${s.cpuPercent.toFixed(1)} %` : '—'}</Row>
        <Row k="Memory">{s?.memUsed != null ? `${formatBytes(s.memUsed)} of ${formatBytes(s.memLimit)}` : `${d.memoryMb} MB limit`}</Row>
        <Row k="Applications">{d.linkedApps}</Row>
      </div>
      <div className="card space-y-2 p-5 text-sm">
        <h2 className="font-medium">Network</h2>
        <Row k="Host (inside the server)"><span className="font-mono text-xs">{d.containerName}:{d.port}</span></Row>
        <Row k="Private network"><span className="font-mono text-xs">{d.networkName}</span></Row>
        <Row k="Outside access">{d.externalEnabled ? <span className="text-warn">Open on port {d.externalPort ?? '…'}</span> : 'Off'}</Row>
      </div>
      {d.adminer.supported && canManage && d.status === 'running' && <AdminTool d={d} />}
      {canManage && d.status !== 'creating' && d.status !== 'failed' && <div className="card space-y-3 p-5 text-sm md:col-span-2">
        <div className="flex items-center justify-between"><h2 className="font-medium">Connection</h2>
          <button className="btn" onClick={() => setShow(!show)}>{show ? <><EyeOff size={14} /> Hide</> : <><Eye size={14} /> Reveal credentials</>}</button></div>
        {!show ? <p className="text-xs text-mute">Connection strings include the admin password, so they are hidden until you ask. Viewing them is recorded in the audit log.</p>
          : conn.isLoading ? <Skeleton className="h-16" /> : conn.data && <div className="space-y-3">
            <Copyable label="From applications on this server" value={conn.data.internal.url} />
            {conn.data.external ? <Copyable label="From outside" value={conn.data.external.url} /> : <p className="text-xs text-mute">Outside access is off. Turn it on under Settings.</p>}
            <div className="grid gap-2 text-xs sm:grid-cols-3"><Field k="User" v={conn.data.user} /><Field k="Password" v={conn.data.password} /><Field k="Variable" v={conn.data.envName} /></div></div>}
      </div>}
    </div>
  );
}
function AdminTool({ d }: { d: DbView }) {
  const qc = useQueryClient();
  const toggle = useMutation({ mutationFn: (enabled: boolean) => api(`/databases/${d.id}/tools/adminer`, { method: 'PUT', json: { enabled } }), onSuccess: (_r, enabled) => { toast.ok(enabled ? 'Adminer is ready' : 'Adminer turned off'); qc.invalidateQueries({ queryKey: ['db', d.id] }); }, onError: fail });
  return (
    <div className="card space-y-2 p-5 text-sm md:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-medium">Adminer</h2>
        <div className="flex gap-2">{d.adminer.enabled && d.adminer.path && <a className="btn btn-primary" href={d.adminer.path} target="_blank" rel="noreferrer">Open Adminer</a>}
          <button className="btn" disabled={toggle.isPending} onClick={() => toggle.mutate(!d.adminer.enabled)}>{toggle.isPending ? 'Working…' : d.adminer.enabled ? 'Turn off' : 'Turn on'}</button></div></div>
      <p className="text-xs text-mute">A web interface for browsing tables and running queries. It is reachable only while you are signed in to the panel, and the login page is pre-filled; enter the admin password from the connection view below.</p>
    </div>
  );
}
function Copyable({ label, value }: { label: string; value: string }) {
  return <div><div className="mb-1 text-xs text-mute">{label}</div><div className="flex items-center gap-2 rounded bg-bg px-2 py-1.5 font-mono text-xs"><span className="min-w-0 flex-1 break-all">{value}</span><button type="button" aria-label={`Copy ${label}`} className="text-mute hover:text-fg" onClick={() => copy(value)}><Copy size={13} /></button></div></div>;
}
function Field({ k, v }: { k: string; v: string }) { return <div className="rounded bg-bg px-2 py-1.5"><div className="text-mute">{k}</div><button type="button" className="break-all text-left font-mono hover:text-accent" title="Click to copy" onClick={() => copy(v)}>{v}</button></div>; }

function Users({ d, canManage }: { d: DbView; canManage: boolean }) {
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['db-users', d.id], queryFn: () => api<{ managed: boolean; users: DbUserRow[] }>(`/databases/${d.id}/users`), retry: false });
  const [f, setF] = useState({ name: '', privilege: 'readwrite', password: '' }); const [err, setErr] = useState(''); const [made, setMade] = useState<{ name: string; password: string } | null>(null); const [del, setDel] = useState<DbUserRow | null>(null);
  const create = useMutation({ mutationFn: () => api<{ name: string; password: string }>(`/databases/${d.id}/users`, { method: 'POST', json: { name: f.name, privilege: f.privilege, ...(f.password ? { password: f.password } : {}) } }), onSuccess: (r) => { setMade(r); setF({ name: '', privilege: 'readwrite', password: '' }); setErr(''); qc.invalidateQueries({ queryKey: ['db-users', d.id] }); }, onError: (e) => setErr(e instanceof Error ? e.message : 'Failed') });
  const remove = useMutation({ mutationFn: (n: string) => api(`/databases/${d.id}/users/${n}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('User deleted'); qc.invalidateQueries({ queryKey: ['db-users', d.id] }); }, onError: fail });
  const off = d.status !== 'running';
  return (
    <div className="space-y-4">
      {canManage && <form className="card flex flex-wrap items-end gap-3 p-4" onSubmit={(e: FormEvent) => { e.preventDefault(); setMade(null); create.mutate(); }}>
        <label className="text-sm font-medium">User name<input className="input mt-1 w-44 font-mono" required pattern="[a-z][a-z0-9_]{0,30}" placeholder="reporting" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="text-sm font-medium">Access<select className="input mt-1" value={f.privilege} onChange={(e) => setF({ ...f, privilege: e.target.value })}><option value="readwrite">Read &amp; write</option><option value="readonly">Read only</option></select></label>
        <label className="text-sm font-medium">Password <span className="font-normal text-mute">(blank = generate)</span><input className="input mt-1 w-56" type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>
        <button className="btn btn-primary" disabled={create.isPending || off}>{create.isPending ? 'Creating…' : 'Create / update user'}</button>
        {err && <div role="alert" className="w-full text-sm text-bad">{err}</div>}
      </form>}
      {made && <div className="rounded-md border border-ok/30 bg-ok/10 p-3 text-sm"><b>{made.name}</b> is ready. Copy the password now; it is not shown again here (managers can reveal it from the connection view).<Copyable label="Password" value={made.password} /></div>}
      {off && <ErrorBanner>Start the database to manage its users.</ErrorBanner>}
      {users.isLoading ? <Skeleton className="h-20" /> : !users.data?.users.length ? <EmptyState title="No users yet" hint="Applications linked to this database get their own user automatically." /> :
        <div className="card divide-y divide-line">{users.data.users.map((u) => (
          <div key={u.name} className="flex items-center justify-between gap-3 p-3 text-sm">
            <div><span className="font-mono">{u.name}</span><span className="ml-2 text-xs text-mute">{u.privilege === 'readonly' ? 'read only' : 'read & write'} on {u.database}{u.appName ? ` · app ${u.appName}` : ''}</span>{u.inEngine === false && <span className="ml-2 text-xs text-warn">missing in the database</span>}</div>
            {canManage && <button className="btn" aria-label={`Delete ${u.name}`} disabled={!!u.appId} title={u.appId ? 'Unlink the application first' : undefined} onClick={() => setDel(u)}><Trash2 size={14} /></button>}
          </div>))}</div>}
      <ConfirmDialog open={!!del} danger title={`Delete user ${del?.name}?`} body="The user loses access immediately. Applications using these credentials will stop connecting." confirmLabel="Delete user" onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del.name); setDel(null); }} />
    </div>
  );
}

function Databases({ d, canManage }: { d: DbView; canManage: boolean }) {
  const qc = useQueryClient(); const [name, setName] = useState(''); const [err, setErr] = useState(''); const [del, setDel] = useState<string | null>(null);
  const list = useQuery({ queryKey: ['db-dbs', d.id], queryFn: () => api<{ managed: boolean; databases: string[] }>(`/databases/${d.id}/databases`), retry: false });
  const create = useMutation({ mutationFn: () => api(`/databases/${d.id}/databases`, { method: 'POST', json: { name } }), onSuccess: () => { setName(''); setErr(''); qc.invalidateQueries({ queryKey: ['db-dbs', d.id] }); }, onError: (e) => setErr(e instanceof Error ? e.message : 'Failed') });
  const drop = useMutation({ mutationFn: (n: string) => api(`/databases/${d.id}/databases/${n}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Database dropped'); qc.invalidateQueries({ queryKey: ['db-dbs', d.id] }); }, onError: fail });
  return (
    <div className="space-y-4">
      {canManage && d.status === 'running' && <form className="card flex flex-wrap items-end gap-3 p-4" onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }}>
        <label className="text-sm font-medium">New database<input className="input mt-1 w-56 font-mono" required pattern="[a-z][a-z0-9_]{0,30}" placeholder="analytics" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <button className="btn btn-primary" disabled={create.isPending}>Create</button>{err && <div role="alert" className="w-full text-sm text-bad">{err}</div>}</form>}
      {list.isLoading ? <Skeleton className="h-16" /> : <div className="card divide-y divide-line">{(list.data?.databases ?? []).map((n) => (
        <div key={n} className="flex items-center justify-between p-3 text-sm"><span className="font-mono">{n}{n === d.database && <span className="ml-2 text-xs text-mute">initial</span>}</span>
          {canManage && n !== d.database && <button className="btn" aria-label={`Drop ${n}`} onClick={() => setDel(n)}><Trash2 size={14} /></button>}</div>))}</div>}
      <ConfirmDialog open={!!del} danger title={`Drop ${del}?`} body="All data in this database is deleted. This cannot be undone." confirmLabel="Drop database" onCancel={() => setDel(null)} onConfirm={() => { if (del) drop.mutate(del); setDel(null); }} />
    </div>
  );
}

function Backups({ d, canManage, disabled, onChanged }: { d: DbView; canManage: boolean; disabled: boolean; onChanged(): void }) {
  const qc = useQueryClient(); const [note, setNote] = useState(''); const [restoreFor, setRestoreFor] = useState<DbBackupRow | null>(null); const [delFor, setDelFor] = useState<DbBackupRow | null>(null);
  const list = useQuery({ queryKey: ['db-backups', d.id], queryFn: () => api<DbBackupRow[]>(`/databases/${d.id}/backups`), refetchInterval: (q) => (q.state.data?.some((b) => b.status === 'running') || d.status === 'restoring' ? 1500 : 8000) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['db-backups', d.id] }); onChanged(); };
  const take = useMutation({ mutationFn: () => api(`/databases/${d.id}/backups`, { method: 'POST', json: { note: note || undefined } }), onSuccess: () => { toast.ok('Backup started'); setNote(''); refresh(); }, onError: fail });
  const restore = useMutation({ mutationFn: (id: string) => api(`/databases/${d.id}/backups/${id}/restore`, { method: 'POST', json: { confirm: true } }), onSuccess: () => { toast.ok('Restore started'); refresh(); }, onError: fail });
  const del = useMutation({ mutationFn: (id: string) => api(`/databases/${d.id}/backups/${id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Backup deleted'); refresh(); }, onError: fail });
  const cold = d.capabilities?.backup === 'volume';
  return (
    <div className="space-y-4">
      <p className="text-sm text-mute">{cold ? `${d.engineName} is backed up by copying its data while the database is briefly stopped. Expect a short interruption.` : 'Backups are taken while the database keeps running, using the engine\'s own dump tools.'}</p>
      {canManage && <div className="card flex flex-wrap items-end gap-3 p-4"><label className="min-w-56 flex-1 text-sm font-medium">Note <span className="font-normal text-mute">(optional)</span><input className="input mt-1" maxLength={200} placeholder="Before upgrading" value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <button className="btn btn-primary" disabled={take.isPending || disabled || (!cold && d.status !== 'running')} onClick={() => take.mutate()}>{take.isPending ? 'Starting…' : 'Back up now'}</button></div>}
      {list.isLoading ? <Skeleton className="h-16" /> : !list.data?.length ? <EmptyState title="No backups yet" /> :
        <div className="card divide-y divide-line">{list.data.map((b) => (
          <div key={b.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
            <div className="min-w-0"><div className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${b.status === 'ready' ? 'bg-ok' : b.status === 'failed' ? 'bg-bad' : 'bg-warn'}`} />{when(b.createdAt)}<span className="text-xs text-mute">{b.status === 'ready' ? `${formatBytes(b.sizeBytes)} · ${b.kind === 'volume' ? 'full copy' : 'dump'}` : b.status === 'running' ? 'in progress…' : 'failed'}</span></div>
              {b.note && <div className="text-xs text-mute">{b.note}</div>}{b.error && <div className="text-xs text-bad">{b.error}</div>}</div>
            {canManage && b.status !== 'running' && <div className="flex gap-1">
              {b.status === 'ready' && <><a className="btn" href={`/api/databases/${d.id}/backups/${b.id}/download`} aria-label="Download backup"><Download size={14} /></a><button className="btn" disabled={disabled} onClick={() => setRestoreFor(b)}><RotateCcw size={14} /> Restore</button></>}
              <button className="btn" aria-label="Delete backup" onClick={() => setDelFor(b)}><Trash2 size={14} /></button></div>}
          </div>))}</div>}
      <ConfirmDialog open={!!restoreFor} danger title="Restore this backup?" body={<>The current contents of <b>{d.name}</b> are replaced with the backup from {restoreFor ? when(restoreFor.createdAt) : ''}. Changes made since then are lost. {cold && 'The database restarts during the restore.'}</>} confirmLabel="Replace data with this backup" onCancel={() => setRestoreFor(null)} onConfirm={() => { if (restoreFor) restore.mutate(restoreFor.id); setRestoreFor(null); }} />
      <ConfirmDialog open={!!delFor} danger title="Delete this backup?" body="The backup file is removed from the server." confirmLabel="Delete" onCancel={() => setDelFor(null)} onConfirm={() => { if (delFor) del.mutate(delFor.id); setDelFor(null); }} />
    </div>
  );
}

function Apps({ d, canManage, onChanged }: { d: DbView; canManage: boolean; onChanged(): void }) {
  const qc = useQueryClient(); const [appId, setAppId] = useState(''); const [envName, setEnvName] = useState('');
  const links = useQuery({ queryKey: ['db-links', d.id], queryFn: () => api<DbLinkRow[]>(`/databases/${d.id}/links`) });
  const apps = useQuery({ queryKey: ['apps'], queryFn: () => api<AppView[]>('/apps'), enabled: canManage });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['db-links', d.id] }); qc.invalidateQueries({ queryKey: ['db-users', d.id] }); onChanged(); };
  const link = useMutation({ mutationFn: () => api<{ envName: string }>(`/databases/${d.id}/links`, { method: 'POST', json: { appId, ...(envName ? { envName } : {}) } }), onSuccess: (r) => { toast.ok(`Linked. Redeploy the application to receive ${r.envName}.`); setAppId(''); setEnvName(''); refresh(); }, onError: fail });
  const unlink = useMutation({ mutationFn: (id: string) => api(`/databases/${d.id}/links/${id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Unlinked'); refresh(); }, onError: fail });
  const linked = new Set((links.data ?? []).map((l) => l.appId));
  const candidates = (apps.data ?? []).filter((a) => !linked.has(a.id) && a.sourceType !== 'compose');
  return (
    <div className="space-y-4">
      <p className="text-sm text-mute">Linking gives an application its own database user, access to this database&apos;s private network and a connection string in its environment variables. Applications that are not linked cannot reach the database.</p>
      {canManage && d.status === 'running' && <div className="card flex flex-wrap items-end gap-3 p-4">
        <label className="min-w-56 flex-1 text-sm font-medium">Application<select className="input mt-1" value={appId} onChange={(e) => setAppId(e.target.value)}><option value="">Choose…</option>{candidates.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label className="text-sm font-medium">Variable name <span className="font-normal text-mute">(optional)</span><input className="input mt-1 w-48 font-mono" placeholder="DATABASE_URL" value={envName} onChange={(e) => setEnvName(e.target.value)} /></label>
        <button className="btn btn-primary" disabled={!appId || link.isPending} onClick={() => link.mutate()}>Link</button></div>}
      {!links.data?.length ? <EmptyState title="No applications linked" /> : <div className="card divide-y divide-line">{links.data.map((l) => (
        <div key={l.appId} className="flex items-center justify-between gap-3 p-3 text-sm"><div><Link className="font-medium text-accent hover:underline" href={`/apps/${l.appId}`}>{l.appName ?? l.appId}</Link><span className="ml-2 text-xs text-mute">sets <code>{l.envName}</code>{l.userName ? ` · user ${l.userName}` : ''}</span></div>
          {canManage && <button className="btn" onClick={() => unlink.mutate(l.appId)} disabled={unlink.isPending}>Unlink</button>}</div>))}</div>}
    </div>
  );
}

function Logs({ d }: { d: DbView }) {
  const logs = useQuery({ queryKey: ['db-logs', d.id], enabled: d.status !== 'creating' && d.status !== 'failed', queryFn: () => api<string>(`/databases/${d.id}/logs?tail=300`), refetchInterval: 5000, retry: false });
  if (d.status === 'creating' || d.status === 'failed') return <EmptyState title="No logs yet" hint="The container output is available once the database has started." />;
  return <pre className="max-h-[32rem] overflow-auto rounded-md border border-line bg-bg p-3 text-xs leading-relaxed" aria-label="Database log">{logs.isLoading ? 'Loading…' : logs.error ? 'Could not load logs.' : logs.data || 'No log output.'}</pre>;
}

function Settings({ d, onChanged, onDeleted }: { d: DbView; onChanged(): void; onDeleted(): void }) {
  const [mem, setMem] = useState(String(d.memoryMb)); const [cpus, setCpus] = useState(d.cpus?.toString() ?? ''); const [ext, setExt] = useState(d.externalEnabled); const [ack, setAck] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false); const [wipe, setWipe] = useState(true);
  const save = useMutation({ mutationFn: () => api(`/databases/${d.id}`, { method: 'PATCH', json: { memoryMb: Number(mem), cpus: cpus ? Number(cpus) : null, externalAccess: ext } }), onSuccess: () => { toast.ok('Applying changes…'); onChanged(); }, onError: fail });
  const remove = useMutation({ mutationFn: () => api(`/databases/${d.id}?deleteData=${wipe}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Database deleted'); onDeleted(); }, onError: fail });
  const turningOn = ext && !d.externalEnabled; const idle = d.status === 'running' || d.status === 'stopped';
  return (
    <div className="space-y-6">
      <form className="card max-w-2xl space-y-4 p-5" onSubmit={(e: FormEvent) => { e.preventDefault(); if (turningOn && !ack) return toast.error('Please confirm the outside access warning'); save.mutate(); }}>
        <p className="text-sm text-mute">Changes recreate the container on the same data, so there is a short restart. Your data is not touched.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium">Memory limit, MB<input className="input mt-1" type="number" min={32} value={mem} onChange={(e) => setMem(e.target.value)} /></label>
          <label className="block text-sm font-medium">CPU limit <span className="font-normal text-mute">(optional)</span><input className="input mt-1" type="number" min={0.1} step={0.1} value={cpus} onChange={(e) => setCpus(e.target.value)} /></label>
        </div>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={ext} onChange={(e) => { setExt(e.target.checked); setAck(false); }} /><span>Allow connections from outside this server</span></label>
        {turningOn && <label className="flex items-start gap-2 rounded-md border border-warn/40 bg-warn/10 p-3 text-xs"><input type="checkbox" className="mt-0.5" checked={ack} onChange={(e) => setAck(e.target.checked)} /><span>This publishes the database on a public port. Docker can bypass host firewalls such as <code>ufw</code>, so also restrict access at your provider&apos;s firewall.</span></label>}
        <div className="flex justify-end"><button className="btn btn-primary" disabled={save.isPending || !idle}>{save.isPending ? 'Applying…' : 'Apply changes'}</button></div>
      </form>
      <div className="card max-w-2xl space-y-3 border-bad/30 p-5">
        <h2 className="font-medium text-bad">Delete this database</h2>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={wipe} onChange={(e) => setWipe(e.target.checked)} /><span>Also delete its data and backups<span className="block text-xs text-mute">Untick to keep the data volume on the server.</span></span></label>
        <button className="btn btn-danger" disabled={d.linkedApps > 0 || !idle && d.status !== 'failed'} title={d.linkedApps ? 'Unlink the applications first' : undefined} onClick={() => setConfirmDel(true)}><Trash2 size={14} /> Delete database</button>
        {d.linkedApps > 0 && <p className="text-xs text-mute">Unlink the {d.linkedApps} linked application{d.linkedApps > 1 ? 's' : ''} first.</p>}
      </div>
      <ConfirmDialog open={confirmDel} danger title={`Delete ${d.name}?`} body={wipe ? 'The database, all of its data and its backups are permanently deleted.' : 'The database is removed but its data volume stays on the server.'} confirmLabel="Delete database" onCancel={() => setConfirmDel(false)} onConfirm={() => { setConfirmDel(false); remove.mutate(); }} />
    </div>
  );
}
