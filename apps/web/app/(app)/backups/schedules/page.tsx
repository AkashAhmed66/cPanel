'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { ITEMS, SCHEDULE_PRESETS, ageText, describeCron, describeRetention, type BackupSchedule, type BackupTarget } from '@/lib/backups';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

export default function Schedules() {
  const me = useMe(); const can = me.data?.permissions.includes('backups:manage') ?? false; const qc = useQueryClient();
  const list = useQuery({ queryKey: ['backup-schedules'], queryFn: () => api<BackupSchedule[]>('/backups/schedules'), retry: false });
  const targets = useQuery({ queryKey: ['backup-targets'], queryFn: () => api<BackupTarget[]>('/backups/targets'), retry: false });
  const [f, setF] = useState({ name: '', cron: SCHEDULE_PRESETS[0].cron, targetId: '', keepLast: '7', keepDays: '', verify: true, items: ['panel', 'apps', 'databases', 'dns'] }); const [error, setError] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['backup-schedules'] });
  const create = useMutation({ mutationFn: () => api('/backups/schedules', { method: 'POST', json: { name: f.name, cron: f.cron, targetId: f.targetId || targets.data?.[0]?.id, items: f.items, keepLast: Number(f.keepLast) || 7, keepDays: f.keepDays ? Number(f.keepDays) : null, verify: f.verify } }), onSuccess: () => { toast.ok('Schedule saved'); setF({ ...f, name: '' }); setError(''); refresh(); }, onError: (e) => setError(e instanceof Error ? e.message : 'Could not save') });
  const toggle = useMutation({ mutationFn: (s: BackupSchedule) => api(`/backups/schedules/${s.id}`, { method: 'PATCH', json: { enabled: !s.enabled } }), onSuccess: refresh, onError: fail });
  const remove = useMutation({ mutationFn: (id: string) => api(`/backups/schedules/${id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Schedule removed'); refresh(); }, onError: fail });
  const tname = (id: string) => targets.data?.find((t) => t.id === id)?.name ?? '—';
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); create.mutate(); };
  return (
    <div className="max-w-4xl space-y-5">
      <PageHeader title="Backup schedules" actions={<Link className="btn" href="/backups">Back to backups</Link>} />
      {list.error instanceof ApiError && <ErrorBanner>{list.error.message}</ErrorBanner>}
      {list.isLoading ? <Skeleton className="h-20" /> : list.data?.length ? <div className="card divide-y divide-line">{list.data.map((s) => (
        <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 p-4"><div><div className="flex items-center gap-2 font-medium">{s.name}{!s.enabled && <span className="rounded border border-line px-1.5 text-xs font-normal text-mute">off</span>}</div>
          <div className="text-xs text-mute">{describeCron(s.cron)} · to {tname(s.targetId)} · {s.items.join(', ')}</div><div className="text-xs text-mute">{describeRetention(s)} · last run {ageText(s.lastRunAt)}</div></div>
          {can && <div className="flex gap-2"><button className="btn" onClick={() => toggle.mutate(s)}>{s.enabled ? 'Turn off' : 'Turn on'}</button><button className="btn px-2 text-bad" aria-label={`Delete ${s.name}`} onClick={() => remove.mutate(s.id)}><Trash2 size={13} /></button></div>}</div>))}</div> : <EmptyState title="No schedules" hint="Without one, backups only happen when you start them." />}
      {can && (targets.data?.length ? <form onSubmit={submit} className="card space-y-3 p-5"><h2 className="font-medium">New schedule</h2>
        <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm font-medium">Name<input className="input mt-1" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="text-sm font-medium">Back up to<select className="input mt-1" value={f.targetId || targets.data[0].id} onChange={(e) => setF({ ...f, targetId: e.target.value })}>{targets.data.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label className="text-sm font-medium">When (UTC)<select className="input mt-1" value={SCHEDULE_PRESETS.some((p) => p.cron === f.cron) ? f.cron : 'custom'} onChange={(e) => e.target.value !== 'custom' && setF({ ...f, cron: e.target.value })}>{SCHEDULE_PRESETS.map((p) => <option key={p.cron} value={p.cron}>{p.label}</option>)}<option value="custom">Custom…</option></select></label>
          <label className="text-sm font-medium">Cron expression<input className="input mt-1 font-mono" value={f.cron} onChange={(e) => setF({ ...f, cron: e.target.value })} /></label>
          <label className="text-sm font-medium">Keep the last<input className="input mt-1" type="number" min={1} max={365} value={f.keepLast} onChange={(e) => setF({ ...f, keepLast: e.target.value })} /></label>
          <label className="text-sm font-medium">and nothing older than, days (optional)<input className="input mt-1" type="number" min={1} value={f.keepDays} onChange={(e) => setF({ ...f, keepDays: e.target.value })} /></label></div>
        <fieldset className="grid gap-2 sm:grid-cols-2">{ITEMS.map((i) => <label key={i.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.items.includes(i.id)} onChange={(e) => setF({ ...f, items: e.target.checked ? [...f.items, i.id] : f.items.filter((x) => x !== i.id) })} />{i.label}</label>)}</fieldset>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.verify} onChange={(e) => setF({ ...f, verify: e.target.checked })} />Read each backup back to check it</label>
        {error && <ErrorBanner>{error}</ErrorBanner>}<button className="btn btn-primary" disabled={create.isPending || !f.items.length}>Save schedule</button></form> : <EmptyState title="Add a backup target first" />)}
    </div>
  );
}
