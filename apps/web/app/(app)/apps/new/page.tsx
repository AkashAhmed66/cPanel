'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Boxes, CheckCircle2, FileCode2, GitBranch, Upload } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { toast } from '@/lib/store';
import { COMPOSE_EXAMPLE, parseEnvLines, type AppView, type ComposeCheck } from '@/lib/apps';

type Source = 'image' | 'upload' | 'git' | 'compose';
const METHODS = [
  { id: 'image' as const, icon: Boxes, title: 'Docker image', text: 'Run an image from Docker Hub or any registry.' },
  { id: 'upload' as const, icon: Upload, title: 'Upload project', text: 'Upload a .zip or .tar.gz. A Dockerfile is used if present; Node, Python, Go, PHP and static sites are detected.' },
  { id: 'git' as const, icon: GitBranch, title: 'Git repository', text: 'Build from a public or private HTTPS repository.' },
  { id: 'compose' as const, icon: FileCode2, title: 'Docker Compose', text: 'Paste a compose file to run a multi-service stack.' },
];
const num = (v: string) => (v.trim() === '' ? undefined : Number(v));

export default function NewApplication() {
  const router = useRouter(); const qc = useQueryClient();
  const [source, setSource] = useState<Source>('image');
  const [f, setF] = useState({ name: '', image: '', gitUrl: '', gitBranch: '', gitToken: '', port: '', hostPort: '', memoryMb: '', cpus: '', dockerfile: '', rootDir: '' });
  const [compose, setCompose] = useState(COMPOSE_EXAMPLE); const [envText, setEnvText] = useState(''); const [check, setCheck] = useState<ComposeCheck | null>(null);
  const [file, setFile] = useState<File | null>(null); const [deployNow, setDeployNow] = useState(true); const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const create = useMutation({
    mutationFn: async () => {
      const body = {
        name: f.name, sourceType: source, port: num(f.port), hostPort: num(f.hostPort), memoryMb: num(f.memoryMb), cpus: num(f.cpus),
        ...(source === 'compose' ? { compose, env: parseEnvLines(envText) } : {}),
        ...(source === 'image' ? { image: f.image.trim() } : {}),
        ...(source === 'git' ? { gitUrl: f.gitUrl.trim(), gitBranch: f.gitBranch.trim() || undefined, gitToken: f.gitToken || undefined } : {}),
        ...(source === 'upload' || source === 'git' ? { dockerfile: f.dockerfile.trim() || undefined, rootDir: f.rootDir.trim() || undefined } : {}),
      };
      const app = await api<AppView>('/apps', { method: 'POST', json: body });
      if (deployNow) {
        if (source === 'upload') await api(`/apps/${app.id}/deploy/upload`, { method: 'POST', body: file!, headers: { 'content-type': 'application/octet-stream' } });
        else await api(`/apps/${app.id}/deploy`, { method: 'POST' });
      }
      return app;
    },
    onSuccess: (app) => { qc.invalidateQueries({ queryKey: ['apps'] }); toast.ok(deployNow ? 'Application created; deployment started' : 'Application created'); router.push(`/apps/${app.id}`); },
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not create the application'),
  });
  const validate = useMutation({
    mutationFn: () => api<ComposeCheck>('/apps/validate-compose', { method: 'POST', json: { compose, env: parseEnvLines(envText) } }),
    onSuccess: (r) => { setCheck(r); setError(''); },
    onError: (e) => { setCheck(null); setError(e instanceof Error ? e.message : 'Validation failed'); },
  });
  function submit(e: FormEvent) {
    e.preventDefault(); setError('');
    if (source === 'upload' && deployNow && !file) return setError('Choose a .zip, .tar or .tar.gz file to upload.');
    create.mutate();
  }

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="New application" />
      <form onSubmit={submit} className="space-y-6">
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Deployment method</legend>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {METHODS.map(({ id, icon: Icon, title, text }) => (
              <button type="button" key={id} onClick={() => setSource(id)} aria-pressed={source === id}
                className={`card p-4 text-left transition hover:border-accent ${source === id ? 'border-accent ring-1 ring-accent' : ''}`}>
                <Icon size={20} className="text-accent" /><div className="mt-2 font-medium">{title}</div><div className="mt-1 text-xs text-mute">{text}</div>
              </button>))}
          </div>
        </fieldset>

        <div className="card space-y-4 p-5">
          <label className="block text-sm font-medium">Name<input className="input mt-1" required maxLength={60} placeholder="My website" value={f.name} onChange={set('name')} /></label>
          {source === 'compose' && <div className="space-y-4">
            <label className="block text-sm font-medium">Compose file<textarea className="input mt-1 h-64 font-mono text-xs" spellCheck={false} required value={compose} onChange={(e) => { setCompose(e.target.value); setCheck(null); }} /></label>
            <label className="block text-sm font-medium">Variables <span className="font-normal text-mute">(KEY=value per line; available to the file as ${'{'}KEY{'}'}; stored encrypted)</span><textarea className="input mt-1 h-24 font-mono text-xs" spellCheck={false} autoComplete="off" placeholder={'DB_PASSWORD=change-me'} value={envText} onChange={(e) => { setEnvText(e.target.value); setCheck(null); }} /></label>
            <div className="flex items-center gap-3"><button type="button" className="btn" disabled={validate.isPending} onClick={() => validate.mutate()}>{validate.isPending ? 'Checking…' : 'Validate'}</button>
              {check?.ok && <span className="inline-flex items-center gap-1.5 text-sm text-ok"><CheckCircle2 size={16} /> Valid: {check.services.map((s) => s.name).join(', ')}</span>}</div>
            <p className="text-xs text-mute">Host mounts, privileged containers, host networking and external volumes are not allowed. Host ports must be 1024 or higher. Use prebuilt images.</p>
          </div>}
          {source === 'image' && <label className="block text-sm font-medium">Image<input className="input mt-1" required placeholder="nginx:1.27" value={f.image} onChange={set('image')} /></label>}
          {source === 'git' && <>
            <label className="block text-sm font-medium">Repository URL<input className="input mt-1" type="url" required placeholder="https://github.com/owner/repo.git" value={f.gitUrl} onChange={set('gitUrl')} /></label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm font-medium">Branch <span className="font-normal text-mute">(optional)</span><input className="input mt-1" placeholder="main" value={f.gitBranch} onChange={set('gitBranch')} /></label>
              <label className="block text-sm font-medium">Access token <span className="font-normal text-mute">(private repos)</span><input className="input mt-1" type="password" autoComplete="off" value={f.gitToken} onChange={set('gitToken')} /></label>
            </div>
          </>}
          {source === 'upload' && <label className="block text-sm font-medium">Project archive
            <input className="input mt-1 file:mr-3 file:rounded file:border-0 file:bg-accent file:px-3 file:py-1 file:text-white" type="file" accept=".zip,.tar,.gz,.tgz" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <span className="mt-1 block text-xs font-normal text-mute">Up to 256 MB. Each new version is uploaded again from the application page.</span></label>}
          {source !== 'compose' && <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-medium">Container port <span className="font-normal text-mute">(auto-detected if empty)</span><input className="input mt-1" type="number" min={1} max={65535} placeholder="80" value={f.port} onChange={set('port')} /></label>
            <label className="block text-sm font-medium">Fixed host port <span className="font-normal text-mute">(optional)</span><input className="input mt-1" type="number" min={1024} max={65535} placeholder="random" value={f.hostPort} onChange={set('hostPort')} /></label>
            <label className="block text-sm font-medium">Memory limit, MB <span className="font-normal text-mute">(optional)</span><input className="input mt-1" type="number" min={16} value={f.memoryMb} onChange={set('memoryMb')} /></label>
            <label className="block text-sm font-medium">CPU limit <span className="font-normal text-mute">(optional)</span><input className="input mt-1" type="number" min={0.1} step={0.1} value={f.cpus} onChange={set('cpus')} /></label>
          </div>}
          {(source === 'upload' || source === 'git') && <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-medium">Dockerfile path <span className="font-normal text-mute">(optional)</span><input className="input mt-1" placeholder="Dockerfile" value={f.dockerfile} onChange={set('dockerfile')} /></label>
            <label className="block text-sm font-medium">Root directory <span className="font-normal text-mute">(optional)</span><input className="input mt-1" placeholder="apps/web" value={f.rootDir} onChange={set('rootDir')} /></label>
          </div>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={deployNow} onChange={(e) => setDeployNow(e.target.checked)} /> Deploy immediately</label>
        </div>

        {error && <div role="alert" className="rounded-md border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">{error}</div>}
        <div className="flex justify-end gap-2"><button type="button" className="btn" onClick={() => router.back()}>Cancel</button><button className="btn btn-primary" disabled={create.isPending}>{create.isPending ? 'Creating…' : deployNow ? 'Create & deploy' : 'Create'}</button></div>
      </form>
    </div>
  );
}
