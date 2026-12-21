'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, RefreshCw, Square, X } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useMe } from '@/components/shell';
import { EmptyState, ErrorBanner, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { KIND_LABEL, RUN_TEXT, RUN_TONE, STEP_TONE, TRIGGER_TEXT, duration, isActive, shortSha, type PipelineView, type RunDetail, type RunView, type StepView } from '@/lib/pipelines';
import { toast } from '@/lib/store';

const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : 'Request failed');

export default function RunPage() {
  const { runId } = useParams<{ runId: string }>(); const me = useMe(); const qc = useQueryClient(); const router = useRouter();
  const can = me.data?.permissions.includes('pipelines:run') ?? false;
  const run = useQuery({ queryKey: ['pipeline-run', runId], queryFn: () => api<RunDetail>(`/pipeline-runs/${runId}`), retry: false, refetchInterval: (q) => (q.state.data && isActive(q.state.data.status) ? 1500 : false) });
  const pipeline = useQuery({ queryKey: ['pipeline', run.data?.pipelineId], enabled: !!run.data, queryFn: () => api<PipelineView>(`/pipelines/${run.data!.pipelineId}`), retry: false });
  const [open, setOpen] = useState<number | null>(null); const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const refresh = () => qc.invalidateQueries({ queryKey: ['pipeline-run', runId] });
  const act = useMutation({ mutationFn: (a: 'cancel' | 'approve' | 'reject') => api(`/pipeline-runs/${runId}/${a}`, { method: 'POST' }), onSuccess: (_d, a) => { toast.ok(a === 'cancel' ? 'Cancel requested' : a === 'approve' ? 'Approved' : 'Rejected'); refresh(); }, onError: fail });
  const retry = useMutation({ mutationFn: () => api<RunView>(`/pipeline-runs/${runId}/retry`, { method: 'POST' }), onSuccess: (r) => { toast.ok(`Run #${r.number} started`); router.push(`/pipelines/runs/${r.id}`); }, onError: fail });

  // open the step that needs attention: the running one, else the first failure
  useEffect(() => {
    if (!run.data || open !== null) return;
    const s = run.data.steps.find((x) => x.status === 'running' || x.status === 'waiting') ?? run.data.steps.find((x) => x.status === 'failed');
    if (s) setOpen(s.position);
  }, [run.data, open]);

  if (run.error instanceof ApiError && run.error.status === 404) return <EmptyState title="Run not found" hint="It may have been removed to keep the history short." />;
  if (!run.data) return <Skeleton className="h-24" />;
  const r = run.data; const live = isActive(r.status);
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-xs text-mute"><Link href="/pipelines" className="hover:underline">Pipelines</Link> / <Link href={`/pipelines/${r.pipelineId}`} className="hover:underline">{pipeline.data?.name ?? '…'}</Link> / #{r.number}</div>
          <h1 className="mt-1 flex items-center gap-3 text-xl font-semibold tracking-tight">Run #{r.number}<span className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-xs font-normal"><span className={`h-2 w-2 rounded-full ${RUN_TONE[r.status]}`} />{RUN_TEXT[r.status]}</span></h1>
          <div className="mt-1 text-sm text-mute">{TRIGGER_TEXT[r.trigger]} · {r.ref.replace('refs/heads/', '')}{r.commitSha ? ` · ${shortSha(r.commitSha)}` : ''}{r.commitMessage ? ` · ${r.commitMessage}` : ''} · {duration(r.startedAt ?? r.createdAt, r.finishedAt, now)}</div>
        </div>
        {can && <div className="flex gap-2">
          {r.status === 'waiting_approval' && <><button className="btn btn-primary" onClick={() => act.mutate('approve')} disabled={act.isPending}><Check size={14} /> Approve</button><button className="btn" onClick={() => act.mutate('reject')} disabled={act.isPending}><X size={14} /> Reject</button></>}
          {live && <button className="btn" onClick={() => act.mutate('cancel')} disabled={act.isPending}><Square size={14} /> Cancel</button>}
          {!live && <button className="btn" onClick={() => retry.mutate()} disabled={retry.isPending}><RefreshCw size={14} /> Run again</button>}
        </div>}
      </div>
      {r.status === 'failed' && r.error && <div className="mb-4"><ErrorBanner>{r.error}</ErrorBanner></div>}
      {r.status === 'waiting_approval' && <div role="note" className="mb-4 rounded-md border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-warn">This run is paused at an approval step. {can ? 'Approve to continue or reject to stop.' : 'Someone with run permission must approve it.'}</div>}
      {r.imageRef && <div className="mb-4 text-xs text-mute">Image <span className="font-mono">{r.imageRef}</span>{r.deploymentId ? ' · deployed' : ''}</div>}
      <div className="space-y-2">{r.steps.map((s) => <Step key={s.position} runId={r.id} s={s} open={open === s.position} onToggle={() => setOpen(open === s.position ? null : s.position)} now={now} />)}</div>
    </div>
  );
}

function Step({ runId, s, open, onToggle, now }: { runId: string; s: StepView; open: boolean; onToggle(): void; now: number }) {
  const active = s.status === 'running' || s.status === 'waiting';
  const log = useQuery({ queryKey: ['pipeline-log', runId, s.position], enabled: open && s.logLength > 0, queryFn: () => api<{ log: string; status: string }>(`/pipeline-runs/${runId}/steps/${s.position}/log`), refetchInterval: active ? 1500 : false, retry: false });
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => { if (active && box.current) box.current.scrollTop = box.current.scrollHeight; }, [log.data?.log, active]);
  return (
    <div className="card overflow-hidden">
      <button className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-hover/70" aria-expanded={open} onClick={onToggle}>
        <span className="flex min-w-0 items-center gap-2"><span className={`h-2.5 w-2.5 shrink-0 rounded-full ${STEP_TONE[s.status]} ${active ? 'animate-pulse' : ''}`} aria-label={s.status} /><span className="font-medium">{s.name}</span><span className="text-xs text-mute">{KIND_LABEL[s.kind]}</span></span>
        <span className="flex shrink-0 items-center gap-3 text-xs text-mute">{s.exitCode !== null && s.exitCode !== 0 && <span>exit {s.exitCode}</span>}<span className="capitalize">{s.status}</span><span>{duration(s.startedAt, s.finishedAt, now)}</span></span>
      </button>
      {s.error && s.status === 'failed' && <div className="border-t border-line bg-bad/5 px-4 py-2 text-xs text-bad">{s.error}</div>}
      {open && (s.logLength > 0
        ? <pre ref={box} className="max-h-96 overflow-auto border-t border-line bg-bg p-3 text-xs leading-relaxed" aria-label={`Log of ${s.name}`}>{log.isLoading ? 'Loading…' : log.data?.log}</pre>
        : <div className="border-t border-line px-4 py-3 text-xs text-mute">{s.status === 'pending' ? 'Not started yet.' : s.status === 'skipped' ? 'Skipped.' : 'No output.'}</div>)}
    </div>
  );
}
