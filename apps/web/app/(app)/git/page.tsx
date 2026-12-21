'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, GitBranch, KeyRound, Rocket } from 'lucide-react';
import Link from 'next/link';
import { useMe } from '@/components/shell';
import { EmptyState, ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { appTone } from '@/lib/apps';
import { STATUS_TEXT, commitUrl, repoLabel, shortSha, type GitRepo } from '@/lib/deployments';
import { toast } from '@/lib/store';

function Commit({ url, sha, subject }: { url: string | null; sha: string | null; subject: string | null }) {
  if (!sha) return <span className="text-mute">commit not recorded</span>;
  const link = commitUrl(url, sha);
  return <span className="min-w-0">{link ? <a className="font-mono text-xs underline" href={link} target="_blank" rel="noopener noreferrer">{shortSha(sha)}</a> : <span className="font-mono text-xs">{shortSha(sha)}</span>}{subject && <span className="ml-2 truncate text-mute">{subject}</span>}</span>;
}

export default function GitRepositories() {
  const me = useMe(); const qc = useQueryClient(); const canDeploy = me.data?.permissions.includes('apps:deploy') ?? false; const canCreate = me.data?.permissions.includes('apps:manage') ?? false;
  const list = useQuery({ queryKey: ['git-repos'], queryFn: () => api<GitRepo[]>('/git'), refetchInterval: 10000 });
  const deploy = useMutation({ mutationFn: (id: string) => api(`/apps/${id}/deploy`, { method: 'POST' }), onSuccess: () => { toast.ok('Deployment started'); qc.invalidateQueries({ queryKey: ['git-repos'] }); }, onError: (e) => toast.error(e instanceof Error ? e.message : 'Request failed') });
  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader title="Git repositories" actions={canCreate && <Link className="btn btn-primary" href="/apps/new">New application</Link>} />
      <p className="max-w-2xl text-sm text-mute">Applications that are built from a Git repository, with the commit that is running now and how the latest attempt went. To add a repository, create an application with the Git source. “Deploy now” builds the branch’s newest commit.</p>
      {list.isLoading ? <Skeleton className="h-32" /> : list.isError ? <ErrorBanner>{list.error instanceof Error ? list.error.message : 'Could not load repositories'}</ErrorBanner> : list.data?.length ? (
        <div className="space-y-3">{list.data.map((r) => (
          <div key={r.id} className="card p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0"><div className="flex items-center gap-2 font-medium"><span className={`h-2 w-2 rounded-full ${appTone(r.status)}`} /><Link className="hover:underline" href={`/apps/${r.id}`}>{r.name}</Link>{r.hasToken && <span title="An access token is stored for this repository" className="inline-flex items-center gap-1 text-xs font-normal text-mute"><KeyRound size={12} /> token</span>}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-mute"><a className="inline-flex items-center gap-1 hover:underline" href={r.url ?? '#'} target="_blank" rel="noopener noreferrer">{repoLabel(r.url)} <ExternalLink size={12} /></a><span className="inline-flex items-center gap-1"><GitBranch size={13} />{r.branch ?? 'default branch'}</span>{r.rootDir && <span>folder {r.rootDir}</span>}</div></div>
              <div className="flex gap-1">{canDeploy && <button className="btn px-2" disabled={deploy.isPending} onClick={() => deploy.mutate(r.id)}><Rocket size={13} /> Deploy now</button>}<Link className="btn px-2" href={`/deployments?app=${r.id}`}>History</Link></div>
            </div>
            <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-xs text-mute">Running now</dt><dd className="flex">{r.live ? <><span className="mr-2 text-xs text-mute">#{r.live.number}</span><Commit url={r.url} sha={r.live.commit} subject={r.live.commitSubject} /></> : <span className="text-mute">nothing is live</span>}</dd></div>
              <div><dt className="text-xs text-mute">Latest attempt</dt><dd className="flex flex-wrap items-center">{r.latest ? <><span className="mr-2 text-xs text-mute">#{r.latest.number} · {STATUS_TEXT[r.latest.status]} · {new Date(r.latest.createdAt).toLocaleString()}</span><Commit url={r.url} sha={r.latest.commit} subject={r.latest.commitSubject} />{r.latest.error && <span className="ml-2 truncate text-xs text-bad" title={r.latest.error}>{r.latest.error}</span>}</> : <span className="text-mute">never deployed</span>}</dd></div>
            </dl>
          </div>))}</div>
      ) : <EmptyState title="No Git applications yet" hint="Create an application and choose Git as its source." />}
    </div>
  );
}
