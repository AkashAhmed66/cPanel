'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Database, Search, Zap, BarChart3, FileJson, HardDrive } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { CATEGORY_LABEL, groupEngines, suggestDbName, type DbView, type EngineInfo } from '@/lib/databases';
import { toast } from '@/lib/store';

const ICON = { relational: Database, document: FileJson, keyvalue: Zap, analytics: BarChart3, search: Search } as const;

export default function NewDatabase() {
  const router = useRouter();
  const engines = useQuery({ queryKey: ['db-engines'], queryFn: () => api<EngineInfo[]>('/databases/engines') });
  const [engine, setEngine] = useState<EngineInfo | null>(null);
  const [f, setF] = useState({ name: '', version: '', database: '', memoryMb: '', external: false }); const [error, setError] = useState(''); const [confirmExt, setConfirmExt] = useState(false);
  const pick = (e: EngineInfo) => { setEngine(e); setF((x) => ({ ...x, version: e.defaultVersion, memoryMb: '' })); };
  const create = useMutation({
    mutationFn: () => api<DbView>('/databases', { method: 'POST', json: { name: f.name, engine: engine!.id, version: f.version, ...(f.database ? { database: f.database } : {}), ...(f.memoryMb ? { memoryMb: Number(f.memoryMb) } : {}), externalAccess: f.external } }),
    onSuccess: (d) => { toast.ok('Creating the database…'); router.push(`/databases/${d.id}`); }, onError: (e) => setError(e instanceof Error ? e.message : 'Could not create the database'),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); if (f.external && !confirmExt) return setError('Please confirm the external access warning.'); create.mutate(); };
  const groups = groupEngines(engines.data ?? []);

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="New database" />
      <form onSubmit={submit} className="space-y-6">
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Engine</legend>
          {engines.isLoading ? <Skeleton className="h-32" /> : <div className="space-y-4">{groups.map((g) => (
            <div key={g.category}><div className="mb-1.5 text-xs font-medium uppercase tracking-wider text-mute">{CATEGORY_LABEL[g.category]}</div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{g.engines.map((e) => { const Icon = ICON[e.category] ?? HardDrive; return (
                <button type="button" key={e.id} aria-pressed={engine?.id === e.id} onClick={() => pick(e)} className={`card p-3 text-left transition hover:border-accent ${engine?.id === e.id ? 'border-accent ring-1 ring-accent' : ''}`}>
                  <Icon size={16} className="text-accent" /><div className="mt-1.5 font-medium">{e.name}</div><div className="mt-0.5 text-xs text-mute">{e.description}</div></button>); })}</div></div>))}</div>}
        </fieldset>

        {engine && <div className="card space-y-4 p-5">
          <label className="block text-sm font-medium">Name<input className="input mt-1" required maxLength={60} placeholder="Shop database" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-medium">Version<select className="input mt-1" value={f.version} onChange={(e) => setF({ ...f, version: e.target.value })}>{engine.versions.map((v) => <option key={v} value={v}>{v}{v === engine.defaultVersion ? ' (recommended)' : ''}</option>)}</select></label>
            <label className="block text-sm font-medium">Memory limit, MB <span className="font-normal text-mute">(min {engine.minMemoryMb})</span><input className="input mt-1" type="number" min={engine.minMemoryMb} placeholder={String(engine.memoryMb)} value={f.memoryMb} onChange={(e) => setF({ ...f, memoryMb: e.target.value })} /></label>
          </div>
          {engine.database && <label className="block text-sm font-medium">Initial database name<input className="input mt-1 font-mono" pattern="[a-z][a-z0-9_]{0,30}" placeholder={suggestDbName(f.name) || 'shop'} value={f.database} onChange={(e) => setF({ ...f, database: e.target.value })} />
            <span className="mt-1 block text-xs font-normal text-mute">Lowercase letters, digits and underscores.</span></label>}
          <div className="space-y-2">
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={f.external} onChange={(e) => { setF({ ...f, external: e.target.checked }); setConfirmExt(false); }} /><span>Allow connections from outside this server<span className="block text-xs text-mute">Off by default: only applications on this server can reach the database.</span></span></label>
            {f.external && <label className="flex items-start gap-2 rounded-md border border-warn/40 bg-warn/10 p-3 text-xs"><input type="checkbox" className="mt-0.5" checked={confirmExt} onChange={(e) => setConfirmExt(e.target.checked)} /><span>I understand this publishes the database on a public port. Docker can bypass host firewalls such as <code>ufw</code>, so restrict access at your cloud provider&apos;s firewall too and use the strong generated password.</span></label>}
          </div>
          {engine.capabilities.backup === 'volume' && <p className="rounded-md border border-line p-3 text-xs text-mute">{engine.name} is backed up by copying its data while it is briefly stopped, so expect a short interruption during each backup.</p>}
          {engine.capabilities.users === 'none' && <p className="rounded-md border border-line p-3 text-xs text-mute">{engine.name} uses a single admin credential; applications linked to it receive that credential.</p>}
        </div>}

        {error && <div role="alert" className="rounded-md border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</div>}
        <div className="flex justify-end gap-2"><button type="button" className="btn" onClick={() => router.back()}>Cancel</button><button className="btn btn-primary" disabled={!engine || create.isPending}>{create.isPending ? 'Creating…' : 'Create database'}</button></div>
      </form>
    </div>
  );
}
