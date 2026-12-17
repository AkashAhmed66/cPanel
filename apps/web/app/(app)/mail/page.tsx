'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Play, RefreshCw, Square, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, ErrorBanner, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import type { DomainView } from '@/lib/domains';
import { TONE_CLASS, mailTone, type MailStatus, type Preflight } from '@/lib/mail';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

export default function MailOverview() {
  const me = useMe(); const can = me.data?.permissions.includes('mail:manage') ?? false; const qc = useQueryClient();
  const status = useQuery({ queryKey: ['mail-status'], queryFn: () => api<MailStatus>('/mail/status'), refetchInterval: (q) => (q.state.data?.installed && q.state.data.status === 'installing' ? 2000 : 6000), retry: false });
  const refresh = () => qc.invalidateQueries({ queryKey: ['mail-status'] });
  if (status.error instanceof ApiError) return <ErrorBanner>{status.error.message}</ErrorBanner>;
  if (!status.data) return <Skeleton className="h-32" />;
  const s = status.data;
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div><h1 className="text-xl font-semibold tracking-tight">Email</h1><p className="mt-1 text-sm text-mute">Your own mail server (Stalwart) and webmail (Roundcube), managed from here.</p></div>
      {!s.installed ? <Install can={can} onDone={refresh} />
        : s.status === 'installing' ? <Installing />
        : s.status === 'failed' ? <Failed s={s} can={can} onDone={refresh} />
        : <Running s={s} can={can} onChanged={refresh} />}
    </div>
  );
}

