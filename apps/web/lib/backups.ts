export type RunStatus = 'running' | 'succeeded' | 'partial' | 'failed';
export interface RunItem { kind: 'panel' | 'volume' | 'database' | 'dns'; name: string; size: number; encSize: number; ok: boolean; error: string | null }
export interface BackupRun { id: string; targetId: string; scheduleId: string | null; status: RunStatus; trigger: 'manual' | 'schedule'; prefix: string; requested: string[]; sizeBytes: number | null; error: string | null; verifiedAt: string | null; verifyOk: boolean | null; startedAt: string; finishedAt: string | null; items: RunItem[]; log?: string }
export interface BackupTarget { id: string; name: string; kind: 'local' | 's3' | 'sftp'; config: Record<string, unknown>; createdAt: string }
export interface BackupSchedule { id: string; name: string; cron: string; targetId: string; items: string[]; keepLast: number; keepDays: number | null; verify: boolean; enabled: boolean; lastRunAt: string | null }
export interface BackupStatus { lastGood: { id: string; at: string; status: RunStatus; verifyOk: boolean | null } | null; scheduled: number; targets: number; running: boolean; keyId: string; unverified: number }
export interface Preview { kind: string; name: string; size: number; entries?: { path: string; size: number; type: string }[]; totalEntries?: number; truncated?: boolean; zones?: { name: string; records: number }[]; engine?: string; note?: string }

export const ITEMS: { id: string; label: string; hint: string }[] = [
  { id: 'panel', label: 'Panel settings and data', hint: 'users, applications, environment variables, domains, certificates, schedules (the panel database)' },
  { id: 'apps', label: 'Application files', hint: 'the volumes of compose applications' },
  { id: 'databases', label: 'Databases', hint: 'a fresh dump of each database' },
  { id: 'mail', label: 'Mail', hint: 'mailboxes and configuration; the mail server pauses for a minute' },
  { id: 'dns', label: 'DNS zones', hint: 'every zone hosted on this server' },
];
export const KIND_LABEL: Record<RunItem['kind'], string> = { panel: 'Panel database', volume: 'Files', database: 'Database', dns: 'DNS zones' };
export const STATUS_TEXT: Record<RunStatus, string> = { running: 'Running', succeeded: 'Succeeded', partial: 'Partly succeeded', failed: 'Failed' };
export const STATUS_TONE: Record<RunStatus, string> = { running: 'bg-warn', succeeded: 'bg-ok', partial: 'bg-warn', failed: 'bg-bad' };
export const TARGET_LABEL: Record<BackupTarget['kind'], string> = { local: 'Folder on this server', s3: 'S3-compatible storage', sftp: 'SFTP server' };

/** "Verified" is the only state that means the backup was read back and matched. */
export function verifyState(r: Pick<BackupRun, 'status' | 'verifyOk' | 'verifiedAt'>): { label: string; tone: 'ok' | 'bad' | 'mute' } {
  if (r.status === 'running') return { label: 'Not checked yet', tone: 'mute' };
  if (r.verifyOk === true) return { label: 'Verified', tone: 'ok' };
  if (r.verifyOk === false) return { label: 'Verification failed', tone: 'bad' };
  return { label: 'Not verified', tone: 'mute' };
}
export const SCHEDULE_PRESETS: { label: string; cron: string }[] = [
  { label: 'Every night at 03:30', cron: '30 3 * * *' }, { label: 'Every Sunday at 02:00', cron: '0 2 * * 0' }, { label: 'Every 6 hours', cron: '0 */6 * * *' }, { label: 'The 1st of each month at 04:00', cron: '0 4 1 * *' },
];
export function describeCron(c: string): string { return SCHEDULE_PRESETS.find((p) => p.cron === c)?.label ?? `cron ${c} (UTC)`; }
export function describeRetention(s: Pick<BackupSchedule, 'keepLast' | 'keepDays'>) { return `Keeps the last ${s.keepLast} backup${s.keepLast === 1 ? '' : 's'}${s.keepDays ? `, none older than ${s.keepDays} days` : ''}`; }
/** What typing to confirm means for each kind of restore. */
export const restoreWarning = (kind: RunItem['kind']) => kind === 'volume' ? 'The files in this volume are replaced by the backup. The application using it is stopped for the restore and started again.' : kind === 'database' ? 'The database is replaced by the backup. Changes made since the backup are lost.' : kind === 'dns' ? 'Each zone is set back to the backed-up records; records added since are removed.' : 'The panel database cannot be restored from here.';
export function ageText(iso: string | null, now = Date.now()): string {
  if (!iso) return 'never'; const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} minutes ago` : s < 129600 ? `${Math.round(s / 3600)} hours ago` : `${Math.round(s / 86400)} days ago`;
}
/** Scopes a token may carry, grouped for the form. The ones that stay with a signed-in person are never offered. */
export const FORBIDDEN_SCOPES = ['roles:manage', 'users:manage', 'terminal:use', 'updates:manage', 'webhooks:manage', 'webhooks:view', 'alerts:manage'];
export function groupScopes(perms: string[]): { area: string; scopes: string[] }[] {
  const g = new Map<string, string[]>();
  for (const p of perms.filter((x) => !FORBIDDEN_SCOPES.includes(x))) { const [a] = p.split(':'); g.set(a, [...(g.get(a) ?? []), p]); }
  return [...g].map(([area, scopes]) => ({ area, scopes })).sort((a, b) => a.area.localeCompare(b.area));
}
