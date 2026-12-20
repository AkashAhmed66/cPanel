import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { MAX_LOG, type BackupRepo, type RunRecord, type ScheduleRecord, type TargetRecord } from '../backups/types';

const run = (r: any): RunRecord => ({ ...r, sizeBytes: r.sizeBytes === null || r.sizeBytes === undefined ? null : Number(r.sizeBytes), items: (r.items ?? []) as any });

export class PrismaBackupRepo implements BackupRepo {
  constructor(private db: PrismaClient) {}
  async listTargets() { return (await this.db.backupTarget.findMany({ orderBy: { createdAt: 'asc' } })) as TargetRecord[]; }
  async getTarget(id: string) { return (await this.db.backupTarget.findUnique({ where: { id } })) as TargetRecord | null; }
  async findTargetByName(name: string) { return (await this.db.backupTarget.findUnique({ where: { name } })) as TargetRecord | null; }
  async createTarget(t: any) { return (await this.db.backupTarget.create({ data: t })) as TargetRecord; }
  async deleteTarget(id: string) { await this.db.backupTarget.delete({ where: { id } }); }
  async listSchedules() { return (await this.db.backupSchedule.findMany({ orderBy: { createdAt: 'asc' } })) as ScheduleRecord[]; }
  async getSchedule(id: string) { return (await this.db.backupSchedule.findUnique({ where: { id } })) as ScheduleRecord | null; }
  async findScheduleByName(name: string) { return (await this.db.backupSchedule.findUnique({ where: { name } })) as ScheduleRecord | null; }
  async createSchedule(s: any) { return (await this.db.backupSchedule.create({ data: s })) as ScheduleRecord; }
  async updateSchedule(id: string, patch: any) { return (await this.db.backupSchedule.update({ where: { id }, data: patch })) as ScheduleRecord; }
  async deleteSchedule(id: string) { await this.db.backupSchedule.delete({ where: { id } }); }
  async createRun(r: any) { return run(await this.db.backupRun.create({ data: r })); }
  async getRun(id: string) { const r = await this.db.backupRun.findUnique({ where: { id } }); return r ? run(r) : null; }
  async listRuns(limit: number) { return (await this.db.backupRun.findMany({ orderBy: { startedAt: 'desc' }, take: limit })).map(run); }
  async runsForTarget(targetId: string) { return (await this.db.backupRun.findMany({ where: { targetId } })).map(run); }
  async runsForSchedule(scheduleId: string) { return (await this.db.backupRun.findMany({ where: { scheduleId }, orderBy: { startedAt: 'desc' } })).map(run); }
  async updateRun(id: string, patch: any) { const { sizeBytes, ...rest } = patch; return run(await this.db.backupRun.update({ where: { id }, data: { ...rest, ...(sizeBytes !== undefined ? { sizeBytes: sizeBytes === null ? null : BigInt(sizeBytes) } : {}) } })); }
  async appendLog(id: string, text: string) { await this.db.$executeRaw`UPDATE "BackupRun" SET "log" = "log" || ${text} WHERE "id" = ${id} AND length("log") < ${MAX_LOG}`; }
  async deleteRun(id: string) { await this.db.backupRun.delete({ where: { id } }); }
}

export class MemoryBackupRepo implements BackupRepo {
  targets = new Map<string, TargetRecord>(); schedules = new Map<string, ScheduleRecord>(); runs = new Map<string, RunRecord>();
  async listTargets() { return [...this.targets.values()]; }
  async getTarget(id: string) { return this.targets.get(id) ?? null; }
  async findTargetByName(n: string) { return [...this.targets.values()].find((t) => t.name === n) ?? null; }
  async createTarget(t: any) { const r: TargetRecord = { id: randomUUID(), createdAt: new Date(), ...t }; this.targets.set(r.id, r); return r; }
  async deleteTarget(id: string) { this.targets.delete(id); }
  async listSchedules() { return [...this.schedules.values()]; }
  async getSchedule(id: string) { return this.schedules.get(id) ?? null; }
  async findScheduleByName(n: string) { return [...this.schedules.values()].find((t) => t.name === n) ?? null; }
  async createSchedule(s: any) { const r: ScheduleRecord = { id: randomUUID(), enabled: true, lastRunAt: null, createdAt: new Date(), ...s }; this.schedules.set(r.id, r); return r; }
  async updateSchedule(id: string, patch: any) { const r = { ...this.schedules.get(id)!, ...patch }; this.schedules.set(id, r); return r; }
  async deleteSchedule(id: string) { this.schedules.delete(id); for (const r of this.runs.values()) if (r.scheduleId === id) r.scheduleId = null; }
  async createRun(r: any) { const x: RunRecord = { id: randomUUID(), status: 'running', items: [], sizeBytes: null, error: null, log: '', verifiedAt: null, verifyOk: null, startedAt: new Date(), finishedAt: null, ...r }; this.runs.set(x.id, x); return x; }
  async getRun(id: string) { return this.runs.get(id) ?? null; }
  async listRuns(limit: number) { return [...this.runs.values()].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime()).slice(0, limit); }
  async runsForTarget(id: string) { return [...this.runs.values()].filter((r) => r.targetId === id); }
  async runsForSchedule(id: string) { return [...this.runs.values()].filter((r) => r.scheduleId === id).sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime()); }
  async updateRun(id: string, patch: any) { const r = { ...this.runs.get(id)!, ...patch }; this.runs.set(id, r); return r; }
  async appendLog(id: string, text: string) { const r = this.runs.get(id); if (r && r.log.length < MAX_LOG) r.log += text; }
  async deleteRun(id: string) { this.runs.delete(id); }
}
