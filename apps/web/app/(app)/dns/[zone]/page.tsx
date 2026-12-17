'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Pencil, Plus, Search, Trash2, Upload } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { RECORD_TYPES, TTL_PRESETS, TYPE_HELP, statusTone, ttlText, type CheckResult, type Delegation, type RRSetView, type RecordType, type ZoneView } from '@/lib/dns';
import { toast } from '@/lib/store';

type Tab = 'records' | 'transfer' | 'check' | 'delegation';
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

export default function ZonePage() {
  const { zone } = useParams<{ zone: string }>(); const me = useMe();
  const canManage = me.data?.permissions.includes('domains:manage') ?? false;
  const [tab, setTab] = useState<Tab>('records');
  const head = useQuery({ queryKey: ['zone-head', zone], queryFn: () => api<ZoneView>(`/dns/zones/${zone}?type=SOA`), retry: false, refetchInterval: 15000 });
  if (head.error instanceof ApiError && head.error.status === 404) return <EmptyState title="Zone not found" />;
  return (
    <div>
      <div className="mb-5">
        <div className="text-xs text-mute"><Link href="/dns" className="hover:underline">DNS</Link> / {zone}</div>
        <h1 className="mt-1 text-xl font-semibold tracking-tight">{zone}</h1>
        <div className="text-sm text-mute">{head.data ? `${head.data.total} record sets · serial ${head.data.serial}` : ' '}</div>
      </div>
      {head.error instanceof ApiError && head.error.status === 503 && <div className="mb-4"><ErrorBanner>The DNS server is not reachable.</ErrorBanner></div>}
      <div role="tablist" className="mb-5 flex gap-1 border-b border-line">
        {([['records', 'Records'], ['transfer', 'Import / export'], ['check', 'Propagation'], ['delegation', 'Delegation']] as [Tab, string][]).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? 'border-accent font-medium text-fg' : 'border-transparent text-mute hover:text-fg'}`}>{l}</button>)}
      </div>
      {tab === 'records' && <Records zone={zone} canManage={canManage} />}
      {tab === 'transfer' && <Transfer zone={zone} canManage={canManage} />}
      {tab === 'check' && <Check zone={zone} />}
      {tab === 'delegation' && <DelegationTab zone={zone} />}
    </div>
  );
}

function Records({ zone, canManage }: { zone: string; canManage: boolean }) {
  const qc = useQueryClient();
  const [q, setQ] = useState(''); const [type, setType] = useState(''); const [edit, setEdit] = useState<RRSetView | 'new' | null>(null); const [del, setDel] = useState<RRSetView | null>(null);
  const zv = useQuery({ queryKey: ['zone', zone, q, type], queryFn: () => api<ZoneView>(`/dns/zones/${zone}?${new URLSearchParams({ ...(q ? { q } : {}), ...(type ? { type } : {}) })}`), retry: false });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['zone', zone] }); qc.invalidateQueries({ queryKey: ['zone-head', zone] }); };
  const remove = useMutation({ mutationFn: (r: RRSetView) => api(`/dns/zones/${zone}/records?${new URLSearchParams({ name: r.name, type: r.type })}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Record deleted'); refresh(); }, onError: fail });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative"><Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-mute" /><input className="input w-64 pl-9" placeholder="Search names and values" aria-label="Search records" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select className="input w-auto" aria-label="Filter by type" value={type} onChange={(e) => setType(e.target.value)}><option value="">All types</option>{[...RECORD_TYPES, 'SOA'].map((t) => <option key={t}>{t}</option>)}</select>
        {canManage && <button className="btn btn-primary ml-auto" onClick={() => setEdit('new')}><Plus size={14} /> Add record</button>}
      </div>
      {zv.isLoading ? <Skeleton className="h-32" /> : !zv.data?.rrsets.length ? <EmptyState title={q || type ? 'No records match' : 'No records'} /> :
        <div className="card overflow-hidden"><table className="w-full text-sm"><thead className="border-b border-line text-left text-xs text-mute"><tr><th className="p-3">Name</th><th>Type</th><th>TTL</th><th>Value</th>{canManage && <th className="pr-3 text-right">Actions</th>}</tr></thead><tbody>
          {zv.data.rrsets.map((r) => (
            <tr key={`${r.name}|${r.type}`} className="border-b border-line align-top last:border-0">
              <td className="p-3 font-mono text-xs">{r.label}</td><td><span className="rounded border border-line px-1.5 py-0.5 text-xs">{r.type}</span></td><td className="text-mute">{ttlText(r.ttl)}</td>
              <td className="py-3 font-mono text-xs">{r.records.map((x, i) => <div key={i} className={x.disabled ? 'text-mute line-through' : ''}>{x.display}</div>)}</td>
              {canManage && <td className="pr-3 text-right"><div className="flex justify-end gap-1">
                <button className="btn" aria-label={`Edit ${r.label} ${r.type}`} onClick={() => setEdit(r)}><Pencil size={14} /></button>
                {r.type !== 'SOA' && <button className="btn" aria-label={`Delete ${r.label} ${r.type}`} onClick={() => setDel(r)}><Trash2 size={14} /></button>}</div></td>}
            </tr>))}
        </tbody></table></div>}
      {edit && <RecordDialog zone={zone} initial={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); refresh(); }} />}
      <ConfirmDialog open={!!del} danger title={`Delete ${del?.label} ${del?.type}?`} body="The record set is removed from this zone." confirmLabel="Delete" onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del); setDel(null); }} />
    </div>
  );
}

