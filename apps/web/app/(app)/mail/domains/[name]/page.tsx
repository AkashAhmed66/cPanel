'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, RefreshCw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { SUMMARY_TEXT, TONE_CLASS, groupRecords, recordState, type Deliverability, type MailboxRow, type RecordsView } from '@/lib/mail';
import { toast } from '@/lib/store';

type Tab = 'dns' | 'deliverability' | 'catchall';
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');
const copy = (t: string) => { void navigator.clipboard?.writeText(t); toast.ok('Copied'); };

export default function MailDomainDetail() {
  const params = useParams<{ name: string }>(); const name = decodeURIComponent(params.name);
  const me = useMe(); const can = me.data?.permissions.includes('mail:manage') ?? false; const qc = useQueryClient(); const router = useRouter();
  const [tab, setTab] = useState<Tab>('dns'); const [confirm, setConfirm] = useState(false);
  const recs = useQuery({ queryKey: ['mail-records', name], queryFn: () => api<RecordsView>(`/mail/domains/${encodeURIComponent(name)}/records`), retry: false, refetchInterval: 15_000 });
  const remove = useMutation({ mutationFn: () => api(`/mail/domains/${encodeURIComponent(name)}?removeDns=${recs.data?.mode === 'managed'}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Domain removed'); qc.invalidateQueries({ queryKey: ['mail-domains'] }); router.replace('/mail/domains'); }, onError: fail });

  if (recs.error instanceof ApiError && recs.error.status === 404) return <EmptyState title="Mail domain not found" hint="It may have been removed." />;
  if (recs.error instanceof ApiError) return <ErrorBanner>{recs.error.message}</ErrorBanner>;
  if (!recs.data) return <Skeleton className="h-24" />;
  const tabs: [Tab, string][] = [['dns', 'DNS records'], ['deliverability', 'Deliverability'], ['catchall', 'Catch-all']];
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div><div className="text-xs text-mute"><Link href="/mail/domains" className="hover:underline">Mail domains</Link> / {name}</div><h1 className="mt-1 text-xl font-semibold tracking-tight">{name}</h1></div>
        {can && <button className="btn text-bad" onClick={() => setConfirm(true)}><Trash2 size={14} /> Remove domain</button>}
      </div>
      <div role="tablist" className="mb-5 flex gap-1 border-b border-line">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? 'border-accent font-medium text-fg' : 'border-transparent text-mute hover:text-fg'}`}>{l}</button>)}</div>
      {tab === 'dns' && <Dns name={name} v={recs.data} can={can} />}
      {tab === 'deliverability' && <Deliver name={name} />}
      {tab === 'catchall' && <CatchAll name={name} can={can} />}
      <ConfirmDialog open={confirm} danger title={`Remove ${name} from mail?`} body="The domain stops receiving mail here. Delete its mailboxes first. DNS records published for it are removed when DNS is hosted on this server." confirmLabel="Remove" onCancel={() => setConfirm(false)} onConfirm={() => { setConfirm(false); remove.mutate(); }} />
    </div>
  );
}

