'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { isEmail, parseRecipients, type ListRow, type MailDomainRow, type MailStatus } from '@/lib/mail';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

export default function Forwarders() {
  const me = useMe(); const can = me.data?.permissions.includes('mail:manage') ?? false; const qc = useQueryClient();
  const status = useQuery({ queryKey: ['mail-status'], queryFn: () => api<MailStatus>('/mail/status'), retry: false });
  const running = status.data?.installed && status.data.status === 'running';
  const domains = useQuery({ queryKey: ['mail-domains'], enabled: !!running, queryFn: () => api<MailDomainRow[]>('/mail/domains'), retry: false });
  const lists = useQuery({ queryKey: ['mail-lists'], enabled: !!running, queryFn: () => api<ListRow[]>('/mail/lists'), retry: false });
  const [f, setF] = useState({ localPart: '', domain: '', recipients: '' }); const [error, setError] = useState('');
  const [edit, setEdit] = useState<{ email: string; text: string } | null>(null); const [del, setDel] = useState<ListRow | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['mail-lists'] });
  const create = useMutation({
    mutationFn: () => { const recipients = parseRecipients(f.recipients); const bad = recipients.find((r) => !isEmail(r)); if (bad) throw new Error(`“${bad}” is not an email address`); return api('/mail/lists', { method: 'POST', json: { localPart: f.localPart, domain: f.domain || domains.data?.[0]?.name, recipients } }); },
    onSuccess: () => { toast.ok('Forwarder created'); setF({ ...f, localPart: '', recipients: '' }); refresh(); }, onError: (e) => setError(e instanceof Error ? e.message : 'Could not create the forwarder'),
  });
  const save = useMutation({
    mutationFn: (v: { email: string; text: string }) => { const recipients = parseRecipients(v.text); const bad = recipients.find((r) => !isEmail(r)); if (bad) throw new Error(`“${bad}” is not an email address`); return api(`/mail/lists/${encodeURIComponent(v.email)}`, { method: 'PUT', json: { recipients } }); },
    onSuccess: () => { toast.ok('Saved'); setEdit(null); refresh(); }, onError: fail,
  });
  const remove = useMutation({ mutationFn: (email: string) => api(`/mail/lists/${encodeURIComponent(email)}`, { method: 'DELETE' }), onSuccess: () => { toast.ok('Forwarder deleted'); refresh(); }, onError: fail });
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); create.mutate(); };

  if (status.data && !status.data.installed) return <div><PageHeader title="Forwarders & lists" /><EmptyState title="The mail server is not installed" hint="Install it from the Email overview first." /></div>;
  if (status.data?.installed && !running) return <div><PageHeader title="Forwarders & lists" /><ErrorBanner>The mail server is {status.data.status}.</ErrorBanner></div>;
  return (
    <div>
      <PageHeader title="Forwarders & lists" />
      <p className="mb-4 max-w-2xl text-sm text-mute">One address that delivers to several others, inside or outside your domains. Use it to forward <span className="font-mono">info@</span> to a person, or as a simple mailing list.</p>
      {can && <form onSubmit={submit} className="card mb-5 space-y-3 p-4">
        <div className="grid gap-3 md:grid-cols-[1fr_1fr]">
          <label className="text-sm font-medium">Address<div className="mt-1 flex gap-2"><input className="input" required placeholder="info" value={f.localPart} onChange={(e) => setF({ ...f, localPart: e.target.value })} />
            <select className="input w-auto" value={f.domain || domains.data?.[0]?.name || ''} onChange={(e) => setF({ ...f, domain: e.target.value })}>{(domains.data ?? []).map((d) => <option key={d.name} value={d.name}>@{d.name}</option>)}</select></div></label>
          <label className="text-sm font-medium">Deliver to<textarea className="input mt-1 min-h-20" required placeholder="alice@example.com, bob@gmail.com" value={f.recipients} onChange={(e) => setF({ ...f, recipients: e.target.value })} /><span className="text-xs font-normal text-mute">Separate addresses with commas, spaces or new lines.</span></label>
        </div>
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <button className="btn btn-primary" disabled={create.isPending || !domains.data?.length}><Plus size={14} /> Create forwarder</button>
      </form>}
      {lists.isLoading ? <Skeleton className="h-24" /> : !lists.data?.length ? <EmptyState title="No forwarders yet" />
        : <div className="card divide-y divide-line">{lists.data.map((l) => (
          <div key={l.id} className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3"><div className="font-medium">{l.email}</div>
              {can && <div className="flex gap-2"><button className="btn" onClick={() => setEdit({ email: l.email, text: l.recipients.join('\n') })}>Edit recipients</button><button className="btn text-bad" aria-label={`Delete ${l.email}`} onClick={() => setDel(l)}><Trash2 size={14} /></button></div>}</div>
            {edit?.email === l.email ? <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); save.mutate(edit); }}><textarea className="input min-h-24" value={edit.text} onChange={(e) => setEdit({ email: l.email, text: e.target.value })} /><div className="flex gap-2"><button className="btn btn-primary" disabled={save.isPending}>Save</button><button type="button" className="btn" onClick={() => setEdit(null)}>Cancel</button></div></form>
              : <div className="mt-2 flex flex-wrap gap-1.5">{l.recipients.map((r) => <span key={r} className="rounded border border-line px-2 py-0.5 text-xs">{r}</span>)}</div>}
          </div>))}</div>}
      <ConfirmDialog open={!!del} danger title={`Delete ${del?.email}?`} body="Mail sent to this address will be rejected afterwards." confirmLabel="Delete" onCancel={() => setDel(null)} onConfirm={() => { if (del) remove.mutate(del.email); setDel(null); }} />
    </div>
  );
}
