import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { MAX_STEP_LOG, type PipelineRecord, type PipelineRepo, type RunRecord, type SecretRecord, type StepRecord } from '../pipelines/types';

export class PrismaPipelineRepo implements PipelineRepo {
  constructor(private db: PrismaClient) {}
  async list() { return (await this.db.pipeline.findMany({ orderBy: { createdAt: 'desc' } })) as PipelineRecord[]; }
  async get(id: string) { return (await this.db.pipeline.findUnique({ where: { id } })) as PipelineRecord | null; }
  async findBySlug(slug: string) { return (await this.db.pipeline.findUnique({ where: { slug } })) as PipelineRecord | null; }
  async create(p: any) { return (await this.db.pipeline.create({ data: p })) as PipelineRecord; }
  async update(id: string, patch: any) { return (await this.db.pipeline.update({ where: { id }, data: patch })) as PipelineRecord; }
  async delete(id: string) { await this.db.pipeline.delete({ where: { id } }); }
  async nextNumber(id: string) { return (await this.db.pipeline.update({ where: { id }, data: { runCounter: { increment: 1 } }, select: { runCounter: true } })).runCounter; }

  async createRun(r: any, steps: { stepId: string; name: string; kind: string }[]) {
    return (await this.db.pipelineRun.create({ data: { ...r, steps: { create: steps.map((s, position) => ({ ...s, position })) } } })) as RunRecord;
  }
  async getRun(id: string) { return (await this.db.pipelineRun.findUnique({ where: { id } })) as RunRecord | null; }
  async listRuns(pipelineId: string | null, limit: number) { return (await this.db.pipelineRun.findMany({ where: pipelineId ? { pipelineId } : {}, orderBy: { createdAt: 'desc' }, take: limit })) as RunRecord[]; }
  async updateRun(id: string, patch: any) { return (await this.db.pipelineRun.update({ where: { id }, data: patch })) as RunRecord; }
  async listSteps(runId: string) { return (await this.db.pipelineStep.findMany({ where: { runId }, orderBy: { position: 'asc' } })) as StepRecord[]; }
  async updateStep(id: string, patch: any) { return (await this.db.pipelineStep.update({ where: { id }, data: patch })) as StepRecord; }
  async appendStepLog(id: string, text: string) { await this.db.$executeRaw`UPDATE "PipelineStep" SET "log" = "log" || ${text} WHERE "id" = ${id} AND length("log") < ${MAX_STEP_LOG}`; }
  async listActiveRuns() { return (await this.db.pipelineRun.findMany({ where: { status: { in: ['queued', 'running', 'waiting_approval'] } }, orderBy: { createdAt: 'asc' } })) as RunRecord[]; }
  async pruneRuns(pipelineId: string, keep: number) {
    const old = await this.db.pipelineRun.findMany({ where: { pipelineId, status: { in: ['succeeded', 'failed', 'canceled'] } }, orderBy: { createdAt: 'desc' }, skip: keep, select: { id: true, key: true } });
    if (old.length) await this.db.pipelineRun.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    return old.map((o) => o.key);
  }

  async listSecrets(pipelineId: string) { return (await this.db.pipelineSecret.findMany({ where: { pipelineId }, orderBy: { name: 'asc' } })) as SecretRecord[]; }
  async upsertSecret(pipelineId: string, name: string, valueEnc: string) { return (await this.db.pipelineSecret.upsert({ where: { pipelineId_name: { pipelineId, name } }, update: { valueEnc }, create: { pipelineId, name, valueEnc } })) as SecretRecord; }
  async deleteSecret(pipelineId: string, name: string) { await this.db.pipelineSecret.deleteMany({ where: { pipelineId, name } }); }
}