function RecordDialog({ zone, initial, onClose, onSaved }: { zone: string; initial: RRSetView | null; onClose(): void; onSaved(): void }) {
  const [type, setType] = useState<string>(initial?.type ?? 'A'); const [name, setName] = useState(initial?.label ?? ''); const [ttl, setTtl] = useState(initial?.ttl ?? 3600);
  const [values, setValues] = useState(initial?.records.map((r) => r.display).join('\n') ?? ''); const [err, setErr] = useState('');
  const known = (RECORD_TYPES as readonly string[]).includes(type); const help = known ? TYPE_HELP[type as RecordType] : { placeholder: '', hint: type === 'SOA' ? 'primary-ns hostmaster serial refresh retry expire minimum' : '' };
  const save = useMutation({
    mutationFn: () => api(`/dns/zones/${zone}/records`, { method: 'PUT', json: { name: name || '@', type, ttl, records: values.split('\n').map((v) => v.trim()).filter(Boolean).map((content) => ({ content })) } }),
    onSuccess: () => { toast.ok('Record saved'); onSaved(); }, onError: (e) => setErr(e instanceof Error ? e.message : 'Failed'),
  });
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={initial ? 'Edit record' : 'Add record'}>
      <form className="card w-full max-w-lg space-y-4 p-5" onSubmit={(e: FormEvent) => { e.preventDefault(); setErr(''); save.mutate(); }}>
        <h2 className="text-base font-semibold">{initial ? 'Edit record' : 'Add record'}</h2>
        <div className="grid gap-3 sm:grid-cols-[7rem_1fr]">
          <label className="text-sm font-medium">Type<select className="input mt-1" disabled={!!initial} value={type} onChange={(e) => setType(e.target.value)}>{[...RECORD_TYPES, ...(initial?.type === 'SOA' ? ['SOA'] : [])].map((t) => <option key={t}>{t}</option>)}</select></label>
          <label className="text-sm font-medium">Name<input className="input mt-1 font-mono" disabled={!!initial} placeholder="@ for the apex, or www" value={name} onChange={(e) => setName(e.target.value)} /></label>
        </div>
        <label className="block text-sm font-medium">{type === 'TXT' || type === 'A' || type === 'AAAA' ? 'Values' : 'Value'} <span className="font-normal text-mute">(one per line)</span>
          <textarea className="input mt-1 h-24 font-mono text-xs" required spellCheck={false} placeholder={help.placeholder} value={values} onChange={(e) => setValues(e.target.value)} /></label>
        {help.hint && <p className="-mt-2 text-xs text-mute">{help.hint}</p>}
        <label className="block text-sm font-medium">TTL<select className="input mt-1" value={TTL_PRESETS.some(([, s]) => s === ttl) ? ttl : 'custom'} onChange={(e) => e.target.value !== 'custom' && setTtl(Number(e.target.value))}>
          {TTL_PRESETS.map(([l, s]) => <option key={s} value={s}>{l}</option>)}{!TTL_PRESETS.some(([, s]) => s === ttl) && <option value="custom">{ttl} seconds</option>}</select></label>
        {err && <div role="alert" className="rounded-md border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">{err}</div>}
        <div className="flex justify-end gap-2"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</button></div>
      </form>
    </div>
  );
}

