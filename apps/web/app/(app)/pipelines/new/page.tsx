'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { PipelineEditor } from '@/components/pipeline-editor';
import { ErrorBanner, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import type { AppView } from '@/lib/apps';
import { webhookUrl, type PipelineView } from '@/lib/pipelines';
import { toast } from '@/lib/store';

export default function NewPipeline() {
  const tpl = useQuery({ queryKey: ['pipeline-template'], queryFn: () => api<{ yaml: string }>('/pipelines/template') });
  const apps = useQuery({ queryKey: ['apps'], queryFn: () => api<AppView[]>('/apps'), retry: false });
  const [f, setF] = useState({ name: '', provider: 'github', gitUrl: '', gitBranch: 'main', gitToken: '', appId: '' }); const [yaml, setYaml] = useState<string | null>(null);
  const [error, setError] = useState(''); const [created, setCreated] = useState<PipelineView | null>(null);
  const value = yaml ?? tpl.data?.yaml ?? '';
  const create = useMutation({
    mutationFn: () => api<PipelineView>('/pipelines', { method: 'POST', json: { name: f.name, provider: f.provider, gitUrl: f.gitUrl, gitBranch: f.gitBranch, ...(f.gitToken ? { gitToken: f.gitToken } : {}), appId: f.appId || null, yaml: value } }),
    onSuccess: (p) => { toast.ok('Pipeline created'); setCreated(p); }, onError: (e) => setError(e instanceof Error ? e.message : 'Could not create the pipeline'),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); create.mutate(); };
  const copy = (t: string) => { void navigator.clipboard?.writeText(t); toast.ok('Copied'); };
  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  if (created) return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={`${created.name} is ready`} />
      <div className="card space-y-3 p-5 text-sm">
        <div className="font-medium">Connect your repository</div>
        <p className="text-xs text-mute">Add a webhook for push events. The secret is shown once; you can create a new one later in the pipeline settings.</p>
        <div><div className="text-xs font-medium">Payload URL</div><div className="mt-1 flex items-center gap-2"><code className="flex-1 break-all rounded bg-bg px-2 py-1 text-xs">{webhookUrl(origin, created.webhookPath)}</code><button className="btn px-2" aria-label="Copy URL" onClick={() => copy(webhookUrl(origin, created.webhookPath))}><Copy size={12} /></button></div></div>
        <div><div className="text-xs font-medium">Secret</div><div className="mt-1 flex items-center gap-2"><code className="flex-1 break-all rounded bg-bg px-2 py-1 text-xs">{created.webhookSecret}</code><button className="btn px-2" aria-label="Copy secret" onClick={() => copy(created.webhookSecret ?? '')}><Copy size={12} /></button></div></div>
        <p className="text-xs text-mute">{created.provider === 'github' ? 'GitHub: Settings → Webhooks → Add webhook; content type application/json; paste the secret; choose “Just the push event”.' : created.provider === 'gitlab' ? 'GitLab: Settings → Webhooks; paste the secret as the Secret token; tick “Push events”.' : 'Send a POST with the header X-Panel-Token set to the secret and a JSON body such as {"ref":"refs/heads/main","sha":"…"}.'}</p>
        {created.warnings.length > 0 && <ErrorBanner>{created.warnings.join('. ')}</ErrorBanner>}
        <Link href={`/pipelines/${created.id}`} className="btn btn-primary">Open pipeline</Link>
      </div>
    </div>
  );

  return (
    <form onSubmit={submit} className="mx-auto max-w-4xl space-y-5">
      <PageHeader title="New pipeline" />
      <div className="card space-y-4 p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium">Name<input className="input mt-1" required maxLength={60} placeholder="Shop CI" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="block text-sm font-medium">Git host<select className="input mt-1" value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })}><option value="github">GitHub</option><option value="gitlab">GitLab</option><option value="generic">Other / custom</option></select></label>
        </div>
        <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
          <label className="block text-sm font-medium">Repository clone URL<input className="input mt-1 font-mono" required placeholder="https://github.com/acme/shop.git" value={f.gitUrl} onChange={(e) => setF({ ...f, gitUrl: e.target.value })} /></label>
          <label className="block text-sm font-medium">Default branch<input className="input mt-1 font-mono" required value={f.gitBranch} onChange={(e) => setF({ ...f, gitBranch: e.target.value })} /></label>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium">Access token <span className="font-normal text-mute">(private repositories)</span><input className="input mt-1" type="password" autoComplete="off" value={f.gitToken} onChange={(e) => setF({ ...f, gitToken: e.target.value })} /></label>
          <label className="block text-sm font-medium">Deploy to application <span className="font-normal text-mute">(optional)</span><select className="input mt-1" value={f.appId} onChange={(e) => setF({ ...f, appId: e.target.value })}><option value="">None yet</option>{(apps.data ?? []).filter((a) => a.sourceType !== 'compose').map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        </div>
      </div>
      <div><h2 className="mb-2 text-sm font-medium">Pipeline</h2>{tpl.isLoading ? null : <PipelineEditor value={value} onChange={setYaml} />}</div>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <div className="flex gap-2"><button className="btn btn-primary" disabled={create.isPending}>{create.isPending ? 'Creating…' : 'Create pipeline'}</button><Link href="/pipelines" className="btn">Cancel</Link></div>
    </form>
  );
}
