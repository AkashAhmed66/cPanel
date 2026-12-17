'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Copy, Globe, Lock, Rocket } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import type { AppView } from '@/lib/apps';
import type { DomainHealth, DomainView } from '@/lib/domains';
import { toast } from '@/lib/store';

const STEPS = ['Domain', 'Verify', 'Application', 'HTTPS', 'Done'];
const msg = (e: unknown) => (e instanceof Error ? e.message : 'Request failed');

function Copyable({ text }: { text: string }) {
  return <span className="inline-flex items-center gap-2 rounded bg-bg px-2 py-1 font-mono text-xs"><span className="break-all">{text}</span>
    <button type="button" aria-label="Copy" className="text-mute hover:text-fg" onClick={() => { void navigator.clipboard?.writeText(text); toast.ok('Copied'); }}><Copy size={12} /></button></span>;
}

/** Domain -> verify -> application -> certificate -> done. Each step is saved as it completes, so the wizard can be left and resumed from the domain page. */
export default function DomainWizard() {
  const router = useRouter(); const qc = useQueryClient();
  const [step, setStep] = useState(0); const [name, setName] = useState(''); const [domain, setDomain] = useState<DomainView | null>(null);
  const [appId, setAppId] = useState(''); const [cert, setCert] = useState<'acme' | 'selfsigned' | 'none'>('acme'); const [forceHttps, setForceHttps] = useState(true);
  const [error, setError] = useState(''); const [health, setHealth] = useState<DomainHealth | null>(null);
  const apps = useQuery({ queryKey: ['apps'], queryFn: () => api<AppView[]>('/apps'), enabled: step === 2 });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['domains'] }); };
  const fail = (e: unknown) => setError(msg(e));

  const add = useMutation({ mutationFn: () => api<DomainView>('/domains', { method: 'POST', json: { name } }), onSuccess: (d) => { setDomain(d); setError(''); setStep(d.status === 'verified' ? 2 : 1); refresh(); }, onError: fail });
  const verify = useMutation({ mutationFn: () => api<DomainView>(`/domains/${domain!.id}/verify`, { method: 'POST' }), onSuccess: (d) => { setDomain(d); setError(''); setStep(2); refresh(); }, onError: fail });
  const assign = useMutation({ mutationFn: () => api<DomainView>(`/domains/${domain!.id}/app`, { method: 'PUT', json: { appId } }), onSuccess: (d) => { setDomain(d); setError(''); setStep(3); refresh(); }, onError: fail });
  const secure = useMutation({
    mutationFn: async () => {
      if (cert !== 'none') await api(`/domains/${domain!.id}/certificate`, { method: 'POST', json: { type: cert } });
      await api(`/domains/${domain!.id}`, { method: 'PATCH', json: { forceHttps } });
      const d = await api<DomainView>(`/domains/${domain!.id}`);
      setHealth(await api<DomainHealth>(`/domains/${domain!.id}/health`).catch(() => null));
      return d;
    },
    onSuccess: (d) => { setDomain(d); setError(''); setStep(4); refresh(); }, onError: fail,
  });

  const usable = (apps.data ?? []).filter((a) => a.port || a.sourceType === 'compose');
  const submit = (fn: () => void) => (e: FormEvent) => { e.preventDefault(); setError(''); fn(); };

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Add a domain" />
      <ol className="mb-6 flex items-center gap-2 text-xs" aria-label="Progress">
        {STEPS.map((s, i) => <li key={s} className={`flex items-center gap-2 ${i === step ? 'font-medium text-fg' : i < step ? 'text-ok' : 'text-mute'}`}>
          <span className={`grid h-5 w-5 place-items-center rounded-full border text-[10px] ${i < step ? 'border-ok bg-ok/10' : i === step ? 'border-accent' : 'border-line'}`}>{i < step ? '✓' : i + 1}</span>{s}{i < STEPS.length - 1 && <span className="mx-1 h-px w-6 bg-line" />}</li>)}
      </ol>
      {error && <div role="alert" className="mb-4 rounded-md border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</div>}

      {step === 0 && <form className="card space-y-4 p-5" onSubmit={submit(() => add.mutate())}>
        <label className="block text-sm font-medium">Domain name<input className="input mt-1" required placeholder="app.example.com" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
        <p className="text-xs text-mute">Use a full name such as <code>app.example.com</code>. Names ending in <code>.localhost</code> need no DNS and are handy for trying things locally.</p>
        <div className="flex justify-end"><button className="btn btn-primary" disabled={add.isPending}>{add.isPending ? 'Adding…' : 'Continue'}</button></div>
      </form>}

      {step === 1 && domain?.verification && <div className="card space-y-4 p-5">
        <div><h2 className="font-medium">Prove you own {domain.name}</h2><p className="mt-1 text-sm text-mute">Add this DNS record at your DNS provider, then check. It can take a few minutes to appear.</p></div>
        <div className="space-y-2 text-sm"><div className="grid grid-cols-[5rem_1fr] items-center gap-2"><span className="text-mute">Type</span><span>TXT</span></div>
          <div className="grid grid-cols-[5rem_1fr] items-center gap-2"><span className="text-mute">Name</span><Copyable text={domain.verification.name} /></div>
          <div className="grid grid-cols-[5rem_1fr] items-center gap-2"><span className="text-mute">Value</span><Copyable text={domain.verification.value} /></div></div>
        <div className="rounded-md border border-line p-3 text-sm"><div className="font-medium">Then point the domain at this server</div><p className="mt-1 text-xs text-mute">Create an <code>A</code> record for <code>{domain.name}</code>{domain.dns.value ? <> pointing to <Copyable text={domain.dns.value} /></> : ' pointing to this server\'s public IP address'}. Let&apos;s Encrypt needs this to issue a certificate.</p></div>
        <div className="flex justify-between"><Link href="/domains" className="btn">Finish later</Link><button className="btn btn-primary" disabled={verify.isPending} onClick={() => { setError(''); verify.mutate(); }}>{verify.isPending ? 'Checking DNS…' : 'Check now'}</button></div>
      </div>}

      {step === 2 && <form className="card space-y-4 p-5" onSubmit={submit(() => assign.mutate())}>
        <div><h2 className="flex items-center gap-2 font-medium"><CheckCircle2 size={16} className="text-ok" /> {domain?.name} is verified</h2><p className="mt-1 text-sm text-mute">Choose the application that should answer on this domain.</p></div>
        {apps.isLoading ? <p className="text-sm text-mute">Loading applications…</p> : !usable.length ? <p className="text-sm text-mute">No applications with a container port yet. <Link href="/apps/new" className="text-accent hover:underline">Create one</Link>, then come back to <Link href={`/domains/${domain?.id}`} className="text-accent hover:underline">this domain</Link>.</p> :
          <div className="space-y-2">{usable.map((a) => <label key={a.id} className={`card flex cursor-pointer items-center gap-3 p-3 ${appId === a.id ? 'border-accent ring-1 ring-accent' : ''}`}>
            <input type="radio" name="app" value={a.id} checked={appId === a.id} onChange={() => setAppId(a.id)} /><span className="min-w-0 flex-1"><span className="font-medium">{a.name}</span><span className="ml-2 text-xs capitalize text-mute">{a.status}{a.port ? ` · port ${a.port}` : ''}</span></span></label>)}</div>}
        <div className="flex justify-between"><Link href={`/domains/${domain?.id}`} className="btn">Skip for now</Link><button className="btn btn-primary" disabled={!appId || assign.isPending}>{assign.isPending ? 'Applying…' : 'Continue'}</button></div>
      </form>}

      {step === 3 && <form className="card space-y-4 p-5" onSubmit={submit(() => secure.mutate())}>
        <div><h2 className="flex items-center gap-2 font-medium"><Lock size={16} /> Secure {domain?.name} with HTTPS</h2></div>
        <fieldset className="space-y-2">
          {([['acme', "Let's Encrypt", 'Free, trusted certificate. Needs the A record to point at this server and ports 80/443 reachable.', domain?.local], ['selfsigned', 'Self-signed', 'Instant, for local testing. Browsers will show a warning.', false], ['none', 'No certificate', 'Serve over plain HTTP for now. You can add one later.', false]] as const).map(([v, t, d, off]) => (
            <label key={v} className={`card flex cursor-pointer items-start gap-3 p-3 ${off ? 'opacity-50' : ''} ${cert === v ? 'border-accent ring-1 ring-accent' : ''}`}>
              <input type="radio" name="cert" className="mt-1" disabled={!!off} checked={cert === v} onChange={() => setCert(v)} /><span><span className="font-medium">{t}</span><span className="block text-xs text-mute">{d}{off ? ' (not available for local domains)' : ''}</span></span></label>))}
        </fieldset>
        {cert !== 'none' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={forceHttps} onChange={(e) => setForceHttps(e.target.checked)} /> Redirect HTTP to HTTPS</label>}
        <div className="flex justify-between"><button type="button" className="btn" onClick={() => router.push(`/domains/${domain?.id}`)}>Skip</button><button className="btn btn-primary" disabled={secure.isPending}>{secure.isPending ? (cert === 'acme' ? 'Requesting certificate…' : 'Applying…') : 'Finish'}</button></div>
      </form>}

      {step === 4 && domain && <div className="card space-y-4 p-5">
        <h2 className="flex items-center gap-2 font-medium"><Rocket size={16} className="text-ok" /> {domain.name} is set up</h2>
        <ul className="space-y-1.5 text-sm">
          <li className="flex items-center gap-2"><CheckCircle2 size={14} className="text-ok" /> Ownership verified</li>
          <li className="flex items-center gap-2"><CheckCircle2 size={14} className="text-ok" /> Routed to <b>{domain.appName}</b></li>
          <li className="flex items-center gap-2">{domain.certificate ? <><CheckCircle2 size={14} className="text-ok" /> HTTPS enabled ({domain.certificate.issuer})</> : <><Globe size={14} className="text-warn" /> Serving over HTTP only</>}</li>
          <li className="flex items-center gap-2">{health ? (health.ok ? <><CheckCircle2 size={14} className="text-ok" /> Proxy answers with HTTP {health.status} in {health.ms} ms</> : <><Globe size={14} className="text-warn" /> Proxy answered HTTP {health.status || 'no response'}: the application may be stopped or still starting</>) : <><Globe size={14} className="text-mute" /> Proxy status unavailable</>}</li>
        </ul>
        <div className="flex justify-between"><Link href={`/domains/${domain.id}`} className="btn">Domain settings</Link><a className="btn btn-primary" href={`${domain.certificate ? 'https' : 'http'}://${domain.name}`} target="_blank" rel="noreferrer">Open site</a></div>
      </div>}
    </div>
  );
}
