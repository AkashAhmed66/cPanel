'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowUpCircle, RefreshCw, Undo2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell';
import { ErrorBanner, PageHeader, Skeleton } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { toast } from '@/lib/store';
import { applyBlocker, latestCheck, outcomeLabel, rollbackOffer, shortSha, type UpdatesStatus } from '@/lib/updates';

const TONE = { ok: 'border-ok/40 bg-ok/10 text-ok', bad: 'border-bad/40 bg-bad/10 text-bad', warn: 'border-warn bg-warn/10 text-warn', mute: 'border-line text-mute' };

export default function Updates() {
  const me = useMe(); const qc = useQueryClient(); const canManage = me.data?.permissions.includes('updates:manage') ?? false;
  // while an updater runs the panel itself restarts, so a failed request then is expected: keep asking
  const st = useQuery({ queryKey: ['updates'], queryFn: () => api<UpdatesStatus>('/updates'), retry: true, retryDelay: 3000, refetchInterval: (q) => (q.state.data?.run?.state === 'running' || q.state.status === 'error' ? 3000 : 30000) });
  const [ref, setRef] = useState(''); const [pw, setPw] = useState(''); const [code, setCode] = useState(''); const [needCode, setNeedCode] = useState(false);
  const [confirm, setConfirm] = useState(''); const [restoreDb, setRestoreDb] = useState(false); const [error, setError] = useState(''); const [mode, setMode] = useState<'update' | 'rollback' | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ['updates'] });
  const onErr = (e: unknown) => { if (e instanceof ApiError && e.message === 'TOTP_REQUIRED') { setNeedCode(true); setError('Enter the 6-digit code from your authenticator app.'); } else setError(e instanceof Error ? e.message : 'Request failed'); };
  const check = useMutation({ mutationFn: () => api('/updates/check', { method: 'POST', json: ref ? { ref } : {} }), onSuccess: () => { toast.ok('Checking…'); refresh(); }, onError: (e) => toast.error(e instanceof Error ? e.message : 'Request failed') });
  const start = useMutation({
    mutationFn: () => mode === 'update'
      ? api('/updates/apply', { method: 'POST', json: { ...(ref ? { ref } : {}), password: pw, ...(code ? { code } : {}), confirm: 'update' } })
      : api('/updates/rollback', { method: 'POST', json: { restoreDb, password: pw, ...(code ? { code } : {}), confirm: 'rollback' } }),
    onSuccess: () => { setMode(null); setPw(''); setCode(''); setConfirm(''); setError(''); setNeedCode(false); toast.ok(mode === 'update' ? 'Update started' : 'Rollback started'); refresh(); }, onError: onErr,
  });

  const s = st.data; const run = s?.run; const found = latestCheck(s); const running = run?.state === 'running';
  const blocker = applyBlocker(found, s?.project ?? null); const offer = rollbackOffer(run);
  const submit = (e: FormEvent) => { e.preventDefault(); setError(''); start.mutate(); };
  const confirmWord = mode === 'update' ? 'update' : 'rollback';

  return (
    <div className="max-w-4xl space-y-5">
      <PageHeader title="Updates" actions={canManage && <button className="btn" disabled={running || check.isPending || !s?.supported} onClick={() => check.mutate()}><RefreshCw size={14} /> Check for updates</button>} />
      <p className="max-w-2xl text-sm text-mute">The panel updates itself from its Git repository. Before anything is replaced it builds the new version while the old one keeps running, saves the database, then switches over and waits until everything is healthy. If the new version does not come up, the old one is put back automatically (with the database restored if the update changed it).</p>

      {st.isLoading ? <Skeleton className="h-24" /> : st.isError && !s ? <ErrorBanner>{running ? 'The panel is restarting as part of the update… this page keeps trying.' : 'Could not load the update status. The panel may be restarting; this page keeps trying.'}</ErrorBanner>
      : !s?.supported ? <ErrorBanner>Updates are not available here: the host agent does not know where the panel is installed. They work when the panel was installed with Docker Compose (see deploy/README.md).</ErrorBanner> : <>
        {s.project && !s.project.mountable && <div role="alert" className="flex gap-2 rounded-md border border-warn bg-warn/10 p-3 text-sm text-warn"><AlertTriangle size={16} className="mt-0.5 shrink-0" /> <span>This panel runs from <span className="font-mono">{s.project.dir}</span>, which is not a Linux path. You can check for updates, but applying one needs a Linux server.</span></div>}

        {run && <div className={`rounded-md border p-4 text-sm ${TONE[outcomeLabel(run).tone]}`}>
          <div className="flex flex-wrap items-center justify-between gap-2"><div className="font-medium">{outcomeLabel(run).text}</div><div className="text-xs opacity-80">started {new Date(run.startedAt).toLocaleString()}{run.finishedAt ? ` · finished ${new Date(run.finishedAt).toLocaleString()}` : ''}</div></div>
          {run.result?.error && <div className="mt-1">{run.result.error}</div>}
          {run.action === 'apply' && run.result?.ok && !run.result.upToDate && <div className="mt-1">Now at <span className="font-mono">{shortSha(run.result.to)}</span> (was <span className="font-mono">{shortSha(run.result.from)}</span>){run.result.migrationsApplied ? ` · ${run.result.migrationsApplied} database migration(s) applied` : ''}.</div>}
          {run.result?.upToDate && <div className="mt-1">Already up to date.</div>}
          {run.result?.rolledBack && <div className="mt-1">Back on <span className="font-mono">{shortSha(run.result.from)}</span>{run.result.dbRestored ? ', database restored from the backup taken before the update' : ''}.</div>}
          {run.log.length > 0 && <details className="mt-2" open={running || run.outcome === 'failed' || run.outcome === 'rollback_failed'}><summary className="cursor-pointer text-xs">Log ({run.log.length} lines)</summary><pre className="mt-1 max-h-72 overflow-auto rounded bg-bg p-2 font-mono text-xs text-fg">{run.log.join('\n')}</pre></details>}
        </div>}

        {found && <div className="card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><div className="font-medium">{found.ahead > 0 ? `${found.ahead} newer commit${found.ahead === 1 ? '' : 's'} available` : 'You are up to date'}</div>
              <div className="text-xs text-mute">running <span className="font-mono">{shortSha(found.current.sha)}</span> “{found.current.subject}”{found.ahead > 0 && <> → <span className="font-mono">{shortSha(found.target.sha)}</span> “{found.target.subject}”</>}{found.branch ? ` · branch ${found.branch}` : ''}</div></div>
            {canManage && found.ahead > 0 && <button className="btn btn-primary" disabled={!!blocker || running} title={blocker ?? ''} onClick={() => { setMode('update'); setError(''); }}><ArrowUpCircle size={14} /> Update…</button>}
          </div>
          {blocker && found.ahead > 0 && <div className="mt-2 text-sm text-warn">{blocker}</div>}
          {found.migrations.length > 0 && <div className="mt-2 text-sm text-warn">This update changes the database ({found.migrations.join(', ')}). The panel saves a copy first and can restore it if the update fails.</div>}
          {found.commits.length > 0 && <ul className="mt-3 divide-y divide-line text-sm">{found.commits.map((c) => <li key={c.sha} className="flex gap-3 py-1.5"><span className="font-mono text-xs text-mute">{shortSha(c.sha)}</span><span className="min-w-0 flex-1 truncate">{c.subject}</span><span className="text-xs text-mute">{c.author}</span></li>)}</ul>}
          {found.shortstat && <div className="mt-2 text-xs text-mute">{found.shortstat.trim()}</div>}
        </div>}

        {canManage && <details className="text-sm"><summary className="cursor-pointer text-mute">Update to a specific branch or tag</summary>
          <label className="mt-2 block font-medium">Branch or tag<input className="input mt-1 max-w-xs" placeholder="default: this installation's upstream branch" maxLength={100} value={ref} onChange={(e) => setRef(e.target.value)} /></label>
          <p className="mt-1 text-xs text-mute">Press “Check for updates” to see what it would bring. Only moving forward is allowed.</p></details>}

        {canManage && offer.possible && !running && <div className="card flex flex-wrap items-center justify-between gap-3 p-4"><div><div className="font-medium">Undo the last update</div><div className="text-xs text-mute">{offer.needsDatabaseRestore ? 'That update changed the database, so undoing it also restores the copy taken before it: everything saved in the panel since then is lost.' : 'Puts the previous version back. The database is not touched.'}</div></div>
          <button className="btn px-3 text-bad" onClick={() => { setMode('rollback'); setRestoreDb(offer.needsDatabaseRestore); setError(''); }}><Undo2 size={14} /> Roll back…</button></div>}

        {mode && <form onSubmit={submit} className="card space-y-3 border-warn p-5" aria-label={mode === 'update' ? 'Confirm update' : 'Confirm rollback'}>
          <h2 className="font-medium">{mode === 'update' ? `Update to ${shortSha(found?.target.sha)}` : 'Roll back the last update'}</h2>
          <p className="text-sm text-mute">{mode === 'update' ? 'The panel is unavailable for a short time while the new version starts. This runs code from the repository’s remote on this server, with access to Docker: only do it if you trust that remote.' : offer.needsDatabaseRestore ? 'The panel is unavailable while the old version and its database copy are put back. Data saved since the update is lost.' : 'The panel is unavailable for a short time while the previous version starts.'}</p>
          <div className="grid gap-3 sm:grid-cols-3"><label className="text-sm font-medium">Your password<input className="input mt-1" type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} /></label>
            {needCode && <label className="text-sm font-medium">Authenticator code<input className="input mt-1" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} /></label>}
            <label className="text-sm font-medium">Type “{confirmWord}” to confirm<input className="input mt-1" required value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label></div>
          {mode === 'rollback' && offer.needsDatabaseRestore && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={restoreDb} onChange={(e) => setRestoreDb(e.target.checked)} /> Restore the database copy (required: the update changed the database)</label>}
          {error && <ErrorBanner>{error}</ErrorBanner>}
          <div className="flex gap-2"><button className="btn btn-primary" disabled={start.isPending || confirm !== confirmWord || !pw || (mode === 'rollback' && offer.needsDatabaseRestore && !restoreDb)}>{mode === 'update' ? 'Start the update' : 'Start the rollback'}</button><button type="button" className="btn" onClick={() => { setMode(null); setError(''); setPw(''); setConfirm(''); }}>Cancel</button></div>
        </form>}
      </>}
    </div>
  );
}
