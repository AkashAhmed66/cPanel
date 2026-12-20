export interface UpdateCommit { sha: string; subject: string; author: string; date: string }
export interface CheckResult {
  action: 'check'; ok: boolean; error?: string; current: { sha: string; subject: string; date: string }; target: { sha: string; subject: string; date: string };
  branch: string; ref: string; ahead: number; behind: number; canFastForward: boolean; dirty: boolean; hostPathOk: boolean; migrations: string[]; shortstat: string; commits: UpdateCommit[];
}
export type Outcome = 'running' | 'succeeded' | 'failed' | 'refused' | 'rolled_back' | 'rollback_failed' | 'interrupted';
export interface UpdateRun {
  action: 'check' | 'apply' | 'rollback'; ref: string | null; actorId: string | null; state: 'running' | 'exited'; outcome: Outcome; exitCode: number;
  startedAt: string; finishedAt: string | null; result: any | null; log: string[];
}
export interface UpdatesStatus { supported: boolean; project: { dir: string; name: string; mountable: boolean } | null; run: UpdateRun | null }

export const shortSha = (s?: string | null) => (s ? s.slice(0, 8) : '');

export function outcomeLabel(run: Pick<UpdateRun, 'action' | 'outcome'>): { text: string; tone: 'ok' | 'bad' | 'warn' | 'mute' } {
  const what = run.action === 'check' ? 'Check' : run.action === 'apply' ? 'Update' : 'Rollback';
  switch (run.outcome) {
    case 'running': return { text: `${what} running…`, tone: 'warn' };
    case 'succeeded': return { text: run.action === 'check' ? 'Check finished' : 'Update finished', tone: 'ok' };
    case 'rolled_back': return { text: 'Rolled back', tone: 'ok' };
    case 'refused': return { text: `${what} refused; nothing changed`, tone: 'warn' };
    case 'failed': return { text: run.action === 'check' ? 'Check failed' : `${what} failed and was undone`, tone: 'bad' };
    case 'rollback_failed': return { text: `${what} failed and could not be undone automatically`, tone: 'bad' };
    default: return { text: `${what} was interrupted`, tone: 'bad' };
  }
}

/** Whether an update can be started from what the last check found, and if not, why in plain words. */
export function applyBlocker(c: CheckResult | null, project: UpdatesStatus['project']): string | null {
  if (!c || !c.ok) return 'Check for updates first.';
  if (project && !project.mountable) return 'Updates need a Linux server: this panel runs from a folder the updater cannot share with Docker (a development machine).';
  if (c.dirty) return 'The installation has local changes to tracked files. Commit or discard them on the server first.';
  if (!c.canFastForward) return 'The new version does not continue the running one (local commits or rewritten history). Update by hand.';
  if (c.ahead === 0) return 'Already up to date.';
  return null;
}

/** The latest check, if it is the latest run and it worked. */
export function latestCheck(s: UpdatesStatus | undefined): CheckResult | null {
  const r = s?.run; return r && r.action === 'check' && r.outcome === 'succeeded' && r.result?.ok ? (r.result as CheckResult) : null;
}

/** A finished update can be undone while nothing has run since; if it ran migrations, undoing also means restoring the database taken just before. */
export function rollbackOffer(run: UpdateRun | null | undefined): { possible: boolean; needsDatabaseRestore: boolean } {
  if (!run || run.action !== 'apply' || run.outcome !== 'succeeded' || run.result?.upToDate) return { possible: false, needsDatabaseRestore: false };
  return { possible: true, needsDatabaseRestore: Number(run.result?.migrationsApplied ?? 0) > 0 };
}
