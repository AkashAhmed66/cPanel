'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { SEVERITY_TONE, buildParams, describeRule, paramFields, type Channel, type Rule, type RuleType, type Severity } from '@/lib/alerts';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

export default function Rules() {
  const me = useMe(); const qc = useQueryClient(); const canManage = me.data?.permissions.includes('alerts:manage') ?? false;
  const rules = useQuery({ queryKey: ['alert-rules'], queryFn: () => api<Rule[]>('/alerts/rules') });
  const types = useQuery({ queryKey: ['alert-types'], queryFn: () => api<RuleType[]>('/alerts/types'), staleTime: 3600_000 });
  const channels = useQuery({ queryKey: ['alert-channels'], queryFn: () => api<Channel[]>('/alerts/channels'), enabled: canManage });
  const [type, setType] = useState('host.cpu'); const [name, setName] = useState(''); const [sev, setSev] = useState<Severity>('warning'); const [dur, setDur] = useState('10'); const [repeat, setRepeat] = useState('360');
  const [raw, setRaw] = useState<Record<string, string>>({ threshold: '90' }); const [chosen, setChosen] = useState<string[]>([]); const [error, setError] = useState(''); const [del, setDel] = useState<Rule | null>(null);
  const t = types.data?.find((x) => x.type === type); const fields = paramFields(type);
  const pick = (next: string) => { const d = types.data?.find((x) => x.type === next); setType(next); setSev(d?.defaults.severity ?? 'warning'); setDur(String(d?.defaults.durationMin ?? 0)); setRaw(Object.fromEntries(Object.entries(d?.defaults.params ?? {}).map(([k, v]) => [k, String(v)]))); };
  const refresh = () => qc.invalidateQueries({ queryKey: ['alert-rules'] });
  const create = useMutation({ mutationFn: () => api('/alerts/rules', { method: 'POST', json: { name: name || t?.label || type, type, params: buildParams(type, raw), severity: sev, durationMin: Number(dur) || 0, repeatMin: Number(repeat) || 0, channelIds: chosen } }), onSuccess: () => { setName(''); setError(''); toast.ok('Rule added'); refresh(); }, onError: (e) => setError(e instanceof Error ? e.message : 'Request failed') });
  const toggle = useMutation({ mutationFn: (r: Rule) => api(`/alerts/rules/${r.id}`, { method: 'PATCH', json: { enabled: !r.enabled } }), onSuccess: refresh, onError: fail });
  const setChannels = useMutation({ mutationFn: (v: { r: Rule; ids: string[] }) => api(`/alerts/rules/${v.r.id}`, { method: 'PATCH', json: { channelIds: v.ids } }), onSuccess: refresh, onError: fail });
  const remove = useMutation({ mutationFn: (id: string) => api(`/alerts/rules/${id}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Rule deleted'); refresh(); }, onError: fail });
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); create.mutate(); };
  const chans = channels.data ?? [];

  return (
    <div className="max-w-4xl space-y-5">
      <PageHeader title="Alert rules" actions={<Link className="btn" href="/monitoring">Alerts</Link>} />
      <p className="max-w-2xl text-sm text-mute">A rule watches one thing. When it is true for the whole “for” time, an alert fires and the chosen channels are told; when it stops being true, they are told it resolved. Alerts always show on the Alerts page and are also sent to webhooks that subscribe to <span className="font-mono">alert.firing</span> and <span className="font-mono">alert.resolved</span>.</p>
      {rules.isLoading ? <Skeleton className="h-20" /> : rules.data?.length ? <div className="card divide-y divide-line">{rules.data.map((r) => (
        <div key={r.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
          <div className="min-w-0"><div className="flex items-center gap-2"><span className={`rounded border px-1.5 py-0.5 text-xs font-medium ${SEVERITY_TONE[r.severity]}`}>{r.severity}</span><span className="font-medium">{r.name}</span>{!r.enabled && <span className="text-xs text-mute">off</span>}</div>
            <div className="text-sm text-mute">{describeRule(r)}{r.repeatMin ? `, repeats every ${r.repeatMin >= 60 ? `${Math.round(r.repeatMin / 60)} h` : `${r.repeatMin} min`}` : ''}</div>
            {canManage && chans.length > 0 && <div className="mt-1 flex flex-wrap gap-2 text-xs">{chans.map((c) => <label key={c.id} className="inline-flex items-center gap-1"><input type="checkbox" checked={r.channelIds.includes(c.id)} onChange={(e) => setChannels.mutate({ r, ids: e.target.checked ? [...r.channelIds, c.id] : r.channelIds.filter((x) => x !== c.id) })} />{c.name}</label>)}</div>}
            {canManage && chans.length === 0 && <div className="mt-1 text-xs text-mute">No channels yet: this rule only shows on the Alerts page. <Link className="underline" href="/monitoring/channels">Add a channel</Link></div>}</div>
          {canManage && <div className="flex gap-1"><button className="btn px-2" onClick={() => toggle.mutate(r)}>{r.enabled ? 'Turn off' : 'Turn on'}</button><button className="btn px-2 text-bad" aria-label={`Delete ${r.name}`} onClick={() => setDel(r)}><Trash2 size={13} /></button></div>}
        </div>))}</div> : <EmptyState title="No rules yet" hint="Open Alerts and choose “Create recommended rules”, or add one below." />}
      {canManage && <form onSubmit={submit} className="card space-y-3 p-5"><h2 className="font-medium">New rule</h2>
        <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm font-medium">What to watch<select className="input mt-1" value={type} onChange={(e) => pick(e.target.value)}>{(types.data ?? []).map((x) => <option key={x.type} value={x.type}>{x.group}: {x.label}</option>)}</select></label>
          <label className="text-sm font-medium">Name<input className="input mt-1" maxLength={80} placeholder={t?.label} value={name} onChange={(e) => setName(e.target.value)} /></label></div>
        {t && <p className="text-xs text-mute">{t.description}</p>}
        <div className="grid gap-3 sm:grid-cols-4">{fields.map((f) => <label key={f.key} className="text-sm font-medium">{f.label}<div className="mt-1 flex items-center gap-1"><input className="input" type={f.text ? 'text' : 'number'} min={f.min} max={f.max} value={raw[f.key] ?? ''} onChange={(e) => setRaw({ ...raw, [f.key]: e.target.value })} />{f.unit && <span className="text-xs text-mute">{f.unit}</span>}</div></label>)}
          <label className="text-sm font-medium">Severity<select className="input mt-1" value={sev} onChange={(e) => setSev(e.target.value as Severity)}><option value="info">info</option><option value="warning">warning</option><option value="critical">critical</option></select></label>
          <label className="text-sm font-medium">For at least (min)<input className="input mt-1" type="number" min={0} max={1440} value={dur} onChange={(e) => setDur(e.target.value)} /></label>
          <label className="text-sm font-medium">Repeat every (min, 0 = never)<input className="input mt-1" type="number" min={0} max={10080} value={repeat} onChange={(e) => setRepeat(e.target.value)} /></label></div>
        {chans.length > 0 && <fieldset><legend className="mb-1 text-sm font-medium">Tell</legend><div className="flex flex-wrap gap-3 text-sm">{chans.map((c) => <label key={c.id} className="inline-flex items-center gap-1"><input type="checkbox" checked={chosen.includes(c.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, c.id] : chosen.filter((x) => x !== c.id))} />{c.name} <span className="text-xs text-mute">({c.kind})</span></label>)}</div></fieldset>}
        {error && <ErrorBanner>{error}</ErrorBanner>}<button className="btn btn-primary" disabled={create.isPending}>Add rule</button></form>}
      <ConfirmDialog open={!!del} danger title="Delete this rule?" body={del ? `“${del.name}” and the history of its alerts will be removed.` : ''} confirmLabel="Delete" onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del.id); setDel(null); }} />
    </div>
  );
}
