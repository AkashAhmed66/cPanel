'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { toast } from '@/lib/store';
import type { RegistryView } from '@/lib/apps';

const PRESETS = [{ label: 'Docker Hub', server: 'docker.io' }, { label: 'GitHub (GHCR)', server: 'ghcr.io' }, { label: 'GitLab', server: 'registry.gitlab.com' }, { label: 'Custom', server: '' }];

export default function Registries() {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', server: 'docker.io', username: '', password: '', verify: true }); const [error, setError] = useState(''); const [del, setDel] = useState<RegistryView | null>(null);
  const list = useQuery({ queryKey: ['registries'], queryFn: () => api<RegistryView[]>('/registries'), retry: false });
  const add = useMutation({
    mutationFn: () => api('/registries', { method: 'POST', json: { ...f, name: f.name || f.server } }),
    onSuccess: () => { toast.ok('Registry saved'); setF({ ...f, name: '', username: '', password: '' }); setError(''); qc.invalidateQueries({ queryKey: ['registries'] }); },
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not save'),
  });
  const remove = useMutation({ mutationFn: (id: string) => api(`/registries/${id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Registry removed'); qc.invalidateQueries({ queryKey: ['registries'] }); }, onError: (e) => toast.error(e instanceof Error ? e.message : 'Failed') });
  const preset = PRESETS.find((p) => p.server === f.server)?.server ?? '';

  return (
    <div className="max-w-3xl">
      <PageHeader title="Container registries" />
      <p className="mb-5 text-sm text-mute">Sign in to private registries so applications and compose stacks can pull private images. The right credentials are chosen automatically from the image name (for example <code>ghcr.io/org/app</code> uses the ghcr.io entry). Passwords are encrypted and never shown again.</p>
      {list.error instanceof ApiError && <ErrorBanner>{list.error.message}</ErrorBanner>}

      <form className="card mb-6 space-y-4 p-5" onSubmit={(e: FormEvent) => { e.preventDefault(); setError(''); add.mutate(); }}>
        <h2 className="font-medium">Add a registry</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium">Provider<select className="input mt-1" value={preset} onChange={(e) => setF({ ...f, server: e.target.value })}>{PRESETS.map((p) => <option key={p.label} value={p.server}>{p.label}</option>)}</select></label>
          <label className="block text-sm font-medium">Server<input className="input mt-1" required placeholder="registry.example.com:5000" value={f.server} onChange={(e) => setF({ ...f, server: e.target.value })} /></label>
          <label className="block text-sm font-medium">Username<input className="input mt-1" required autoComplete="off" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} /></label>
          <label className="block text-sm font-medium">Password or access token<input className="input mt-1" required type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>
        </div>
        <label className="block text-sm font-medium">Label <span className="font-normal text-mute">(optional)</span><input className="input mt-1" placeholder="Company GHCR" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.verify} onChange={(e) => setF({ ...f, verify: e.target.checked })} /> Test the login before saving</label>
        {error && <div role="alert" className="rounded-md border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</div>}
        <div className="flex justify-end"><button className="btn btn-primary" disabled={add.isPending}>{add.isPending ? 'Checking…' : 'Save registry'}</button></div>
      </form>

      {list.isLoading ? <Skeleton className="h-16" /> : !list.data?.length ? <EmptyState title="No registries configured" hint="Public images from Docker Hub work without signing in." /> :
        <div className="card divide-y divide-line">{list.data.map((r) => (
          <div key={r.id} className="flex items-center justify-between gap-3 p-4 text-sm">
            <div className="min-w-0"><div className="font-medium">{r.name}</div><div className="truncate text-xs text-mute">{r.server} · {r.username}</div></div>
            <button className="btn" aria-label={`Remove ${r.name}`} onClick={() => setDel(r)}><Trash2 size={14} /></button>
          </div>))}</div>}
      <ConfirmDialog open={!!del} danger title={`Remove ${del?.name}?`} body="Applications that use images from this registry will fail to pull until credentials are added again." confirmLabel="Remove"
        onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del.id); setDel(null); }} />
    </div>
  );
}
