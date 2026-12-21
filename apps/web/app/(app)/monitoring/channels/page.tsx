'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Play, Power, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { CHANNEL_FIELDS, buildChannelConfig, type Channel, type ChannelKind } from '@/lib/alerts';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');
const HINT: Record<ChannelKind, string> = {
  telegram: 'Create a bot with @BotFather, add it to the chat or channel, and use its token and the chat id. The token is stored encrypted and never shown again.',
  discord: 'In Discord: channel settings, Integrations, Webhooks, copy the webhook address. It is stored encrypted and never shown again.',
  email: 'Any SMTP server that is reachable from the internet (your provider’s, or a relay). A login is only sent over an encrypted connection. Servers on private networks are not allowed.',
};

export default function Channels() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['alert-channels'], queryFn: () => api<Channel[]>('/alerts/channels') });
  const [kind, setKind] = useState<ChannelKind>('telegram'); const [name, setName] = useState(''); const [raw, setRaw] = useState<Record<string, string>>({ security: 'starttls' }); const [error, setError] = useState(''); const [del, setDel] = useState<Channel | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['alert-channels'] });
  const create = useMutation({ mutationFn: () => api('/alerts/channels', { method: 'POST', json: { name, kind, config: buildChannelConfig(kind, raw) } }), onSuccess: () => { setName(''); setRaw({ security: 'starttls' }); setError(''); toast.ok('Channel added: send a test to check it'); refresh(); }, onError: (e) => setError(e instanceof Error ? e.message : 'Request failed') });
  const test = useMutation({ mutationFn: (id: string) => api<{ ok: boolean; error?: string }>(`/alerts/channels/${id}/test`, { method: 'POST' }), onSuccess: (r) => (r.ok ? toast.ok('Test message sent') : toast.error(r.error ?? 'The test failed')), onError: fail });
  const toggle = useMutation({ mutationFn: (c: Channel) => api(`/alerts/channels/${c.id}`, { method: 'PATCH', json: { enabled: !c.enabled } }), onSuccess: refresh, onError: fail });
  const remove = useMutation({ mutationFn: (id: string) => api(`/alerts/channels/${id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Channel deleted'); refresh(); }, onError: fail });
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); create.mutate(); };
  return (
    <div className="max-w-4xl space-y-5">
      <PageHeader title="Notification channels" actions={<Link className="btn" href="/monitoring/rules">Rules</Link>} />
      <p className="max-w-2xl text-sm text-mute">Where alerts are sent. Choose channels per rule on the Rules page. For anything else (chat tools, ticket systems, scripts) use a signed webhook under Settings → Webhooks and subscribe it to <span className="font-mono">alert.firing</span> and <span className="font-mono">alert.resolved</span>.</p>
      {list.isLoading ? <Skeleton className="h-20" /> : list.isError ? <ErrorBanner>{list.error instanceof Error ? list.error.message : 'Could not load channels'}</ErrorBanner> : list.data?.length ? <div className="card divide-y divide-line">{list.data.map((c) => (
        <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 p-4"><div><div className="flex items-center gap-2 font-medium">{c.name}<span className="text-xs font-normal text-mute">{c.kind}{c.enabled ? '' : ' · off'}</span></div><div className="text-sm text-mute">{c.description}</div></div>
          <div className="flex gap-1"><button className="btn px-2" disabled={test.isPending} onClick={() => test.mutate(c.id)}><Play size={13} /> Send test</button><button className="btn px-2" onClick={() => toggle.mutate(c)}><Power size={13} /> {c.enabled ? 'Turn off' : 'Turn on'}</button><button className="btn px-2 text-bad" aria-label={`Delete ${c.name}`} onClick={() => setDel(c)}><Trash2 size={13} /></button></div></div>))}</div> : <EmptyState title="No channels yet" />}
      <form onSubmit={submit} className="card space-y-3 p-5"><h2 className="font-medium">New channel</h2>
        <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm font-medium">Kind<select className="input mt-1" value={kind} onChange={(e) => { setKind(e.target.value as ChannelKind); setRaw({ security: 'starttls' }); }}><option value="telegram">Telegram</option><option value="discord">Discord</option><option value="email">Email (SMTP)</option></select></label>
          <label className="text-sm font-medium">Name<input className="input mt-1" required maxLength={60} placeholder="Ops chat" value={name} onChange={(e) => setName(e.target.value)} /></label></div>
        <p className="text-xs text-mute">{HINT[kind]}</p>
        <div className="grid gap-3 sm:grid-cols-2">{CHANNEL_FIELDS[kind].map((f) => <label key={f.key} className="text-sm font-medium">{f.label}{f.optional ? ' (optional)' : ''}
          {f.type === 'select' ? <select className="input mt-1" value={raw[f.key] ?? f.options![0]} onChange={(e) => setRaw({ ...raw, [f.key]: e.target.value })}>{f.options!.map((o) => <option key={o} value={o}>{o}</option>)}</select>
            : <input className="input mt-1" type={f.type === 'password' ? 'password' : f.type === 'number' ? 'number' : 'text'} autoComplete="off" required={!f.optional} placeholder={f.placeholder} value={raw[f.key] ?? ''} onChange={(e) => setRaw({ ...raw, [f.key]: e.target.value })} />}</label>)}</div>
        {error && <ErrorBanner>{error}</ErrorBanner>}<button className="btn btn-primary" disabled={create.isPending}>Add channel</button></form>
      <ConfirmDialog open={!!del} danger title="Delete this channel?" body={del ? `“${del.name}” will no longer receive alerts, and rules that used it will stop sending there.` : ''} confirmLabel="Delete" onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del.id); setDel(null); }} />
    </div>
  );
}
