'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { ageText, groupScopes } from '@/lib/backups';
import { toast } from '@/lib/store';

interface Token { id: string; name: string; prefix: string; scopes: string[]; expiresAt: string | null; lastUsedAt: string | null; rateLimit: number; status: 'active' | 'expired' | 'revoked' }
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

export default function Tokens() {
  const me = useMe(); const qc = useQueryClient();
  const list = useQuery({ queryKey: ['tokens'], queryFn: () => api<Token[]>('/tokens'), retry: false });
  const [f, setF] = useState({ name: '', days: '90', rate: '120', scopes: [] as string[] }); const [error, setError] = useState(''); const [secret, setSecret] = useState<{ name: string; token: string } | null>(null);
  const groups = groupScopes(me.data?.permissions ?? []);
  const create = useMutation({ mutationFn: () => api<{ token: string; name: string }>('/tokens', { method: 'POST', json: { name: f.name, scopes: f.scopes, expiresInDays: Number(f.days) || 90, rateLimit: Number(f.rate) || 120 } }), onSuccess: (r) => { setSecret({ name: r.name, token: r.token }); setF({ ...f, name: '', scopes: [] }); setError(''); qc.invalidateQueries({ queryKey: ['tokens'] }); }, onError: (e) => setError(e instanceof Error ? e.message : 'Could not create the token') });
  const revoke = useMutation({ mutationFn: (id: string) => api(`/tokens/${id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Token revoked'); qc.invalidateQueries({ queryKey: ['tokens'] }); }, onError: fail });
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); create.mutate(); };
  return (
    <div className="max-w-4xl space-y-5">
      <PageHeader title="API tokens" />
      <p className="max-w-2xl text-sm text-mute">For scripts and other programs: <span className="font-mono">Authorization: Bearer pnl_…</span>. A token can do only what you pick below (never more than you can do yourself), expires, is rate limited, and stops working when you lose a permission or your account is disabled. The interactive API documentation is at <a className="text-accent hover:underline" href="/api/docs" target="_blank" rel="noreferrer">/api/docs</a>.</p>
      {secret && <div role="alert" className="rounded-md border border-ok/40 bg-ok/10 p-4 text-sm"><div className="font-medium">Token “{secret.name}”</div><div className="mt-1 flex items-center gap-2"><code className="break-all rounded bg-bg px-2 py-1 text-xs">{secret.token}</code><button className="btn px-2" aria-label="Copy token" onClick={() => { void navigator.clipboard?.writeText(secret.token); toast.ok('Copied'); }}><Copy size={12} /></button></div><p className="mt-2 text-xs text-mute">This is the only time it is shown. Store it somewhere safe.</p><button className="btn mt-2" onClick={() => setSecret(null)}>Done</button></div>}
      {list.isLoading ? <Skeleton className="h-20" /> : list.data?.length ? <div className="card divide-y divide-line">{list.data.map((t) => (
        <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 p-4"><div className="min-w-0"><div className="flex items-center gap-2 font-medium">{t.name}<span className="font-mono text-xs font-normal text-mute">{t.prefix}…</span><span className={`rounded border px-1.5 text-xs font-normal ${t.status === 'active' ? 'border-ok/40 text-ok' : 'border-line text-mute'}`}>{t.status}</span></div>
          <div className="mt-0.5 truncate text-xs text-mute">{t.scopes.join(', ')}</div><div className="text-xs text-mute">expires {t.expiresAt ? new Date(t.expiresAt).toLocaleDateString() : 'never'} · last used {ageText(t.lastUsedAt)} · {t.rateLimit} requests a minute</div></div>
          {t.status === 'active' && <button className="btn px-2 text-bad" aria-label={`Revoke ${t.name}`} onClick={() => revoke.mutate(t.id)}><Trash2 size={13} /> Revoke</button>}</div>))}</div> : <EmptyState title="No tokens" />}
      <form onSubmit={submit} className="card space-y-3 p-5"><h2 className="font-medium">New token</h2>
        <div className="grid gap-3 sm:grid-cols-3"><label className="text-sm font-medium sm:col-span-1">Name<input className="input mt-1" required maxLength={60} placeholder="deploy script" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="text-sm font-medium">Expires in, days<input className="input mt-1" type="number" min={1} max={365} value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} /></label>
          <label className="text-sm font-medium">Requests per minute<input className="input mt-1" type="number" min={1} max={1200} value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} /></label></div>
        <fieldset><legend className="mb-1 text-sm font-medium">Allowed to</legend><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{groups.map((g) => <div key={g.area} className="rounded border border-line p-2"><div className="mb-1 text-xs font-medium uppercase tracking-wider text-mute">{g.area}</div>{g.scopes.map((s) => <label key={s} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.scopes.includes(s)} onChange={(e) => setF({ ...f, scopes: e.target.checked ? [...f.scopes, s] : f.scopes.filter((x) => x !== s) })} />{s.split(':')[1]}</label>)}</div>)}</div></fieldset>
        {error && <ErrorBanner>{error}</ErrorBanner>}<button className="btn btn-primary" disabled={create.isPending || !f.scopes.length}>Create token</button></form>
    </div>
  );
}
