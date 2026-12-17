'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, Pause, Play, Plus, Trash2, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { quotaFraction, quotaText, type MailDomainRow, type MailStatus, type MailboxRow } from '@/lib/mail';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');
const copy = (t: string) => { void navigator.clipboard?.writeText(t); toast.ok('Copied'); };

export default function Mailboxes() {
  const me = useMe(); const can = me.data?.permissions.includes('mail:manage') ?? false; const qc = useQueryClient();
  const status = useQuery({ queryKey: ['mail-status'], queryFn: () => api<MailStatus>('/mail/status'), retry: false });
  const running = status.data?.installed && status.data.status === 'running';
  const domains = useQuery({ queryKey: ['mail-domains'], enabled: !!running, queryFn: () => api<MailDomainRow[]>('/mail/domains'), retry: false });
  const boxes = useQuery({ queryKey: ['mailboxes'], enabled: !!running, queryFn: () => api<MailboxRow[]>('/mail/mailboxes'), retry: false, refetchInterval: 15_000 });
  const [form, setForm] = useState({ localPart: '', domain: '', password: '', quotaMb: '' }); const [error, setError] = useState('');
  const [secret, setSecret] = useState<{ email: string; password: string } | null>(null); const [del, setDel] = useState<MailboxRow | null>(null); const [alias, setAlias] = useState<{ box: MailboxRow; text: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['mailboxes'] });
  const create = useMutation({
    mutationFn: () => api<MailboxRow & { generatedPassword?: string }>('/mail/mailboxes', { method: 'POST', json: { localPart: form.localPart, domain: form.domain || domains.data?.[0]?.name, ...(form.password ? { password: form.password } : {}), ...(form.quotaMb ? { quotaMb: Number(form.quotaMb) } : { quotaMb: null }) } }),
    onSuccess: (m) => { if (m.generatedPassword) setSecret({ email: m.email, password: m.generatedPassword }); else toast.ok('Mailbox created'); setForm({ ...form, localPart: '', password: '' }); refresh(); },
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not create the mailbox'),
  });
  const patch = useMutation({ mutationFn: (v: { email: string; body: object }) => api(`/mail/mailboxes/${encodeURIComponent(v.email)}`, { method: 'PATCH', json: v.body }), onSuccess: () => { toast.ok('Saved'); refresh(); }, onError: fail });
  const reset = useMutation({ mutationFn: (email: string) => api<{ email: string; generatedPassword: string }>(`/mail/mailboxes/${encodeURIComponent(email)}/reset-password`, { method: 'POST' }), onSuccess: (r) => setSecret({ email: r.email, password: r.generatedPassword }), onError: fail });
  const remove = useMutation({ mutationFn: (email: string) => api(`/mail/mailboxes/${encodeURIComponent(email)}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Mailbox deleted'); refresh(); }, onError: fail });
  const addAlias = useMutation({
    mutationFn: (v: { email: string; address: string }) => { const [localPart, domain] = v.address.toLowerCase().split('@'); return api(`/mail/mailboxes/${encodeURIComponent(v.email)}/aliases`, { method: 'POST', json: { localPart, domain: domain || v.email.split('@')[1] } }); },
    onSuccess: () => { toast.ok('Alias added'); setAlias(null); refresh(); }, onError: fail,
  });
  const dropAlias = useMutation({ mutationFn: (v: { email: string; alias: string }) => api(`/mail/mailboxes/${encodeURIComponent(v.email)}/aliases/${encodeURIComponent(v.alias)}`, { method: 'DELETE' }), onSuccess: refresh, onError: fail });
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); create.mutate(); };

  if (status.data && !status.data.installed) return <div><PageHeader title="Mailboxes" /><EmptyState title="The mail server is not installed" hint="Install it from the Email overview first." /></div>;
  if (status.data?.installed && !running) return <div><PageHeader title="Mailboxes" /><ErrorBanner>The mail server is {status.data.status}.</ErrorBanner></div>;
  return (
    <div>
      <PageHeader title="Mailboxes" />
      {secret && <div role="alert" className="mb-5 rounded-md border border-ok/40 bg-ok/10 p-4 text-sm"><div className="font-medium">Password for {secret.email}</div>
        <div className="mt-1 flex items-center gap-2"><code className="rounded bg-bg px-2 py-1 font-mono">{secret.password}</code><button className="btn px-2" aria-label="Copy password" onClick={() => copy(secret.password)}><Copy size={12} /></button></div>
        <p className="mt-2 text-xs text-mute">This is shown once and cannot be looked up later. Share it securely; you can set a new one at any time.</p><button className="btn mt-2" onClick={() => setSecret(null)}>Done</button></div>}
      {can && <form onSubmit={submit} className="card mb-5 space-y-3 p-4">
        <div className="grid gap-3 md:grid-cols-[1fr_auto_1fr_1fr_8rem]">
          <label className="text-sm font-medium">Address<input className="input mt-1" required placeholder="alice" value={form.localPart} onChange={(e) => setForm({ ...form, localPart: e.target.value })} /></label>
          <label className="text-sm font-medium">Domain<select className="input mt-1" value={form.domain || domains.data?.[0]?.name || ''} onChange={(e) => setForm({ ...form, domain: e.target.value })}>{(domains.data ?? []).map((d) => <option key={d.name} value={d.name}>@{d.name}</option>)}</select></label>
          <label className="text-sm font-medium">Password <span className="font-normal text-mute">(blank = generate)</span><input className="input mt-1" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
          <span className="hidden md:block" />
          <label className="text-sm font-medium">Quota, MB<input className="input mt-1" type="number" min={1} placeholder="none" value={form.quotaMb} onChange={(e) => setForm({ ...form, quotaMb: e.target.value })} /></label>
        </div>
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <button className="btn btn-primary" disabled={create.isPending || !domains.data?.length}><Plus size={14} /> Create mailbox</button>
        {domains.data && !domains.data.length && <p className="text-xs text-mute">Add a mail domain first.</p>}
      </form>}
      {boxes.error instanceof ApiError && <ErrorBanner>{boxes.error.message}</ErrorBanner>}
      {boxes.isLoading ? <Skeleton className="h-24" /> : !boxes.data?.length ? <EmptyState title="No mailboxes yet" hint="Create one above. People sign in with the full address." />
        : <div className="card divide-y divide-line">{boxes.data.map((m) => { const f = quotaFraction(m); return (
          <div key={m.id} className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0"><div className="flex items-center gap-2 font-medium"><span className={`h-2 w-2 rounded-full ${m.suspended ? 'bg-bad' : 'bg-ok'}`} />{m.email}{m.suspended && <span className="text-xs font-normal text-bad">suspended</span>}</div>
                <div className="mt-1 flex items-center gap-2 text-xs text-mute">{quotaText(m)}{f !== null && <span className="h-1.5 w-24 overflow-hidden rounded bg-line"><span className={`block h-full ${f > 0.9 ? 'bg-bad' : f > 0.7 ? 'bg-warn' : 'bg-ok'}`} style={{ width: `${Math.round(f * 100)}%` }} /></span>}</div></div>
              {can && <div className="flex flex-wrap gap-2">
                <button className="btn" onClick={() => patch.mutate({ email: m.email, body: { suspended: !m.suspended } })}>{m.suspended ? <><Play size={14} /> Resume</> : <><Pause size={14} /> Suspend</>}</button>
                <button className="btn" onClick={() => reset.mutate(m.email)}><KeyRound size={14} /> New password</button>
                <button className="btn" onClick={() => setAlias({ box: m, text: '' })}>Add alias</button>
                <button className="btn text-bad" aria-label={`Delete ${m.email}`} onClick={() => setDel(m)}><Trash2 size={14} /></button></div>}
            </div>
            {m.aliases.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{m.aliases.map((a) => <span key={a} className="inline-flex items-center gap-1 rounded border border-line px-2 py-0.5 text-xs">{a}{can && <button aria-label={`Remove alias ${a}`} onClick={() => dropAlias.mutate({ email: m.email, alias: a })}><X size={11} /></button>}</span>)}</div>}
            {alias?.box.id === m.id && <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); addAlias.mutate({ email: m.email, address: alias.text.includes('@') ? alias.text : `${alias.text}@${m.email.split('@')[1]}` }); }}>
              <input className="input max-w-64" autoFocus required placeholder={`sales@${m.email.split('@')[1]}`} value={alias.text} onChange={(e) => setAlias({ box: m, text: e.target.value })} /><button className="btn btn-primary" disabled={addAlias.isPending}>Add</button><button type="button" className="btn" onClick={() => setAlias(null)}>Cancel</button></form>}
          </div>); })}</div>}
      <ConfirmDialog open={!!del} danger title={`Delete ${del?.email}?`} body="The mailbox and every message in it are deleted. This cannot be undone." confirmLabel="Delete mailbox" onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del.email); setDel(null); }} />
    </div>
  );
}
