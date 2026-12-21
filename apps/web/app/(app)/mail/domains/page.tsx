'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import type { MailDomainRow, MailStatus } from '@/lib/mail';
import { toast } from '@/lib/store';

export default function MailDomains() {
  const me = useMe(); const can = me.data?.permissions.includes('mail:manage') ?? false; const qc = useQueryClient(); const router = useRouter();
  const [name, setName] = useState(''); const [error, setError] = useState('');
  const status = useQuery({ queryKey: ['mail-status'], queryFn: () => api<MailStatus>('/mail/status'), retry: false });
  const running = status.data?.installed && status.data.status === 'running';
  const list = useQuery({ queryKey: ['mail-domains'], enabled: !!running, queryFn: () => api<MailDomainRow[]>('/mail/domains'), retry: false });
  const add = useMutation({
    mutationFn: () => api('/mail/domains', { method: 'POST', json: { name } }),
    onSuccess: () => { toast.ok('Domain added. Next, publish its DNS records.'); qc.invalidateQueries({ queryKey: ['mail-domains'] }); router.push(`/mail/domains/${encodeURIComponent(name.trim().toLowerCase())}`); },
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not add the domain'),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); add.mutate(); };
  return (
    <div>
      <PageHeader title="Mail domains" />
      {status.data && !status.data.installed && <EmptyState title="The mail server is not installed" hint="Install it from the Email overview first." />}
      {status.data?.installed && !running && <ErrorBanner>The mail server is {status.data.status}. Domains are available once it is running.</ErrorBanner>}
      {running && <>
        {can && <form onSubmit={submit} className="card mb-5 flex flex-wrap items-end gap-3 p-4">
          <label className="min-w-64 flex-1 text-sm font-medium">Add a domain for email<input className="input mt-1" required placeholder="example.com" value={name} onChange={(e) => setName(e.target.value)} /></label>
          <button className="btn btn-primary" disabled={add.isPending}><Plus size={14} /> Add domain</button>
          {error && <div className="w-full"><ErrorBanner>{error}</ErrorBanner></div>}
        </form>}
        {list.error instanceof ApiError && <ErrorBanner>{list.error.message}</ErrorBanner>}
        {list.isLoading ? <Skeleton className="h-24" /> : !list.data?.length ? <EmptyState title="No mail domains yet" hint="Add the domain you want addresses on, such as example.com." />
          : <div className="card divide-y divide-line">{list.data.map((d) => (
            <Link key={d.name} href={`/mail/domains/${encodeURIComponent(d.name)}`} className="flex items-center justify-between gap-4 p-4 hover:bg-hover/70">
              <div><div className="font-medium">{d.name}</div><div className="text-xs text-mute">{d.hostedZone ? 'DNS is hosted here' : 'DNS is hosted elsewhere: records are added by hand'}</div></div>
              <span className={`rounded border px-2 py-0.5 text-xs ${d.dnsPublished ? 'border-ok/40 text-ok' : 'border-line text-mute'}`}>{d.dnsPublished ? 'DNS published' : 'DNS not published'}</span>
            </Link>))}</div>}
      </>}
    </div>
  );
}
