'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useMe } from '@/components/shell';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { CERT_LABEL, expiryText, expiryTone, type CertView } from '@/lib/domains';
import { toast } from '@/lib/store';

/** Certificate overview. Only public metadata is ever shown; private keys never leave the server. */
export default function SslDashboard() {
  const qc = useQueryClient(); const me = useMe(); const canManage = me.data?.permissions.includes('domains:manage') ?? false;
  const certs = useQuery({ queryKey: ['certs'], queryFn: () => api<CertView[]>('/certificates'), refetchInterval: 15000, retry: false });
  const renew = useMutation({ mutationFn: (id: string) => api(`/certificates/${id}/renew`, { method: 'POST' }), onSuccess: () => { toast.ok('Certificate renewed'); qc.invalidateQueries({ queryKey: ['certs'] }); }, onError: (e) => toast.error(e instanceof Error ? e.message : 'Renewal failed') });
  const list = certs.data ?? [];
  const expiring = list.filter((c) => c.status === 'active' && c.daysLeft <= 14);
  const failing = list.filter((c) => c.lastRenewError);
  return (
    <div>
      <PageHeader title="SSL certificates" />
      {certs.error instanceof ApiError && <ErrorBanner>{certs.error.message}</ErrorBanner>}
      {(expiring.length > 0 || failing.length > 0) && <div className="mb-4 space-y-2">
        {expiring.length > 0 && <ErrorBanner>{expiring.length} certificate{expiring.length > 1 ? 's' : ''} expire within 14 days: {expiring.map((c) => c.domain).join(', ')}.</ErrorBanner>}
        {failing.map((c) => <ErrorBanner key={c.id}>Automatic renewal of {c.domain} failed: {c.lastRenewError}</ErrorBanner>)}
      </div>}
      {certs.isLoading ? <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
        : !list.length ? <EmptyState title="No certificates yet" hint="Add a domain and enable HTTPS to see certificates here." />
        : <div className="card overflow-hidden"><table className="w-full text-sm"><thead className="border-b border-line text-left text-xs text-mute"><tr><th className="p-3">Domain</th><th>Type</th><th>Issuer</th><th>Expires</th><th>Auto-renew</th><th className="pr-3 text-right">Actions</th></tr></thead><tbody>
          {list.map((c) => (
            <tr key={c.id} className="border-b border-line last:border-0">
              <td className="p-3 font-medium">{c.domain}{c.status === 'revoked' && <span className="ml-2 text-xs text-bad">revoked</span>}</td>
              <td>{CERT_LABEL[c.kind]}</td><td className="text-mute">{c.issuer}</td>
              <td><span className={expiryTone(c.daysLeft)}>{expiryText(c.daysLeft)}</span><div className="text-xs text-mute">{new Date(c.notAfter).toLocaleDateString()}</div></td>
              <td>{c.kind === 'custom' ? <span className="text-xs text-mute">manual</span> : c.autoRenew ? 'On' : 'Off'}{c.lastRenewAt && <div className="text-xs text-mute">last {new Date(c.lastRenewAt).toLocaleDateString()}</div>}</td>
              <td className="pr-3 text-right"><div className="flex justify-end gap-1">
                {canManage && c.kind !== 'custom' && c.status === 'active' && <button className="btn" disabled={renew.isPending} onClick={() => renew.mutate(c.id)}><RefreshCw size={14} /> Renew</button>}
                <Link className="btn" href="/domains">Domains</Link></div></td>
            </tr>))}
        </tbody></table></div>}
    </div>
  );
}