function Transfer({ zone, canManage }: { zone: string; canManage: boolean }) {
  const qc = useQueryClient(); const file = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(''); const [mode, setMode] = useState<'merge' | 'replace'>('merge'); const [result, setResult] = useState<{ added: number; updated: number; removed: number; skipped: { line: number; reason: string }[] } | null>(null); const [err, setErr] = useState('');
  const exp = useMutation({ mutationFn: () => api<string>(`/dns/zones/${zone}/export`), onSuccess: (t) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([t], { type: 'text/plain' })); a.download = `${zone}.zone`; a.click(); URL.revokeObjectURL(a.href); }, onError: fail });
  const imp = useMutation({ mutationFn: () => api<NonNullable<typeof result>>(`/dns/zones/${zone}/import`, { method: 'POST', json: { text, mode } }), onSuccess: (r) => { setResult(r); setErr(''); qc.invalidateQueries({ queryKey: ['zone', zone] }); }, onError: (e) => { setResult(null); setErr(e instanceof Error ? e.message : 'Import failed'); } });
  return (
    <div className="space-y-4">
      <div className="card flex items-center justify-between p-5 text-sm"><div><h2 className="font-medium">Export</h2><p className="text-xs text-mute">Download the zone as a standard BIND zone file.</p></div><button className="btn" disabled={exp.isPending} onClick={() => exp.mutate()}><Download size={14} /> Download</button></div>
      {canManage && <form className="card space-y-3 p-5 text-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); imp.mutate(); }}>
        <h2 className="font-medium">Import a zone file</h2>
        <p className="text-xs text-mute">Nothing changes unless every record is valid. The SOA record is managed by the server and is skipped.</p>
        <input ref={file} type="file" hidden accept=".zone,.txt,.db" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()); e.target.value = ''; }} />
        <button type="button" className="btn" onClick={() => file.current?.click()}><Upload size={14} /> Choose a file</button>
        <textarea className="input h-48 font-mono text-xs" spellCheck={false} aria-label="Zone file" placeholder={'$ORIGIN example.com.\n$TTL 1h\n@ IN A 192.0.2.1\nwww IN CNAME @'} value={text} onChange={(e) => setText(e.target.value)} />
        <fieldset className="flex gap-4 text-sm"><label className="flex items-center gap-2"><input type="radio" checked={mode === 'merge'} onChange={() => setMode('merge')} /> Merge <span className="text-xs text-mute">(keep other records)</span></label>
          <label className="flex items-center gap-2"><input type="radio" checked={mode === 'replace'} onChange={() => setMode('replace')} /> Replace <span className="text-xs text-mute">(delete records not in the file)</span></label></fieldset>
        {err && <div role="alert" className="rounded-md border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">{err}</div>}
        {result && <div className="rounded-md border border-ok/30 bg-ok/10 px-3 py-2 text-xs"><b>Imported:</b> {result.added} added, {result.updated} updated{result.removed ? `, ${result.removed} removed` : ''}.{result.skipped.map((s) => <div key={s.line} className="text-mute">Line {s.line}: {s.reason}</div>)}</div>}
        <div className="flex justify-end"><button className="btn btn-primary" disabled={imp.isPending || !text.trim()}>{imp.isPending ? 'Importing…' : 'Import'}</button></div>
      </form>}
    </div>
  );
}

