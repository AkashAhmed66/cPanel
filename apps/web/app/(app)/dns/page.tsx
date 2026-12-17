'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import type { DnsStatus, ZoneInfo } from '@/lib/dns';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

export default function DnsZones() {
  const qc = useQueryClient(); const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const [name, setName] = useState(''); const [error, setError] = useState(''); const [del, setDel] = useState<ZoneInfo | null>(null);
  const status = useQuery({ queryKey: ['dns-status'], queryFn: () => api<DnsStatus>('/dns/status'), refetchInterval: 15000 });
  const zones = useQuery({ queryKey: ['dns-zones'], queryFn: () => api<ZoneInfo[]>('/dns/zones'), retry: false, refetchInterval: 15000 });
  const create = useMutation({ mutationFn: () => api('/dns/zones', { method: 'POST', json: { name } }), onSuccess: () => { toast.ok('Zone created'); setName(''); setError(''); qc.invalidateQueries({ queryKey: ['dns-zones'] }); }, onError: (e) => setError(e instanceof Error ? e.message : 'Failed') });
  const remove = useMutation({ mutationFn: (z: string) => api(`/dns/zones/${z}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Zone deleted'); qc.invalidateQueries({ queryKey: ['dns-zones'] }); }, onError: fail });
  const down = zones.error instanceof ApiError && zones.error.status === 503;

  return (
    <div className="max-w-4xl">
      <PageHeader title="DNS" />
      <p className="mb-5 text-sm text-mute">Host your domains&apos; DNS on this server with PowerDNS. Point your registrar&apos;s nameservers here (see each zone&apos;s Delegation tab), then manage every record from the panel.</p>
      {down && <div className="mb-4"><ErrorBanner>The DNS server is not reachable. {status.data?.error ?? ''}</ErrorBanner></div>}
      {can('domains:manage') && <form className="card mb-5 flex flex-wrap items-end gap-3 p-4" onSubmit={(e: FormEvent) => { e.preventDefault(); setError(''); create.mutate(); }}>
        <label className="min-w-64 flex-1 text-sm font-medium">New zone<input className="input mt-1" required placeholder="example.com" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <button className="btn btn-primary" disabled={create.isPending || down}><Plus size={14} /> {create.isPending ? 'Creating…' : 'Create zone'}</button>
        {error && <div role="alert" className="w-full text-sm text-bad">{error}</div>}
      </form>}
      {zones.isLoading ? <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
        : !zones.data?.length ? <EmptyState title="No zones yet" hint="Create a zone for a domain you want to host here." />
        : <div className="card divide-y divide-line">{zones.data.map((z) => (
          <div key={z.name} className="flex items-center justify-between gap-3 p-4">
            <Link href={`/dns/${z.name}`} className="min-w-0 flex-1"><div className="font-medium">{z.name}</div><div className="text-xs text-mute">{z.kind} · serial {z.serial}</div></Link>
            {can('domains:manage') && <button className="btn" aria-label={`Delete ${z.name}`} onClick={() => setDel(z)}><Trash2 size={14} /></button>}
          </div>))}</div>}
      {can('domains:view') && status.data && <Settings status={status.data} canEdit={can('settings:manage')} />}
      <ConfirmDialog open={!!del} danger title={`Delete the zone ${del?.name}?`} body="All of its records are removed and the domain stops resolving from this server. This cannot be undone." confirmLabel="Delete zone"
        onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del.name); setDel(null); }} />
    </div>
  );
}

function Settings({ status, canEdit }: { status: DnsStatus; canEdit: boolean }) {
  const qc = useQueryClient();
  const [ns, setNs] = useState(status.nameservers.join('\n')); const [host, setHost] = useState(status.hostmaster ?? ''); const [err, setErr] = useState('');
  const save = useMutation({
    mutationFn: () => api('/dns/settings', { method: 'PUT', json: { nameservers: ns.split(/\s+/).filter(Boolean), hostmaster: host.trim() || null } }),
    onSuccess: () => { toast.ok('Saved. New zones will use these nameservers.'); setErr(''); qc.invalidateQueries({ queryKey: ['dns-status'] }); }, onError: (e) => setErr(e instanceof Error ? e.message : 'Failed'),
  });
  return (
    <form className="card mt-6 space-y-3 p-5 text-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      <h2 className="font-medium">Nameserver settings</h2>
      <p className="text-xs text-mute">Used for new zones. Leave the list empty to use <code>ns1.&lt;zone&gt;</code>. {status.publicIp ? <>This server&apos;s address is <b>{status.publicIp}</b>, used for nameserver address records.</> : 'Set PANEL_PUBLIC_IP so in-zone nameservers get an address record automatically.'}</p>
      <label className="block font-medium">Nameservers <span className="font-normal text-mute">(one per line)</span><textarea className="input mt-1 h-20 font-mono text-xs" disabled={!canEdit} placeholder={'ns1.example.com\nns2.example.com'} value={ns} onChange={(e) => setNs(e.target.value)} /></label>
      <label className="block font-medium">Hostmaster email<input className="input mt-1" disabled={!canEdit} placeholder="hostmaster@example.com" value={host} onChange={(e) => setHost(e.target.value)} /></label>
      {err && <div role="alert" className="text-bad">{err}</div>}
      {canEdit && <div className="flex justify-end"><button className="btn" disabled={save.isPending}>Save</button></div>}
    </form>
  );
}
