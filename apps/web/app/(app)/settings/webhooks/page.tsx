'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, Play, Power, RefreshCw, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { toast } from '@/lib/store';
import { deliveryTone, endpointState, groupEvents, maskUrl, retryText, type Delivery, type Webhook, type WebhookEventInfo } from '@/lib/webhooks';

const TONE = { ok: 'text-ok', bad: 'text-bad', warn: 'text-warn', mute: 'text-mute' };
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

function Deliveries({ id, canManage }: { id: string; canManage: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['webhook-deliveries', id], queryFn: () => api<Delivery[]>(`/webhooks/${id}/deliveries?limit=30`), refetchInterval: 5000 });
  const again = useMutation({ mutationFn: (did: string) => api(`/webhooks/${id}/deliveries/${did}/redeliver`, { method: 'POST' }), onSuccess: () => { toast.ok('Queued'); qc.invalidateQueries({ queryKey: ['webhook-deliveries', id] }); }, onError: fail });
  if (q.isLoading) return <Skeleton className="h-16" />;
  if (!q.data?.length) return <p className="p-3 text-sm text-mute">Nothing has been sent yet.</p>;
  return <table className="w-full text-sm"><thead className="text-left text-xs text-mute"><tr><th className="p-2">When</th><th className="p-2">Event</th><th className="p-2">Result</th><th className="p-2">Detail</th><th /></tr></thead>
    <tbody className="divide-y divide-line">{q.data.map((d) => { const t = deliveryTone(d); return (
      <tr key={d.id}><td className="whitespace-nowrap p-2 text-xs text-mute">{new Date(d.createdAt).toLocaleString()}</td><td className="p-2 font-mono text-xs">{d.event}</td>
        <td className={`p-2 ${TONE[t.tone]}`}>{t.text}{d.attempts > 1 ? ` (${d.attempts} tries)` : ''}</td>
        <td className="p-2 text-xs text-mute">{d.lastStatusCode ? `HTTP ${d.lastStatusCode}` : ''} {d.lastError && d.lastError !== `The endpoint answered ${d.lastStatusCode}` ? d.lastError : ''} {d.status === 'pending' && d.nextAttemptAt ? `next try ${retryText(d.nextAttemptAt)}` : ''}</td>
        <td className="p-2 text-right">{canManage && d.event !== 'webhook.test' && <button className="btn px-2" aria-label="Send again" onClick={() => again.mutate(d.id)}><RefreshCw size={12} /> Send again</button>}</td></tr>); })}</tbody></table>;
}