function Checks({ checks }: { checks: Preflight['checks'] }) {
  return <ul className="divide-y divide-line">{checks.map((c) => (
    <li key={c.id} className="flex gap-3 py-2.5 text-sm"><span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${TONE_CLASS[c.status]}`} aria-label={c.status} />
      <div><div className="font-medium">{c.label}</div><div className="text-xs text-mute">{c.detail}</div></div></li>))}</ul>;
}

function Install({ can, onDone }: { can: boolean; onDone(): void }) {
  const [hostname, setHostname] = useState(''); const [error, setError] = useState('');
  const pre = useQuery({ queryKey: ['mail-preflight'], queryFn: () => api<Preflight>('/mail/preflight'), retry: false, staleTime: 30_000 });
  const install = useMutation({ mutationFn: () => api('/mail/server', { method: 'POST', json: { hostname } }), onSuccess: () => { toast.ok('Installing the mail server…'); onDone(); }, onError: (e) => setError(e instanceof Error ? e.message : 'Could not start the installation') });
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); install.mutate(); };
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form onSubmit={submit} className="card space-y-4 p-5">
        <h2 className="font-medium">Set up the mail server</h2>
        <label className="block text-sm font-medium">Mail server host name
          <input className="input mt-1" required placeholder="mail.example.com" value={hostname} onChange={(e) => setHostname(e.target.value)} />
          <span className="mt-1 block text-xs font-normal text-mute">The name other servers will connect to. It needs a DNS record pointing at this server, and ideally reverse DNS set to the same name.</span></label>
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <button className="btn btn-primary" disabled={!can || install.isPending}>{install.isPending ? 'Starting…' : 'Install mail server'}</button>
        {!can && <p className="text-xs text-mute">You need the “manage email” permission to install it.</p>}
      </form>
      <div className="card p-5"><h2 className="mb-1 font-medium">Before you start</h2><p className="mb-2 text-xs text-mute">The panel cannot change these; they depend on your hosting provider.</p>
        {pre.isLoading ? <Skeleton className="h-32" /> : pre.data ? <Checks checks={pre.data.checks} /> : <p className="text-sm text-mute">Checks are not available.</p>}</div>
    </div>
  );
}

function InstallLog() {
  const log = useQuery({ queryKey: ['mail-install-log'], queryFn: () => api<{ log: string }>('/mail/server/install-log'), refetchInterval: 2000 });
  return <pre className="max-h-72 overflow-auto rounded-md border border-line bg-bg p-3 text-xs leading-relaxed" aria-label="Installation log">{log.data?.log || 'Starting…'}</pre>;
}
function Installing() { return <div className="card space-y-3 p-5"><div className="flex items-center gap-2 font-medium"><span className="h-2 w-2 animate-pulse rounded-full bg-warn" />Installing the mail server…</div><p className="text-sm text-mute">This downloads the server image and takes a minute or two on first use.</p><InstallLog /></div>; }

function Failed({ s, can, onDone }: { s: Extract<MailStatus, { installed: true }>; can: boolean; onDone(): void }) {
  const reset = useMutation({ mutationFn: () => api('/mail/server/reset', { method: 'POST' }), onSuccess: onDone, onError: fail });
  return <div className="space-y-3"><ErrorBanner>The installation failed: {s.lastError ?? 'unknown error'}</ErrorBanner><InstallLog />{can && <button className="btn" onClick={() => reset.mutate()} disabled={reset.isPending}>Discard and try again</button>}</div>;
}

function Running({ s, can, onChanged }: { s: Extract<MailStatus, { installed: true }>; can: boolean; onChanged(): void }) {
  const qc = useQueryClient(); const [confirm, setConfirm] = useState(false); const [wipe, setWipe] = useState(false);
  const life = useMutation({ mutationFn: (a: 'start' | 'stop' | 'restart') => api(`/mail/server/${a}`, { method: 'POST' }), onSuccess: (_d, a) => { toast.ok(`Mail server ${a} requested`); onChanged(); }, onError: fail });
  const uninstall = useMutation({ mutationFn: () => api(`/mail/server?deleteData=${wipe}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Mail server removed'); qc.invalidateQueries(); }, onError: fail });
  const pre = useQuery({ queryKey: ['mail-preflight'], queryFn: () => api<Preflight>('/mail/preflight'), retry: false, staleTime: 30_000 });
  const logs = useQuery({ queryKey: ['mail-logs'], enabled: s.status === 'running', queryFn: () => api<string>('/mail/server/logs?tail=120'), refetchInterval: 8000, retry: false });
  return (
    <>
      <div className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><div className="flex items-center gap-2 font-medium"><span className={`h-2 w-2 rounded-full ${mailTone(s)}`} />{s.hostname}<span className="text-xs font-normal capitalize text-mute">{s.status}{s.health && s.health !== 'healthy' ? ` (${s.health})` : ''}</span></div>
            <div className="mt-1 text-xs text-mute">Stalwart {s.version}</div></div>
          {can && <div className="flex gap-2">
            {s.status === 'stopped' ? <button className="btn btn-primary" onClick={() => life.mutate('start')} disabled={life.isPending}><Play size={14} /> Start</button>
              : <><button className="btn" onClick={() => life.mutate('restart')} disabled={life.isPending}><RefreshCw size={14} /> Restart</button><button className="btn" onClick={() => life.mutate('stop')} disabled={life.isPending}><Square size={14} /> Stop</button></>}
          </div>}
        </div>
        <div className="mt-4 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">{s.ports.map((p) => <div key={p.port} className="rounded border border-line px-3 py-2"><div className="font-medium">{p.name}</div><div className="text-xs text-mute">port {p.hostPort}{p.hostPort !== p.port ? ` (→ ${p.port})` : ''}</div></div>)}</div>
        <p className="mt-3 text-xs text-mute">Mail clients connect to <span className="font-mono">{s.hostname}</span> with IMAPS (993) to read and SMTPS (465) to send, using the full address as the user name. The certificate is self-signed.</p>
      </div>

      <Webmail s={s} can={can} onChanged={onChanged} />

      <div className="card p-5"><h2 className="mb-1 font-medium">Server checks</h2>{pre.isLoading ? <Skeleton className="h-24" /> : pre.data ? <Checks checks={pre.data.checks} /> : null}</div>

      <div className="card p-5"><h2 className="mb-2 font-medium">Server log</h2>
        <pre className="max-h-72 overflow-auto rounded-md border border-line bg-bg p-3 text-xs leading-relaxed" aria-label="Mail server log">{logs.isLoading ? 'Loading…' : logs.error ? 'Could not load the log.' : logs.data || 'No log output yet.'}</pre></div>

      {can && <div className="card border-bad/40 p-5"><h2 className="font-medium">Remove the mail server</h2>
        <p className="mt-1 text-sm text-mute">Stops the server and webmail. Mail stays on disk unless you choose to delete it.</p>
        <label className="mt-3 flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={wipe} onChange={(e) => setWipe(e.target.checked)} />Also delete all mailboxes and stored mail</label>
        <button className="btn mt-3 text-bad" onClick={() => setConfirm(true)}><Trash2 size={14} /> Remove</button></div>}
      <ConfirmDialog open={confirm} danger title="Remove the mail server?" body={wipe ? 'All mail domains, mailboxes and stored messages are deleted. This cannot be undone.' : 'The server is removed; mail data stays on disk. Mail domains must be removed first.'} confirmLabel="Remove" onCancel={() => setConfirm(false)} onConfirm={() => { setConfirm(false); uninstall.mutate(); }} />
    </>
  );
}

function Webmail({ s, can, onChanged }: { s: Extract<MailStatus, { installed: true }>; can: boolean; onChanged(): void }) {
  const domains = useQuery({ queryKey: ['domains-for-webmail'], enabled: s.webmail.enabled, queryFn: () => api<DomainView[]>('/domains'), retry: false });
  const toggle = useMutation({ mutationFn: (enabled: boolean) => api('/mail/webmail', { method: 'PUT', json: { enabled } }), onSuccess: (_d, e) => { toast.ok(e ? 'Webmail started' : 'Webmail stopped'); onChanged(); }, onError: fail });
  const attach = useMutation({ mutationFn: (v: { id: string; enabled: boolean }) => api(`/mail/webmail/domains/${v.id}`, { method: 'PUT', json: { enabled: v.enabled } }), onSuccess: () => { toast.ok('Webmail address updated'); onChanged(); domains.refetch(); }, onError: fail });
  const free = (domains.data ?? []).filter((d) => d.status === 'verified' && !d.isPanel && !d.appId && !d.isWebmail);
  const [pick, setPick] = useState('');
  return (
    <div className="card p-5">
      <div className="flex items-center justify-between gap-3"><div><h2 className="font-medium">Webmail</h2><p className="text-xs text-mute">Roundcube in the browser, for anyone with a mailbox.</p></div>
        {can && <button className={`btn ${s.webmail.enabled ? '' : 'btn-primary'}`} onClick={() => toggle.mutate(!s.webmail.enabled)} disabled={toggle.isPending}>{toggle.isPending ? 'Working…' : s.webmail.enabled ? 'Turn off' : 'Turn on'}</button>}</div>
      {s.webmail.enabled && <div className="mt-4 space-y-3 text-sm">
        {s.webmail.domains.length ? <ul className="space-y-1">{s.webmail.domains.map((d) => (
          <li key={d.id} className="flex items-center justify-between rounded border border-line px-3 py-2"><a className="font-mono text-accent hover:underline" href={`http://${d.name}`} target="_blank" rel="noreferrer">{d.name}</a>
            {can && <button className="btn" onClick={() => attach.mutate({ id: d.id, enabled: false })}>Stop serving</button>}</li>))}</ul>
          : <p className="text-mute">Webmail is running but not reachable from a web address yet.</p>}
        {can && <div className="flex flex-wrap items-end gap-2"><label className="text-xs font-medium">Serve it on
          <select className="input mt-1 min-w-56" value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Choose a verified domain…</option>{free.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
          <button className="btn" disabled={!pick || attach.isPending} onClick={() => { attach.mutate({ id: pick, enabled: true }); setPick(''); }}>Serve webmail here</button></div>}
        <p className="text-xs text-mute">Add a domain such as webmail.example.com under Domains first (and verify it); issue its HTTPS certificate under SSL Certificates.</p>
      </div>}
    </div>
  );
}
