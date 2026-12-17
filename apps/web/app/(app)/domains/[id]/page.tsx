'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Lock, LockOpen, RefreshCw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import type { AppView } from '@/lib/apps';
import type { CertView } from '@/lib/domains';
import { CERT_LABEL, domainTone, expiryText, expiryTone, type DomainHealth, type DomainView } from '@/lib/domains';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');
type Tab = 'overview' | 'https' | 'advanced' | 'logs';

export default function DomainDetail() {
  const { id } = useParams<{ id: string }>(); const router = useRouter(); const qc = useQueryClient(); const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false; const canManage = can('domains:manage');
  const [tab, setTab] = useState<Tab>('overview'); const [confirm, setConfirm] = useState(false);
  const dom = useQuery({ queryKey: ['domain', id], queryFn: () => api<DomainView>(`/domains/${id}`), retry: false, refetchInterval: 10000 });
  const health = useQuery({ queryKey: ['domain-health', id], enabled: !!dom.data?.appId, queryFn: () => api<DomainHealth>(`/domains/${id}/health`), refetchInterval: 15000 });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['domain', id] }); qc.invalidateQueries({ queryKey: ['domains'] }); qc.invalidateQueries({ queryKey: ['certs'] }); };
  const del = useMutation({ mutationFn: () => api(`/domains/${id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Domain removed'); qc.invalidateQueries({ queryKey: ['domains'] }); router.replace('/domains'); }, onError: fail });
  const verify = useMutation({ mutationFn: () => api(`/domains/${id}/verify`, { method: 'POST' }), onSuccess: () => { toast.ok('Domain verified'); refresh(); }, onError: fail });

  if (dom.error instanceof ApiError && dom.error.status === 404) return <EmptyState title="Domain not found" />;
  if (!dom.data) return <Skeleton className="h-24" />;
  const d = dom.data; const scheme = d.certificate ? 'https' : 'http';

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-xs text-mute"><Link href="/domains" className="hover:underline">Domains</Link> / {d.name}</div>
          <h1 className="mt-1 flex items-center gap-3 text-xl font-semibold tracking-tight"><span className={`h-2.5 w-2.5 rounded-full ${domainTone(d)}`} />{d.name}</h1>
          <div className="mt-1 text-sm text-mute">{d.status === 'pending' ? 'Waiting for DNS verification' : d.appName ? <>Routed to <Link className="text-accent hover:underline" href={`/apps/${d.appId}`}>{d.appName}</Link></> : 'Not pointed at an application'}</div>
        </div>
        <div className="flex gap-2">
          {d.appId && <a className="btn" href={`${scheme}://${d.name}`} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Open</a>}
          {canManage && <button className="btn btn-danger" onClick={() => setConfirm(true)}><Trash2 size={14} /> Remove</button>}
        </div>
      </div>
      <div role="tablist" className="mb-5 flex gap-1 border-b border-line">
        {([['overview', 'Overview'], ['https', 'HTTPS'], ['advanced', 'Advanced'], ['logs', 'Logs']] as [Tab, string][]).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? 'border-accent font-medium text-fg' : 'border-transparent text-mute hover:text-fg'}`}>{l}</button>)}
      </div>

      {tab === 'overview' && <Overview d={d} health={health.data} canManage={canManage} onVerify={() => verify.mutate()} verifying={verify.isPending} onChanged={refresh} />}
      {tab === 'https' && <Https d={d} canManage={canManage} onChanged={refresh} />}
      {tab === 'advanced' && <Advanced d={d} canManage={canManage} canApprove={can('settings:manage')} onChanged={refresh} />}
      {tab === 'logs' && (canManage ? <Logs domain={d.name} /> : <EmptyState title="Logs are limited to domain managers" />)}

      <ConfirmDialog open={confirm} danger title={`Remove ${d.name}?`} body="The site stops being served, and its certificate is deleted. The application itself is not affected." confirmLabel="Remove domain"
        onCancel={() => setConfirm(false)} onConfirm={() => { setConfirm(false); del.mutate(); }} />
    </div>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) { return <div className="flex justify-between gap-4"><span className="text-mute">{k}</span><span className="text-right">{children}</span></div>; }

function Overview({ d, health, canManage, onVerify, verifying, onChanged }: { d: DomainView; health?: DomainHealth; canManage: boolean; onVerify(): void; verifying: boolean; onChanged(): void }) {
  const apps = useQuery({ queryKey: ['apps'], queryFn: () => api<AppView[]>('/apps'), enabled: d.status === 'verified' && canManage });
  const [appId, setAppId] = useState('');
  const assist = useMutation({ mutationFn: () => api<{ created: string[]; note: string | null }>(`/domains/${d.id}/dns-assist`, { method: 'POST', json: {} }), onSuccess: (r) => { toast.ok(`Created: ${r.created.join(', ')}${r.note ? `. ${r.note}` : ''}`); onChanged(); }, onError: fail });
  const assign = useMutation({ mutationFn: (id: string | null) => api(`/domains/${d.id}/app`, { method: 'PUT', json: { appId: id } }), onSuccess: () => { toast.ok('Routing updated'); onChanged(); }, onError: fail });
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {d.verification && <div className="card space-y-3 p-5 text-sm md:col-span-2">
        <h2 className="font-medium">Verify ownership</h2><p className="text-mute">Add this TXT record at your DNS provider, then check.</p>
        <div className="space-y-1 font-mono text-xs"><div><span className="text-mute">Name </span>{d.verification.name}</div><div><span className="text-mute">Value </span>{d.verification.value}</div></div>
        {canManage && <div className="flex flex-wrap items-center gap-2"><button className="btn btn-primary" disabled={verifying} onClick={onVerify}>{verifying ? 'Checking…' : 'Check now'}</button>
          {d.hostedZone && <button className="btn" disabled={assist.isPending} onClick={() => assist.mutate()}>{assist.isPending ? 'Creating…' : `Create this record in ${d.hostedZone}`}</button>}</div>}
        {d.hostedZone && <p className="text-xs text-mute">This domain&apos;s DNS is hosted on this server. The record is checked through public DNS, so the domain&apos;s nameservers must already point here (see <Link className="text-accent hover:underline" href={`/dns/${d.hostedZone}`}>DNS</Link>).</p>}
      </div>}
      <div className="card space-y-2 p-5 text-sm">
        <h2 className="font-medium">Status</h2>
        <Row k="Ownership">{d.status === 'verified' ? 'Verified' : 'Pending'}</Row>
        <Row k="Application">{d.isPanel ? 'This control panel' : d.appName ?? '—'}</Row>
        {d.aliases.length > 0 && <Row k="Also answers to">{d.aliases.join(', ')}</Row>}
        <Row k="DNS">{d.hostedZone ? <Link className="text-accent hover:underline" href={`/dns/${d.hostedZone}`}>Hosted here ({d.hostedZone})</Link> : 'External'}</Row>
        <Row k="Proxy">{!d.appId ? '—' : health ? (health.ok ? <span className="text-ok">Answering ({health.status}, {health.ms} ms)</span> : <span className="text-warn">{health.reachable ? `HTTP ${health.status}` : 'No response'}</span>) : 'Checking…'}</Row>
        <Row k="HTTPS">{d.certificate ? <span className={expiryTone(d.certificate.daysLeft)}>{CERT_LABEL[d.certificate.kind]} · {expiryText(d.certificate.daysLeft)}</span> : 'Not enabled'}</Row>
        <Row k="HTTP → HTTPS redirect">{d.certificate ? (d.forceHttps ? 'On' : 'Off') : '—'}</Row>
      </div>
      {d.status === 'verified' && canManage && <div className="card space-y-3 p-5 text-sm">
        <h2 className="font-medium">Application</h2>
        <select className="input" value={appId || d.appId || ''} onChange={(e) => setAppId(e.target.value)} aria-label="Application">
          <option value="">Choose an application…</option>{(apps.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}{a.port ? ` (port ${a.port})` : ''}</option>)}</select>
        <div className="flex gap-2"><button className="btn btn-primary" disabled={!appId || appId === d.appId || assign.isPending} onClick={() => assign.mutate(appId)}>{assign.isPending ? 'Applying…' : 'Point domain here'}</button>
          {d.appId && <button className="btn" disabled={assign.isPending} onClick={() => assign.mutate(null)}>Stop serving</button>}</div>
        <p className="text-xs text-mute">The application needs a container port (Application → Settings). Compose apps also need the service to expose.</p>
      </div>}
    </div>
  );
}

function Https({ d, canManage, onChanged }: { d: DomainView; canManage: boolean; onChanged(): void }) {
  const [files, setFiles] = useState({ fullchain: '', privkey: '' }); const [err, setErr] = useState('');
  const [wildcard, setWildcard] = useState(false); const [dnsChallenge, setDnsChallenge] = useState(false); const [reuse, setReuse] = useState('');
  const c = d.certificate;
  const certs = useQuery({ queryKey: ['certs'], queryFn: () => api<CertView[]>('/certificates'), enabled: canManage && d.status === 'verified' });
  const reusable = (certs.data ?? []).filter((x) => x.status === 'active' && x.id !== c?.id && x.names.some((n) => n === d.name || (n.startsWith('*.') && d.name.endsWith(n.slice(1)) && !d.name.slice(0, -(n.length - 1)).includes('.'))));
  const use = useMutation({ mutationFn: () => api(`/domains/${d.id}/certificate/use`, { method: 'POST', json: { certificateId: reuse } }), onSuccess: () => { toast.ok('Certificate applied'); setReuse(''); setErr(''); onChanged(); }, onError: (e) => setErr(e instanceof Error ? e.message : 'Failed') });
  const issue = useMutation({ mutationFn: (type: 'acme' | 'selfsigned') => api(`/domains/${d.id}/certificate`, { method: 'POST', json: { type, ...(type === 'acme' ? { wildcard, ...(dnsChallenge && !wildcard ? { method: 'dns-01' } : {}) } : {}) } }), onSuccess: () => { toast.ok('Certificate installed'); setErr(''); onChanged(); }, onError: (e) => setErr(e instanceof Error ? e.message : 'Failed') });
  const imp = useMutation({ mutationFn: () => api(`/domains/${d.id}/certificate/import`, { method: 'POST', json: files }), onSuccess: () => { toast.ok('Certificate imported'); setFiles({ fullchain: '', privkey: '' }); setErr(''); onChanged(); }, onError: (e) => setErr(e instanceof Error ? e.message : 'Failed') });
  const renew = useMutation({ mutationFn: () => api(`/certificates/${c!.id}/renew`, { method: 'POST' }), onSuccess: () => { toast.ok('Certificate renewed'); onChanged(); }, onError: fail });
  const revoke = useMutation({ mutationFn: () => api(`/certificates/${c!.id}/revoke`, { method: 'POST' }), onSuccess: () => { toast.ok('Certificate revoked'); onChanged(); }, onError: fail });
  const remove = useMutation({ mutationFn: () => api(`/certificates/${c!.id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Certificate removed'); onChanged(); }, onError: fail });
  const auto = useMutation({ mutationFn: (autoRenew: boolean) => api(`/certificates/${c!.id}`, { method: 'PATCH', json: { autoRenew } }), onSuccess: onChanged, onError: fail });
  const settings = useMutation({ mutationFn: (json: object) => api(`/domains/${d.id}`, { method: 'PATCH', json }), onSuccess: () => { toast.ok('Saved'); onChanged(); }, onError: fail });
  if (d.status !== 'verified') return <EmptyState title="Verify the domain first" hint="Certificates can be issued once DNS ownership is confirmed." />;
  return (
    <div className="space-y-4">
      {err && <ErrorBanner>{err}</ErrorBanner>}
      <div className="card space-y-3 p-5 text-sm">
        <h2 className="flex items-center gap-2 font-medium">{c ? <Lock size={16} className="text-ok" /> : <LockOpen size={16} />} Certificate</h2>
        {c ? <>
          <Row k="Type">{CERT_LABEL[c.kind]}{c.kind === 'acme' ? ` · ${c.method === 'dns-01' ? 'DNS challenge' : 'HTTP challenge'}` : ''}</Row><Row k="Covers">{c.names.join(', ')}</Row><Row k="Issuer">{c.issuer}</Row><Row k="Expires"><span className={expiryTone(c.daysLeft)}>{new Date(c.notAfter).toLocaleDateString()} · {expiryText(c.daysLeft)}</span></Row>
          <Row k="Automatic renewal">{c.kind === 'custom' ? 'Not available for imported certificates' : <label className="inline-flex items-center gap-2"><input type="checkbox" checked={c.autoRenew} disabled={!canManage || auto.isPending} onChange={(e) => auto.mutate(e.target.checked)} /> Renew 30 days before expiry</label>}</Row>
          {canManage && <div className="flex flex-wrap gap-2 pt-1">
            {c.kind !== 'custom' && <button className="btn" disabled={renew.isPending} onClick={() => renew.mutate()}><RefreshCw size={14} /> {renew.isPending ? 'Renewing…' : 'Renew now'}</button>}
            {c.kind === 'acme' && <button className="btn" disabled={revoke.isPending} onClick={() => revoke.mutate()}>Revoke</button>}
            <button className="btn btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>Remove</button></div>}
        </> : <p className="text-mute">No certificate yet, so the site is served over plain HTTP.</p>}
        {canManage && !d.local && d.hostedZone && <div className="space-y-1 border-t border-line pt-3 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={wildcard} onChange={(e) => setWildcard(e.target.checked)} /> Include a wildcard (<code>*.{d.name}</code>) <span className="text-xs text-mute">uses the DNS challenge</span></label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={dnsChallenge || wildcard} disabled={wildcard} onChange={(e) => setDnsChallenge(e.target.checked)} /> Validate through DNS instead of HTTP <span className="text-xs text-mute">no need for port 80 to be reachable</span></label></div>}
        {canManage && <div className="flex flex-wrap gap-2 border-t border-line pt-3">
          <button className="btn btn-primary" disabled={issue.isPending || d.local} title={d.local ? 'Not available for local domains' : undefined} onClick={() => issue.mutate('acme')}>{issue.isPending && issue.variables === 'acme' ? 'Requesting…' : c ? "Re-issue with Let's Encrypt" : "Get a Let's Encrypt certificate"}</button>
          <button className="btn" disabled={issue.isPending} onClick={() => issue.mutate('selfsigned')}>Create self-signed</button></div>}
      </div>
      {canManage && reusable.length > 0 && <div className="card space-y-3 p-5 text-sm">
        <h2 className="font-medium">Use an existing certificate</h2><p className="text-xs text-mute">A wildcard or multi-name certificate you already have can serve this domain too.</p>
        <div className="flex gap-2"><select className="input" aria-label="Existing certificate" value={reuse} onChange={(e) => setReuse(e.target.value)}><option value="">Choose…</option>{reusable.map((x) => <option key={x.id} value={x.id}>{x.names.join(', ')}</option>)}</select>
          <button className="btn" disabled={!reuse || use.isPending} onClick={() => use.mutate()}>Use it</button></div></div>}
      {canManage && c && <div className="card space-y-3 p-5 text-sm">
        <h2 className="font-medium">Options</h2>
        <label className="flex items-center gap-2"><input type="checkbox" checked={d.forceHttps} disabled={settings.isPending} onChange={(e) => settings.mutate({ forceHttps: e.target.checked })} /> Redirect HTTP to HTTPS</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={!!d.options.hsts} disabled={settings.isPending} onChange={(e) => settings.mutate({ options: { hsts: e.target.checked } })} /> Send HSTS header <span className="text-xs text-mute">(browsers remember to use HTTPS for a year)</span></label>
      </div>}
      {canManage && <form className="card space-y-3 p-5 text-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); imp.mutate(); }}>
        <h2 className="font-medium">Import your own certificate</h2>
        <label className="block font-medium">Certificate chain (PEM)<textarea className="input mt-1 h-24 font-mono text-xs" spellCheck={false} placeholder="-----BEGIN CERTIFICATE-----" value={files.fullchain} onChange={(e) => setFiles({ ...files, fullchain: e.target.value })} /></label>
        <label className="block font-medium">Private key (PEM)<textarea className="input mt-1 h-20 font-mono text-xs" spellCheck={false} autoComplete="off" placeholder="-----BEGIN PRIVATE KEY-----" value={files.privkey} onChange={(e) => setFiles({ ...files, privkey: e.target.value })} /></label>
        <p className="text-xs text-mute">The key is encrypted and never shown again.</p>
        <div className="flex justify-end"><button className="btn" disabled={imp.isPending || files.fullchain.length < 50 || files.privkey.length < 20}>{imp.isPending ? 'Importing…' : 'Import'}</button></div>
      </form>}
    </div>
  );
}

function Advanced({ d, canManage, canApprove, onChanged }: { d: DomainView; canManage: boolean; canApprove: boolean; onChanged(): void }) {
  const snip = useQuery({ queryKey: ['snippet', d.id], enabled: canApprove, queryFn: () => api<{ snippet: string; approved: boolean }>(`/domains/${d.id}/snippet`) });
  const [text, setText] = useState<string | null>(null); const [err, setErr] = useState('');
  const body = text ?? snip.data?.snippet ?? '';
  const save = useMutation({ mutationFn: () => api(`/domains/${d.id}/snippet`, { method: 'PUT', json: { snippet: body.trim() ? body : null } }), onSuccess: () => { toast.ok('Draft saved. It is not live until approved.'); setErr(''); setText(null); snip.refetch(); onChanged(); }, onError: (e) => setErr(e instanceof Error ? e.message : 'Failed') });
  const approve = useMutation({ mutationFn: () => api(`/domains/${d.id}/snippet/approve`, { method: 'POST' }), onSuccess: () => { toast.ok('Snippet is live'); setErr(''); snip.refetch(); onChanged(); }, onError: (e) => setErr(e instanceof Error ? e.message : 'Failed') });
  const settings = useMutation({ mutationFn: (options: object) => api(`/domains/${d.id}`, { method: 'PATCH', json: { options } }), onSuccess: () => { toast.ok('Saved'); onChanged(); }, onError: fail });
  const o = d.options;
  const [aliases, setAliases] = useState(d.aliases.join('\n')); const [headers, setHeaders] = useState((o.headers ?? []).map((h) => `${h.name}: ${h.value}`).join('\n'));
  const [redirect, setRedirect] = useState(o.redirectTo ?? ''); const [code, setCode] = useState<301 | 302>(o.redirectCode ?? 301); const [e2, setE2] = useState('');
  const patch = useMutation({ mutationFn: (json: object) => api(`/domains/${d.id}`, { method: 'PATCH', json }), onSuccess: () => { toast.ok('Saved'); setE2(''); onChanged(); }, onError: (e) => setE2(e instanceof Error ? e.message : 'Failed') });
  const panel = useMutation({ mutationFn: (enabled: boolean) => api(`/domains/${d.id}/panel`, { method: 'PUT', json: { enabled } }), onSuccess: () => { toast.ok('Saved'); onChanged(); }, onError: fail });
  const parseHeaders = () => headers.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const i = l.indexOf(':'); return { name: l.slice(0, i).trim(), value: l.slice(i + 1).trim() }; });
  return (
    <div className="space-y-4">
      {e2 && <ErrorBanner>{e2}</ErrorBanner>}
      {canManage && <div className="card space-y-3 p-5 text-sm">
        <h2 className="font-medium">Alternative names</h2>
        <p className="text-xs text-mute">Extra names this site answers to, such as <code>www.{d.name}</code>. They are included in certificates you request afterwards.</p>
        <textarea className="input h-20 font-mono text-xs" aria-label="Alternative names" value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder={`www.${d.name}`} />
        <div className="flex justify-end"><button className="btn" disabled={patch.isPending} onClick={() => patch.mutate({ aliases: aliases.split(/\s+/).filter(Boolean) })}>Save names</button></div>
      </div>}
      {canManage && <div className="card space-y-3 p-5 text-sm">
        <h2 className="font-medium">Response headers & caching</h2>
        <label className="flex items-center gap-2"><input type="checkbox" checked={!!o.cacheStatic} disabled={patch.isPending} onChange={(e) => patch.mutate({ options: { cacheStatic: e.target.checked } })} /> Cache static files (css, js, images, fonts) for 7 days</label>
        <label className="block font-medium">Extra headers <span className="font-normal text-mute">(Name: value, one per line)</span><textarea className="input mt-1 h-20 font-mono text-xs" value={headers} onChange={(e) => setHeaders(e.target.value)} placeholder={'X-Frame-Options: DENY\nReferrer-Policy: same-origin'} /></label>
        <div className="flex justify-end"><button className="btn" disabled={patch.isPending} onClick={() => patch.mutate({ options: { headers: parseHeaders() } })}>Save headers</button></div>
      </div>}
      {canManage && <div className="card space-y-3 p-5 text-sm">
        <h2 className="font-medium">Redirect this domain</h2>
        <p className="text-xs text-mute">Send every request to another address and keep the path. Useful for moving a domain or sending <code>www</code> to the main site. While set, it replaces the application.</p>
        <div className="flex flex-wrap gap-2"><input className="input min-w-64 flex-1" aria-label="Redirect target" placeholder="https://www.example.com" value={redirect} onChange={(e) => setRedirect(e.target.value)} />
          <select className="input w-auto" aria-label="Redirect type" value={code} onChange={(e) => setCode(Number(e.target.value) as 301 | 302)}><option value={301}>Permanent (301)</option><option value={302}>Temporary (302)</option></select></div>
        <div className="flex justify-end gap-2">{o.redirectTo && <button className="btn" disabled={patch.isPending} onClick={() => { setRedirect(''); patch.mutate({ options: { redirectTo: null } }); }}>Remove redirect</button>}
          <button className="btn" disabled={patch.isPending || !redirect.trim()} onClick={() => patch.mutate({ options: { redirectTo: redirect.trim(), redirectCode: code } })}>Save redirect</button></div>
      </div>}
      {canApprove && d.status === 'verified' && <div className="card space-y-2 p-5 text-sm">
        <h2 className="font-medium">Serve the control panel here</h2>
        <p className="text-xs text-mute">Use this domain (with HTTPS) to open the panel itself. The address you use today keeps working. Only one domain can be the panel.</p>
        <label className="flex items-center gap-2"><input type="checkbox" checked={d.isPanel} disabled={panel.isPending} onChange={(e) => panel.mutate(e.target.checked)} /> This domain is the control panel</label>
      </div>}
      {canManage && <div className="card space-y-3 p-5 text-sm">
        <h2 className="font-medium">Proxy options</h2>
        <label className="flex items-center gap-2"><input type="checkbox" checked={o.websocket !== false} disabled={settings.isPending} onChange={(e) => settings.mutate({ websocket: e.target.checked })} /> WebSocket support</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={o.gzip !== false} disabled={settings.isPending} onChange={(e) => settings.mutate({ gzip: e.target.checked })} /> Gzip compression</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={!!o.rateLimit} disabled={settings.isPending} onChange={(e) => settings.mutate({ rateLimit: e.target.checked })} /> Rate limit (10 requests/s per visitor, bursts of 20)</label>
        <label className="flex items-center gap-2">Max upload size <input className="input w-24" type="number" min={1} max={1024} defaultValue={o.clientMaxBodyMb ?? 10} onBlur={(e) => { const v = Number(e.target.value); if (v >= 1 && v <= 1024 && v !== (o.clientMaxBodyMb ?? 10)) settings.mutate({ clientMaxBodyMb: v }); }} /> MB</label>
      </div>}
      {!canApprove ? <EmptyState title="Custom configuration requires settings access" /> : <div className="card space-y-3 p-5 text-sm">
        <div className="flex items-center justify-between"><h2 className="font-medium">Custom nginx snippet</h2>
          <span className={`text-xs ${snip.data?.approved ? 'text-ok' : 'text-mute'}`}>{!snip.data?.snippet ? 'No snippet' : snip.data.approved ? 'Live' : 'Draft (not live)'}</span></div>
        <p className="text-xs text-mute">Directives added inside this domain&apos;s HTTPS server block, for example <code>add_header X-Frame-Options DENY;</code>. Saving creates a draft; nothing changes until you approve it. nginx tests the result first, and a rejected snippet never goes live. File access, listeners and code-loading directives are not allowed. Needs an active certificate.</p>
        <textarea className="input h-40 font-mono text-xs" spellCheck={false} aria-label="Custom nginx snippet" value={body} onChange={(e) => setText(e.target.value)} placeholder={'add_header X-Frame-Options DENY;'} />
        {err && <div role="alert" className="rounded-md border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">{err}</div>}
        <div className="flex justify-end gap-2"><button className="btn" disabled={save.isPending || text === null} onClick={() => save.mutate()}>Save draft</button>
          <button className="btn btn-primary" disabled={approve.isPending || !snip.data?.snippet || snip.data.approved || text !== null} onClick={() => approve.mutate()}>{approve.isPending ? 'Testing…' : 'Approve & apply'}</button></div>
      </div>}
    </div>
  );
}

function Logs({ domain }: { domain: string }) {
  const [kind, setKind] = useState<'access' | 'error'>('access');
  const logs = useQuery({ queryKey: ['nginx-logs', domain, kind], queryFn: () => api<string>(`/nginx/logs?kind=${kind}&tail=300${kind === 'access' ? `&domain=${encodeURIComponent(domain)}` : ''}`), refetchInterval: 5000 });
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-sm"><select className="input w-auto" value={kind} onChange={(e) => setKind(e.target.value as 'access' | 'error')} aria-label="Log type"><option value="access">Access log (this domain)</option><option value="error">Error log (all)</option></select></div>
      <pre className="max-h-[32rem] overflow-auto rounded-md border border-line bg-bg p-3 text-xs leading-relaxed" aria-label="nginx log">{logs.isLoading ? 'Loading…' : logs.error ? 'Could not load logs.' : logs.data || 'No entries yet.'}</pre>
    </div>
  );
}