function Dns({ name, v, can }: { name: string; v: RecordsView; can: boolean }) {
  const qc = useQueryClient();
  const publish = useMutation({ mutationFn: () => api<RecordsView & { changed: number }>(`/mail/domains/${encodeURIComponent(name)}/publish-dns`, { method: 'POST' }), onSuccess: (r) => { toast.ok(r.changed ? `Published ${r.changed} record set${r.changed > 1 ? 's' : ''}` : 'Everything is already published'); qc.invalidateQueries({ queryKey: ['mail-records', name] }); qc.invalidateQueries({ queryKey: ['mail-domains'] }); }, onError: fail });
  const groups = groupRecords(v.records);
  return (
    <div className="space-y-4">
      {v.mode === 'managed'
        ? <div className="card flex flex-wrap items-center justify-between gap-3 p-4"><div className="text-sm"><div className="font-medium">DNS is hosted on this server ({v.hostedZone})</div><div className="text-xs text-mute">Publishing adds these records and keeps everything else in the zone.</div></div>
          {can && <button className="btn btn-primary" onClick={() => publish.mutate()} disabled={publish.isPending}><RefreshCw size={14} /> {publish.isPending ? 'Publishing…' : 'Publish DNS records'}</button>}</div>
        : <div className="card p-4 text-sm"><div className="font-medium">DNS is hosted elsewhere</div><div className="text-xs text-mute">Add each record below at your DNS provider. The status column checks the public resolvers and updates by itself.</div></div>}
      {groups.map((g) => (
        <div key={g.purpose} className="card overflow-hidden"><div className="border-b border-line bg-line/30 px-4 py-2 text-xs font-medium uppercase tracking-wider text-mute">{g.label}</div>
          <div className="divide-y divide-line">{g.records.map((r) => { const st = recordState(r); return (
            <div key={`${r.name}|${r.type}|${r.content}`} className="grid gap-2 px-4 py-3 text-sm md:grid-cols-[5rem_1fr_11rem]">
              <div className="font-mono text-xs text-mute">{r.type}</div>
              <div className="min-w-0"><div className="truncate font-mono text-xs" title={r.name}>{r.name}</div><div className="mt-1 flex items-start gap-2"><code className="block max-h-20 min-w-0 flex-1 overflow-auto break-all rounded bg-bg px-2 py-1 text-xs">{r.display}</code>
                <button className="btn px-2" aria-label={`Copy ${r.type} value`} onClick={() => copy(r.display)}><Copy size={12} /></button></div></div>
              <div className="flex items-start gap-2 text-xs"><span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${TONE_CLASS[st.tone]}`} />{st.label}</div>
            </div>); })}</div></div>))}
    </div>
  );
}

function Deliver({ name }: { name: string }) {
  const d = useQuery({ queryKey: ['mail-deliverability', name], queryFn: () => api<Deliverability>(`/mail/domains/${encodeURIComponent(name)}/deliverability`), retry: false });
  if (d.isLoading) return <Skeleton className="h-48" />;
  if (d.error) return <ErrorBanner>{d.error instanceof Error ? d.error.message : 'Could not run the checks'}</ErrorBanner>;
  const r = d.data!;
  return (
    <div className="space-y-4">
      <div role="note" className="rounded-md border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-warn"><strong className="font-medium">Not a guarantee of delivery.</strong> {r.disclaimer}</div>
      <div className="card p-4"><div className="flex items-center justify-between"><div><div className="font-medium">{SUMMARY_TEXT[r.summary]}</div><div className="text-xs text-mute">{r.failures} problem{r.failures === 1 ? '' : 's'}, {r.warnings} warning{r.warnings === 1 ? '' : 's'}</div></div>
        <button className="btn" onClick={() => d.refetch()} disabled={d.isFetching}><RefreshCw size={14} /> Check again</button></div>
        <ul className="mt-3 divide-y divide-line">{r.checks.map((c) => (
          <li key={c.id} className="flex gap-3 py-2.5 text-sm"><span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${TONE_CLASS[c.status]}`} aria-label={c.status} />
            <div><div className="font-medium">{c.label}</div><div className="text-xs text-mute">{c.detail}</div>{c.fix && c.status !== 'pass' && <div className="mt-1 text-xs">How to fix: {c.fix}</div>}</div></li>))}</ul></div>
    </div>
  );
}

function CatchAll({ name, can }: { name: string; can: boolean }) {
  const qc = useQueryClient(); const cur = useQuery({ queryKey: ['mail-catchall', name], queryFn: () => api<{ address: string | null }>(`/mail/domains/${encodeURIComponent(name)}/catch-all`), retry: false });
  const boxes = useQuery({ queryKey: ['mailboxes', name], queryFn: () => api<MailboxRow[]>(`/mail/mailboxes?domain=${encodeURIComponent(name)}`), retry: false });
  const [pick, setPick] = useState('');
  const set = useMutation({ mutationFn: (address: string | null) => api(`/mail/domains/${encodeURIComponent(name)}/catch-all`, { method: 'PUT', json: { address } }), onSuccess: () => { toast.ok('Catch-all updated'); qc.invalidateQueries({ queryKey: ['mail-catchall', name] }); }, onError: fail });
  const address = cur.data?.address ?? null;
  return (
    <div className="card space-y-3 p-5 text-sm">
      <div><div className="font-medium">Catch-all</div><p className="text-xs text-mute">Mail sent to an address in {name} that does not exist is delivered to one mailbox instead of being rejected. Catch-alls attract a lot of spam; leave it off unless you need it.</p></div>
      <div>{address ? <>Currently delivering to <span className="font-mono">{address}</span></> : <span className="text-mute">Off: unknown addresses are rejected.</span>}</div>
      {can && <div className="flex flex-wrap items-end gap-2"><label className="text-xs font-medium">Deliver to<select className="input mt-1 min-w-56" value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Choose a mailbox…</option>{(boxes.data ?? []).map((m) => <option key={m.id} value={m.email}>{m.email}</option>)}</select></label>
        <button className="btn btn-primary" disabled={!pick || set.isPending} onClick={() => set.mutate(pick)}>Turn on</button>
        {address && <button className="btn" disabled={set.isPending} onClick={() => set.mutate(null)}>Turn off</button>}</div>}
    </div>
  );
}
