'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOff, CheckCircle2 } from 'lucide-react';
import Link from 'next/link';
import { useMe } from '@/components/shell';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { SEVERITY_TONE, isSilenced, sinceText, type Alert, type AlertList, type Rule } from '@/lib/alerts';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

function Row({ a, canManage, onSilence, onUnsilence }: { a: Alert; canManage: boolean; onSilence: (id: string, minutes: number) => void; onUnsilence: (id: string) => void }) {
  const failed = a.notifications.filter((n) => n.status === 'dead');
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 p-4">
      <div className="min-w-0"><div className="flex items-center gap-2"><span className={`rounded border px-1.5 py-0.5 text-xs font-medium ${SEVERITY_TONE[a.severity]}`}>{a.severity}</span><span className="font-medium">{a.rule}</span>{isSilenced(a) && <span className="inline-flex items-center gap-1 text-xs text-mute"><BellOff size={12} /> silenced until {new Date(a.silencedUntil!).toLocaleTimeString()}</span>}</div>
        <div className="mt-0.5 text-sm">{a.summary}</div>
        <div className="text-xs text-mute">{a.state === 'resolved' ? `resolved ${new Date(a.resolvedAt!).toLocaleString()}, lasted ${sinceText(a.firedAt ?? a.startedAt, new Date(a.resolvedAt!).getTime())}` : a.state === 'pending' ? `waiting: started ${sinceText(a.startedAt)} ago` : `firing for ${sinceText(a.firedAt ?? a.startedAt)}`}</div>
        {failed.length > 0 && <div className="text-xs text-bad">A notification could not be delivered: {failed[0].lastError}</div>}</div>
      {canManage && a.state === 'firing' && (isSilenced(a) ? <button className="btn px-2" onClick={() => onUnsilence(a.id)}>Unsilence</button> : (
        <label className="text-xs text-mute">Silence <select className="input ml-1 w-auto py-1" aria-label={`Silence ${a.rule}`} defaultValue="" onChange={(e) => { if (e.target.value) onSilence(a.id, Number(e.target.value)); e.target.value = ''; }}><option value="">…</option><option value="60">1 hour</option><option value="360">6 hours</option><option value="1440">24 hours</option></select></label>))}
    </div>
  );
}

export default function Monitoring() {
  const me = useMe(); const qc = useQueryClient(); const canManage = me.data?.permissions.includes('alerts:manage') ?? false;
  const list = useQuery({ queryKey: ['alerts'], queryFn: () => api<AlertList>('/alerts'), refetchInterval: 15000 });
  const rules = useQuery({ queryKey: ['alert-rules'], queryFn: () => api<Rule[]>('/alerts/rules') });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['alerts'] }); qc.invalidateQueries({ queryKey: ['alerts-summary'] }); };
  const silence = useMutation({ mutationFn: (v: { id: string; minutes: number }) => api(`/alerts/${v.id}/silence`, { method: 'POST', json: { minutes: v.minutes } }), onSuccess: refresh, onError: fail });
  const unsilence = useMutation({ mutationFn: (id: string) => api(`/alerts/${id}/silence`, { method: 'DELETE' }), onSuccess: refresh, onError: fail });
  const recommended = useMutation({ mutationFn: () => api<{ created: number }>('/alerts/rules/recommended', { method: 'POST' }), onSuccess: (r) => { toast.ok(`${r.created} rule${r.created === 1 ? '' : 's'} added`); qc.invalidateQueries({ queryKey: ['alert-rules'] }); }, onError: fail });
  const d = list.data;
  return (
    <div className="max-w-4xl space-y-5">
      <PageHeader title="Alerts" actions={<><Link className="btn" href="/monitoring/rules">Rules</Link>{canManage && <Link className="btn" href="/monitoring/channels">Channels</Link>}</>} />
      {list.isLoading ? <Skeleton className="h-24" /> : list.isError ? <ErrorBanner>{list.error instanceof Error ? list.error.message : 'Could not load alerts'}</ErrorBanner> : <>
        {rules.data && rules.data.length === 0 && <div className="card flex flex-wrap items-center justify-between gap-3 p-4"><div><div className="font-medium">No alert rules yet</div><div className="text-sm text-mute">Nothing is being watched. The recommended set covers CPU, memory, disks, containers, websites, certificates, backups and the host agent. It shows alerts here until you add a channel (Telegram, Discord, email).</div></div>{canManage && <button className="btn btn-primary" disabled={recommended.isPending} onClick={() => recommended.mutate()}>Create recommended rules</button>}</div>}
        {d && d.firing.length === 0 && d.pending.length === 0 && rules.data && rules.data.length > 0 && <div className="flex items-center gap-2 rounded-md border border-ok/40 bg-ok/10 p-4 text-sm text-ok"><CheckCircle2 size={16} /> Nothing is firing.</div>}
        {d && d.firing.length > 0 && <section><h2 className="mb-2 text-sm font-medium text-mute">Firing</h2><div className="card divide-y divide-line">{d.firing.map((a) => <Row key={a.id} a={a} canManage={canManage} onSilence={(id, minutes) => silence.mutate({ id, minutes })} onUnsilence={(id) => unsilence.mutate(id)} />)}</div></section>}
        {d && d.pending.length > 0 && <section><h2 className="mb-2 text-sm font-medium text-mute">Starting (not yet long enough to alert)</h2><div className="card divide-y divide-line">{d.pending.map((a) => <Row key={a.id} a={a} canManage={false} onSilence={() => undefined} onUnsilence={() => undefined} />)}</div></section>}
        <section><h2 className="mb-2 text-sm font-medium text-mute">Recently resolved</h2>{d && d.resolved.length ? <div className="card divide-y divide-line">{d.resolved.map((a) => <Row key={a.id} a={a} canManage={false} onSilence={() => undefined} onUnsilence={() => undefined} />)}</div> : <EmptyState title="Nothing resolved recently" />}</section>
      </>}
    </div>
  );
}