export default function Webhooks() {
  const me = useMe(); const qc = useQueryClient(); const canManage = me.data?.permissions.includes('webhooks:manage') ?? false;
  const list = useQuery({ queryKey: ['webhooks'], queryFn: () => api<Webhook[]>('/webhooks'), refetchInterval: 10000 });
  const cat = useQuery({ queryKey: ['webhook-events'], queryFn: () => api<WebhookEventInfo[]>('/webhooks/events'), staleTime: 3600_000 });
  const [f, setF] = useState({ name: '', url: '', events: [] as string[] }); const [error, setError] = useState('');
  const [secret, setSecret] = useState<{ name: string; secret: string } | null>(null); const [open, setOpen] = useState<string | null>(null); const [del, setDel] = useState<Webhook | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['webhooks'] });
  const create = useMutation({ mutationFn: () => api<Webhook & { secret: string }>('/webhooks', { method: 'POST', json: f }), onSuccess: (r) => { setSecret({ name: r.name, secret: r.secret }); setF({ name: '', url: '', events: [] }); setError(''); refresh(); }, onError: (e) => setError(e instanceof Error ? e.message : 'Request failed') });
  const toggle = useMutation({ mutationFn: (w: Webhook) => api(`/webhooks/${w.id}`, { method: 'PATCH', json: { enabled: !w.enabled } }), onSuccess: refresh, onError: fail });
  const remove = useMutation({ mutationFn: (id: string) => api(`/webhooks/${id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Webhook deleted'); refresh(); }, onError: fail });
  const rotate = useMutation({ mutationFn: (w: Webhook) => api<{ secret: string }>(`/webhooks/${w.id}/secret`, { method: 'POST' }).then((r) => ({ name: w.name, secret: r.secret })), onSuccess: (r) => setSecret(r), onError: fail });
  const test = useMutation({ mutationFn: (id: string) => api<Delivery>(`/webhooks/${id}/test`, { method: 'POST' }), onSuccess: (d, id) => { d.status === 'succeeded' ? toast.ok(`The endpoint answered ${d.lastStatusCode}`) : toast.error(d.lastError ?? 'The test failed'); qc.invalidateQueries({ queryKey: ['webhook-deliveries', id] }); }, onError: fail });
  const groups = groupEvents(cat.data ?? []);
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); create.mutate(); };
  const flip = (name: string) => setF((s) => ({ ...s, events: s.events.includes(name) ? s.events.filter((x) => x !== name) : [...s.events, name] }));

  return (
    <div className="max-w-4xl space-y-5">
      <PageHeader title="Webhooks" />
      <p className="max-w-2xl text-sm text-mute">The panel sends a signed HTTPS request to an address you choose when something you pick happens (a deployment, a backup, a certificate…). Failed deliveries are retried for several hours; an endpoint that keeps failing is turned off. Receivers verify the signature with the secret shown once when you create the webhook (see <span className="font-mono">docs/webhooks.md</span>).</p>
      {secret && <div role="alert" className="rounded-md border border-ok/40 bg-ok/10 p-4 text-sm"><div className="font-medium">Signing secret for “{secret.name}”</div><div className="mt-1 flex items-center gap-2"><code className="break-all rounded bg-bg px-2 py-1 text-xs">{secret.secret}</code><button className="btn px-2" aria-label="Copy secret" onClick={() => { void navigator.clipboard?.writeText(secret.secret); toast.ok('Copied'); }}><Copy size={13} /></button></div><div className="mt-1 text-xs text-mute">Copy it now: it is not shown again. Anyone with it can forge requests that look like they came from the panel.</div><button className="btn mt-2 px-2" onClick={() => setSecret(null)}>I have copied it</button></div>}
      {list.isLoading ? <Skeleton className="h-20" /> : list.isError ? <ErrorBanner>{list.error instanceof Error ? list.error.message : 'Could not load webhooks'}</ErrorBanner> : list.data?.length ? <div className="card divide-y divide-line">{list.data.map((w) => { const s = endpointState(w); return (
        <div key={w.id} className="p-4">
          <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0"><div className="flex items-center gap-2 font-medium">{w.name}<span className={`text-xs font-normal ${TONE[s.tone]}`}>{s.text}</span></div>
            <div className="truncate font-mono text-xs text-mute" title="The full address is hidden because it may contain a secret">{maskUrl(w.url)}</div>
            <div className="text-xs text-mute">{w.events.length} event{w.events.length === 1 ? '' : 's'}{w.pending ? ` · ${w.pending} waiting to retry` : ''}{w.lastDeliveryAt ? ` · last delivery ${new Date(w.lastDeliveryAt).toLocaleString()}` : ' · nothing sent yet'}</div>
            {s.detail && <div className={`text-xs ${TONE[s.tone]}`}>{s.detail}</div>}</div>
            <div className="flex flex-wrap gap-1"><button className="btn px-2" onClick={() => setOpen(open === w.id ? null : w.id)}>{open === w.id ? 'Hide deliveries' : 'Deliveries'}</button>
              {canManage && <><button className="btn px-2" disabled={test.isPending} onClick={() => test.mutate(w.id)}><Play size={13} /> Send test</button>
                <button className="btn px-2" onClick={() => toggle.mutate(w)}><Power size={13} /> {w.enabled ? 'Turn off' : 'Turn on'}</button>
                <button className="btn px-2" onClick={() => rotate.mutate(w)}><KeyRound size={13} /> New secret</button>
                <button className="btn px-2 text-bad" aria-label={`Delete ${w.name}`} onClick={() => setDel(w)}><Trash2 size={13} /></button></>}</div></div>
          {open === w.id && <div className="mt-3 overflow-x-auto rounded border border-line"><Deliveries id={w.id} canManage={canManage} /></div>}
        </div>); })}</div> : <EmptyState title="No webhooks yet" />}
      {canManage && <form onSubmit={submit} className="card space-y-3 p-5"><h2 className="font-medium">New webhook</h2>
        <div className="grid gap-3 sm:grid-cols-3"><label className="text-sm font-medium">Name<input className="input mt-1" required maxLength={60} placeholder="Chat notifications" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="text-sm font-medium sm:col-span-2">Address<input className="input mt-1" required type="url" maxLength={500} placeholder="https://example.com/hooks/panel" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></label></div>
        <fieldset><legend className="mb-1 text-sm font-medium">Send when</legend><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{groups.map((g) => <div key={g.group} className="rounded border border-line p-2"><div className="mb-1 text-xs font-medium text-mute">{g.group}</div>{g.events.map((e) => <label key={e.name} className="flex items-start gap-2 text-sm" title={e.description}><input type="checkbox" className="mt-1" checked={f.events.includes(e.name)} onChange={() => flip(e.name)} /><span><span className="font-mono text-xs">{e.name}</span><span className="block text-xs text-mute">{e.description}</span></span></label>)}</div>)}</div></fieldset>
        {error && <ErrorBanner>{error}</ErrorBanner>}<button className="btn btn-primary" disabled={create.isPending || !f.events.length}>Create webhook</button></form>}
      <ConfirmDialog open={!!del} danger title="Delete this webhook?" body={del ? `“${del.name}” and its delivery history will be removed. Nothing more will be sent to it.` : ''} confirmLabel="Delete" onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del.id); setDel(null); }} />
    </div>
  );
}
