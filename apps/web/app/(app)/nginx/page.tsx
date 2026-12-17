'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import type { NginxVersion } from '@/lib/domains';
import { toast } from '@/lib/store';

type Tab = 'versions' | 'config' | 'errors';

/** Generated proxy configuration: what is live, the history of every change, and a one-click way back. */
export default function NginxPage() {
  const qc = useQueryClient(); const me = useMe();
  const can = (p: string) => me.data?.permissions.includes(p) ?? false;
  const [tab, setTab] = useState<Tab>('versions'); const [open, setOpen] = useState<string | null>(null); const [rb, setRb] = useState<NginxVersion | null>(null);
  const versions = useQuery({ queryKey: ['nginx-versions'], queryFn: () => api<NginxVersion[]>('/nginx/versions'), retry: false, refetchInterval: 10000 });
  const config = useQuery({ queryKey: ['nginx-config'], enabled: tab === 'config', queryFn: () => api<Record<string, string>>('/nginx/config'), retry: false });
  const errors = useQuery({ queryKey: ['nginx-errlog'], enabled: tab === 'errors' && can('domains:manage'), queryFn: () => api<string>('/nginx/logs?kind=error&tail=300'), refetchInterval: 5000 });
  const detail = useQuery({ queryKey: ['nginx-version', open], enabled: !!open, queryFn: () => api<{ files: Record<string, string>; error: string | null }>(`/nginx/versions/${open}`) });
  const rollback = useMutation({ mutationFn: (id: string) => api(`/nginx/versions/${id}/rollback`, { method: 'POST' }), onSuccess: () => { toast.ok('Rolled back'); qc.invalidateQueries({ queryKey: ['nginx-versions'] }); qc.invalidateQueries({ queryKey: ['nginx-config'] }); }, onError: (e) => toast.error(e instanceof Error ? e.message : 'Rollback failed') });
  const reapply = useMutation({ mutationFn: () => api('/nginx/apply', { method: 'POST' }), onSuccess: () => { toast.ok('Configuration re-applied'); qc.invalidateQueries({ queryKey: ['nginx-versions'] }); }, onError: (e) => toast.error(e instanceof Error ? e.message : 'Failed') });

  return (
    <div>
      <PageHeader title="NGINX" actions={can('domains:manage') && <button className="btn" disabled={reapply.isPending} onClick={() => reapply.mutate()}>{reapply.isPending ? 'Applying…' : 'Re-apply configuration'}</button>} />
      <p className="mb-4 text-sm text-mute">Site configuration is generated from your domains. Every change is tested with <code>nginx -t</code> before a graceful reload; a rejected configuration never goes live.</p>
      <div role="tablist" className="mb-5 flex gap-1 border-b border-line">
        {([['versions', 'Version history'], ['config', 'Live configuration'], ['errors', 'Error log']] as [Tab, string][]).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? 'border-accent font-medium text-fg' : 'border-transparent text-mute hover:text-fg'}`}>{l}</button>)}
      </div>
      {versions.error instanceof ApiError && <ErrorBanner>{versions.error.message}</ErrorBanner>}

      {tab === 'versions' && (versions.isLoading ? <Skeleton className="h-24" /> : !versions.data?.length ? <EmptyState title="No changes yet" hint="Versions appear when a domain is first pointed at an application." /> :
        <div className="card divide-y divide-line">{versions.data.map((v) => (
          <div key={v.id} className="p-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(open === v.id ? null : v.id)}>
                <span className="font-medium">#{v.number}</span> <span className={`ml-2 rounded-full border px-2 py-0.5 text-xs ${v.status === 'applied' ? 'border-ok/40 text-ok' : 'border-bad/40 text-bad'}`}>{v.status === 'applied' ? 'applied' : 'rejected by nginx'}</span>
                <span className="ml-2 text-mute">{v.note}</span><div className="mt-0.5 text-xs text-mute">{new Date(v.createdAt).toLocaleString()} · {v.fileCount} site{v.fileCount === 1 ? '' : 's'}</div></button>
              {can('settings:manage') && v.status === 'applied' && <button className="btn" disabled={rollback.isPending} onClick={() => setRb(v)}><RotateCcw size={14} /> Roll back</button>}
            </div>
            {open === v.id && <div className="mt-3 space-y-2">
              {v.error && <pre className="overflow-auto rounded-md border border-bad/30 bg-bad/10 p-3 text-xs text-bad">{v.error}</pre>}
              {detail.isLoading ? <Skeleton className="h-20" /> : Object.entries(detail.data?.files ?? {}).map(([n, c]) => <div key={n}><div className="mb-1 font-mono text-xs text-mute">{n}</div><pre className="max-h-72 overflow-auto rounded-md border border-line bg-bg p-3 text-xs leading-relaxed">{c}</pre></div>)}
            </div>}
          </div>))}</div>)}

      {tab === 'config' && (config.isLoading ? <Skeleton className="h-24" /> : config.error ? <ErrorBanner>Could not read the live configuration.</ErrorBanner> : !Object.keys(config.data ?? {}).length ? <EmptyState title="No generated sites" hint="Point a domain at an application to generate one." /> :
        <div className="space-y-4">{Object.entries(config.data ?? {}).map(([n, c]) => <div key={n}><div className="mb-1 font-mono text-xs text-mute">{n}</div><pre className="max-h-96 overflow-auto rounded-md border border-line bg-bg p-3 text-xs leading-relaxed">{c}</pre></div>)}</div>)}

      {tab === 'errors' && (can('domains:manage') ? <pre className="max-h-[32rem] overflow-auto rounded-md border border-line bg-bg p-3 text-xs leading-relaxed" aria-label="nginx error log">{errors.isLoading ? 'Loading…' : errors.data || 'No errors logged.'}</pre> : <EmptyState title="Logs are limited to domain managers" />)}

      <ConfirmDialog open={!!rb} title={`Roll back to #${rb?.number}?`} body="This pushes that version's configuration live (tested first). It is a temporary revert: the next domain or certificate change regenerates the configuration from the current settings." confirmLabel="Roll back"
        onCancel={() => setRb(null)} onConfirm={() => { if (rb) rollback.mutate(rb.id); setRb(null); }} />
    </div>
  );
}