function Check({ zone }: { zone: string }) {
  const [name, setName] = useState('@'); const [type, setType] = useState<string>('A');
  const run = useMutation({ mutationFn: () => api<CheckResult>(`/dns/zones/${zone}/check?${new URLSearchParams({ name, type })}`) });
  return (
    <div className="space-y-4">
      <p className="text-sm text-mute">Ask this server and public resolvers what they answer for a name, and compare with the zone. Public resolvers only match once the domain&apos;s nameservers point here and caches have expired.</p>
      <form className="card flex flex-wrap items-end gap-3 p-4" onSubmit={(e: FormEvent) => { e.preventDefault(); run.mutate(); }}>
        <label className="text-sm font-medium">Name<input className="input mt-1 w-56 font-mono" value={name} onChange={(e) => setName(e.target.value)} placeholder="@ or www" /></label>
        <label className="text-sm font-medium">Type<select className="input mt-1" value={type} onChange={(e) => setType(e.target.value)}>{[...RECORD_TYPES, 'SOA'].map((t) => <option key={t}>{t}</option>)}</select></label>
        <button className="btn btn-primary" disabled={run.isPending}>{run.isPending ? 'Checking…' : 'Check'}</button>
      </form>
      {run.error && <ErrorBanner>{run.error instanceof Error ? run.error.message : 'Check failed'}</ErrorBanner>}
      {run.data && <div className="card divide-y divide-line text-sm">
        <div className="p-4"><div className="text-xs text-mute">Zone says</div><div className="font-mono text-xs">{run.data.expected.length ? run.data.expected.join(' | ') : '(no such record)'}</div>
          <div className={`mt-2 font-medium ${run.data.propagated ? 'text-ok' : 'text-warn'}`}>{run.data.propagated ? 'Fully propagated' : 'Not everywhere yet'}</div></div>
        {run.data.results.map((r) => <div key={r.server} className="flex items-start justify-between gap-4 p-4"><div><div className="font-medium">{r.server}</div><div className="font-mono text-xs text-mute">{r.answers.join(' | ') || (r.error ?? '—')}</div></div><span className={`text-xs font-medium capitalize ${statusTone(r.status)}`}>{r.status}</span></div>)}
      </div>}
    </div>
  );
}

function DelegationTab({ zone }: { zone: string }) {
  const d = useQuery({ queryKey: ['delegation', zone], queryFn: () => api<Delegation>(`/dns/zones/${zone}/delegation`), retry: false });
  if (d.isLoading) return <Skeleton className="h-32" />;
  if (!d.data) return <ErrorBanner>Could not check delegation.</ErrorBanner>;
  const x = d.data; const label = { delegated: 'Delegated to this server', partial: 'Partly delegated', not_delegated: 'Not delegated yet', unknown: 'Could not check' }[x.status];
  return (
    <div className="space-y-4">
      <div className="card space-y-3 p-5 text-sm">
        <div className="flex items-center justify-between"><h2 className="font-medium">Registrar nameservers</h2><span className={`font-medium ${statusTone(x.status)}`}>{label}</span></div>
        <p className="text-xs text-mute">At your domain registrar, set the nameservers of <b>{x.zone}</b> to:</p>
        <div className="font-mono text-xs">{x.registrar.nameservers.map((n) => <div key={n}>{n}</div>)}</div>
        {x.actual.length > 0 && <div className="text-xs text-mute">Currently published by public DNS: <span className="font-mono">{x.actual.join(', ')}</span></div>}
      </div>
      {x.registrar.glue.length > 0 && <div className="card space-y-2 p-5 text-sm"><h2 className="font-medium">Glue records</h2>
        <p className="text-xs text-mute">These nameservers are inside the zone itself, so the registrar needs their addresses (&quot;glue&quot; or &quot;child nameserver&quot; records):</p>
        {x.glue.map((g) => <div key={g.host} className="flex items-center justify-between font-mono text-xs"><span>{g.host} → {g.addresses.join(', ') || '(no address yet)'}</span><span className={g.publishedMatches ? 'text-ok' : 'text-warn'}>{g.publishedMatches ? 'published' : 'not published'}</span></div>)}</div>}
      {x.issues.length > 0 && <div className="card space-y-1 p-5 text-sm"><h2 className="font-medium">To do</h2><ul className="list-disc space-y-1 pl-5 text-xs text-mute">{x.issues.map((i) => <li key={i}>{i}</li>)}</ul></div>}
      <button className="btn" onClick={() => d.refetch()}>Check again</button>
    </div>
  );
}