export class MemoryPipelineRepo implements PipelineRepo {
  pipelines = new Map<string, PipelineRecord>(); runs = new Map<string, RunRecord>(); steps = new Map<string, StepRecord>(); secrets: SecretRecord[] = [];
  async list() { return [...this.pipelines.values()].reverse(); }
  async get(id: string) { return this.pipelines.get(id) ?? null; }
  async findBySlug(slug: string) { return [...this.pipelines.values()].find((p) => p.slug === slug) ?? null; }
  async create(p: any) { const r: PipelineRecord = { id: randomUUID(), enabled: true, runCounter: 0, lastScheduledAt: null, createdAt: new Date(), updatedAt: new Date(), ...p }; this.pipelines.set(r.id, r); return r; }
  async update(id: string, patch: any) { const r = { ...this.pipelines.get(id)!, ...patch, updatedAt: new Date() }; this.pipelines.set(id, r); return r; }
  async delete(id: string) {
    this.pipelines.delete(id); this.secrets = this.secrets.filter((s) => s.pipelineId !== id);
    for (const r of [...this.runs.values()]) if (r.pipelineId === id) { this.runs.delete(r.id); for (const s of [...this.steps.values()]) if (s.runId === r.id) this.steps.delete(s.id); }
  }
  async nextNumber(id: string) { const p = this.pipelines.get(id)!; p.runCounter++; return p.runCounter; }

  async createRun(r: any, steps: { stepId: string; name: string; kind: any }[]) {
    const run: RunRecord = { id: randomUUID(), status: 'queued', imageRef: null, deploymentId: null, error: null, cancelRequested: false, createdAt: new Date(), startedAt: null, finishedAt: null, ...r };
    this.runs.set(run.id, run);
    steps.forEach((s, position) => { const st: StepRecord = { id: randomUUID(), runId: run.id, position, status: 'pending', exitCode: null, error: null, log: '', decidedBy: null, startedAt: null, finishedAt: null, ...s }; this.steps.set(st.id, st); });
    return run;
  }
  async getRun(id: string) { return this.runs.get(id) ?? null; }
  async listRuns(pipelineId: string | null, limit: number) { return [...this.runs.values()].filter((r) => !pipelineId || r.pipelineId === pipelineId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.number - a.number).slice(0, limit); }
  async updateRun(id: string, patch: any) { const r = { ...this.runs.get(id)!, ...patch }; this.runs.set(id, r); return r; }
  async listSteps(runId: string) { return [...this.steps.values()].filter((s) => s.runId === runId).sort((a, b) => a.position - b.position); }
  async updateStep(id: string, patch: any) { const r = { ...this.steps.get(id)!, ...patch }; this.steps.set(id, r); return r; }
  async appendStepLog(id: string, text: string) { const s = this.steps.get(id); if (s && s.log.length < MAX_STEP_LOG) s.log += text; }
  async listActiveRuns() { return [...this.runs.values()].filter((r) => ['queued', 'running', 'waiting_approval'].includes(r.status)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()); }
  async pruneRuns(pipelineId: string, keep: number) {
    const done = [...this.runs.values()].filter((r) => r.pipelineId === pipelineId && ['succeeded', 'failed', 'canceled'].includes(r.status)).sort((a, b) => b.number - a.number).slice(keep);
    for (const r of done) { this.runs.delete(r.id); for (const s of [...this.steps.values()]) if (s.runId === r.id) this.steps.delete(s.id); }
    return done.map((r) => r.key);
  }
  async listSecrets(pipelineId: string) { return this.secrets.filter((s) => s.pipelineId === pipelineId).sort((a, b) => a.name.localeCompare(b.name)); }
  async upsertSecret(pipelineId: string, name: string, valueEnc: string) {
    const i = this.secrets.findIndex((s) => s.pipelineId === pipelineId && s.name === name);
    const r: SecretRecord = i >= 0 ? { ...this.secrets[i], valueEnc } : { id: randomUUID(), pipelineId, name, valueEnc, createdAt: new Date() };
    if (i >= 0) this.secrets[i] = r; else this.secrets.push(r); return r;
  }
  async deleteSecret(pipelineId: string, name: string) { this.secrets = this.secrets.filter((s) => !(s.pipelineId === pipelineId && s.name === name)); }
}
