export type RunStatus = 'running' | 'succeeded' | 'partial' | 'failed';
export const BACKUP_ITEMS = ['panel', 'apps', 'databases', 'mail', 'dns'] as const;
export type BackupItemKind = (typeof BACKUP_ITEMS)[number];

export interface ManifestItem {
  kind: 'panel' | 'volume' | 'database' | 'dns'; name: string; key: string; size: number; sha256: string; encSize: number; ok: boolean; error?: string;
  meta?: { volumeKind?: string; engine?: string; file?: string; backupKind?: string; slug?: string };
}
export interface TargetRecord { id: string; name: string; kind: 'local' | 's3' | 'sftp'; configEnc: string; createdAt: Date }
export interface ScheduleRecord { id: string; name: string; cron: string; targetId: string; items: string[]; keepLast: number; keepDays: number | null; verify: boolean; enabled: boolean; lastRunAt: Date | null; createdAt: Date }
export interface RunRecord {
  id: string; targetId: string; scheduleId: string | null; status: RunStatus; trigger: 'manual' | 'schedule'; prefix: string; items: ManifestItem[]; requested: string[];
  sizeBytes: number | null; error: string | null; log: string; actorId: string | null; verifiedAt: Date | null; verifyOk: boolean | null; startedAt: Date; finishedAt: Date | null;
}
export const MAX_LOG = 100_000;

export interface BackupRepo {
  listTargets(): Promise<TargetRecord[]>; getTarget(id: string): Promise<TargetRecord | null>; findTargetByName(name: string): Promise<TargetRecord | null>;
  createTarget(t: Pick<TargetRecord, 'name' | 'kind' | 'configEnc'>): Promise<TargetRecord>; deleteTarget(id: string): Promise<void>;
  listSchedules(): Promise<ScheduleRecord[]>; getSchedule(id: string): Promise<ScheduleRecord | null>; findScheduleByName(name: string): Promise<ScheduleRecord | null>;
  createSchedule(s: Pick<ScheduleRecord, 'name' | 'cron' | 'targetId' | 'items' | 'keepLast' | 'keepDays' | 'verify'>): Promise<ScheduleRecord>;
  updateSchedule(id: string, patch: Partial<Omit<ScheduleRecord, 'id'>>): Promise<ScheduleRecord>; deleteSchedule(id: string): Promise<void>;
  createRun(r: Pick<RunRecord, 'targetId' | 'scheduleId' | 'trigger' | 'prefix' | 'requested' | 'actorId'>): Promise<RunRecord>;
  getRun(id: string): Promise<RunRecord | null>; listRuns(limit: number): Promise<RunRecord[]>; runsForTarget(targetId: string): Promise<RunRecord[]>; runsForSchedule(scheduleId: string): Promise<RunRecord[]>;
  updateRun(id: string, patch: Partial<Omit<RunRecord, 'id'>>): Promise<RunRecord>; appendLog(id: string, text: string): Promise<void>; deleteRun(id: string): Promise<void>;
}
