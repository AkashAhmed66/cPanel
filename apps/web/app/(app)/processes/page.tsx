'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import type { ContainerSummary, TopInfo } from '@panel/shared';

export default function Processes() {
  const list = useQuery({ queryKey: ['docker-containers'], queryFn: () => api<ContainerSummary[]>('/docker/containers'), refetchInterval: 10_000, retry: false });
  const [open, setOpen] = useState<string | null>(null);
  const ports = (list.data ?? []).flatMap((c) => c.ports.filter((p) => p.public).map((p) => ({ host: p.public!, container: p.private, type: p.type, name: c.name, state: c.state })));
  const clash = new Set(ports.map((p) => `${p.host}/${p.type}`).filter((k, i, a) => a.indexOf(k) !== i));
  return (
    <div className="space-y-6">
      <PageHeader title="Processes & ports" />
      <p className="max-w-2xl text-sm text-mute">What is running inside the containers on this host, and which ports they publish. Processes of the host itself are not visible to the panel.</p>
      {list.error instanceof ApiError && <ErrorBanner>{list.error.message}</ErrorBanner>}
      {list.isLoading ? <Skeleton className="h-32" /> : <>
        <section><h2 className="mb-2 font-medium">Published ports</h2>
          {!ports.length ? <EmptyState title="No published ports" hint="Containers are only reachable on Docker's private networks." />
            : <div className="card overflow-x-auto"><table className="w-full text-sm"><thead className="border-b border-line text-left text-xs text-mute"><tr><th className="px-4 py-2">Host port</th><th className="px-4 py-2">Container</th><th className="px-4 py-2">Maps to</th></tr></thead>
              <tbody className="divide-y divide-line">{ports.sort((a, b) => a.host - b.host).map((p, i) => <tr key={i}><td className="px-4 py-2 font-mono">{p.host}/{p.type}{clash.has(`${p.host}/${p.type}`) && <span className="ml-2 rounded border border-warn px-1 text-xs text-warn">conflict</span>}</td><td className="px-4 py-2">{p.name} <span className="text-xs text-mute">{p.state}</span></td><td className="px-4 py-2 font-mono text-xs">{p.container}</td></tr>)}</tbody></table></div>}
        </section>
        <section><h2 className="mb-2 font-medium">Processes</h2>
          <div className="card divide-y divide-line">{(list.data ?? []).filter((c) => c.state === 'running').map((c) => (
            <div key={c.id}><button className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-hover/70" aria-expanded={open === c.name} onClick={() => setOpen(open === c.name ? null : c.name)}><span className="font-medium">{c.name}</span><span className="text-xs text-mute">{c.image}</span></button>
              {open === c.name && <Top name={c.name} />}</div>))}</div>
        </section></>}
    </div>
  );
}

function Top({ name }: { name: string }) {
  const t = useQuery({ queryKey: ['docker-top', name], queryFn: () => api<TopInfo>(`/docker/containers/${encodeURIComponent(name)}/top`), refetchInterval: 5000, retry: false });
  if (t.isLoading) return <div className="px-4 pb-3"><Skeleton className="h-16" /></div>;
  if (t.error || !t.data) return <div className="px-4 pb-3 text-xs text-mute">Could not read the process list.</div>;
  return <div className="overflow-x-auto px-4 pb-3"><table className="w-full text-xs"><thead className="text-left text-mute"><tr>{t.data.titles.map((h) => <th key={h} className="py-1 pr-4">{h}</th>)}</tr></thead>
    <tbody>{t.data.processes.map((p, i) => <tr key={i} className="border-t border-line">{p.map((c, j) => <td key={j} className="max-w-md truncate py-1 pr-4 font-mono" title={c}>{c}</td>)}</tr>)}</tbody></table></div>;
}
