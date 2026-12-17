'use client';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Lock, LockOpen, Plus } from 'lucide-react';
import Link from 'next/link';
import { useMe } from '@/components/shell';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { CERT_LABEL, domainTone, expiryText, expiryTone, type DomainView } from '@/lib/domains';

export default function Domains() {
  const me = useMe(); const canManage = me.data?.permissions.includes('domains:manage') ?? false;
  const list = useQuery({ queryKey: ['domains'], queryFn: () => api<DomainView[]>('/domains'), refetchInterval: 8000, retry: false });
  return (
    <div>
      <PageHeader title="Domains" actions={canManage && <Link href="/domains/new" className="btn btn-primary"><Plus size={14} /> Add domain</Link>} />
      {list.error instanceof ApiError && <ErrorBanner>{list.error.message}</ErrorBanner>}
      {list.isLoading ? <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
        : !list.data?.length ? <EmptyState title="No domains yet" hint={canManage ? 'Add a domain, prove you own it, and point it at an application with HTTPS.' : 'Ask an administrator to add one.'} />
        : <div className="card divide-y divide-line">{list.data.map((d) => (
          <div key={d.id} className="flex items-center justify-between gap-4 p-4">
            <Link href={`/domains/${d.id}`} className="min-w-0 flex-1">
              <div className="flex items-center gap-2 font-medium"><span className={`h-2 w-2 rounded-full ${domainTone(d)}`} />{d.name}
                <span className="text-xs font-normal text-mute">{d.status === 'pending' ? 'waiting for DNS verification' : d.appName ? `→ ${d.appName}` : 'not pointed at an application'}</span></div>
              <div className="mt-0.5 flex items-center gap-1.5 text-xs text-mute">
                {d.certificate ? <><Lock size={12} className="text-ok" />{CERT_LABEL[d.certificate.kind]} · <span className={expiryTone(d.certificate.daysLeft)}>{expiryText(d.certificate.daysLeft)}</span></> : <><LockOpen size={12} />No certificate (HTTP only)</>}
              </div>
            </Link>
            {d.appId && <a className="btn" href={`${d.certificate ? 'https' : 'http'}://${d.name}`} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Open</a>}
          </div>))}</div>}
    </div>
  );
}
