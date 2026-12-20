import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import type { AgentClient } from '@panel/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { slugify } from '../apps/apps.service';
import { AGENT, APP_REPO, PIPELINE_REPO, SECRETS } from '../infra/tokens';
import type { AppRepo } from '../apps/types';
import type { SecretService } from '../secrets/secret.service';
import { firedBetween, parseCron } from './cron';
import { DefinitionError, SECRET_NAME, STARTER_YAML, branchMatches, parseDefinition, plan, type PipelineDefinition } from './definition';
import { RunnerService } from './runner.service';
import { TERMINAL, type PipelineRecord, type PipelineRepo, type RunRecord, type StepRecord, type Trigger } from './types';

const GIT_URL_RE = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?\/[A-Za-z0-9._~\/%+-]+$/;
const BRANCH_RE = /^[A-Za-z0-9._\/-]{1,100}$/;
const MAX_QUEUED = 20;

export const createSchema = z.object({
  name: z.string().trim().min(1).max(60), appId: z.string().uuid().nullable().optional(),
  provider: z.enum(['github', 'gitlab', 'generic']).default('generic'),
  gitUrl: z.string().trim().max(300), gitBranch: z.string().trim().default('main'), gitToken: z.string().max(500).optional(),
  yaml: z.string().max(70_000).default(STARTER_YAML),
});
export const updateSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(), appId: z.string().uuid().nullable().optional(), provider: z.enum(['github', 'gitlab', 'generic']).optional(),
  gitUrl: z.string().trim().max(300).optional(), gitBranch: z.string().trim().optional(), gitToken: z.string().max(500).nullable().optional(),
  yaml: z.string().max(70_000).optional(), enabled: z.boolean().optional(),
}).strict();
export const secretSchema = z.object({ value: z.string().min(1).max(8192) }).strict();
export const runSchema = z.object({ ref: z.string().trim().regex(BRANCH_RE).optional() }).strict();

const hexSecret = () => randomBytes(24).toString('hex');
const safeEqual = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export interface HookRequest { headers: Record<string, string | string[] | undefined>; rawBody: Buffer | undefined; body: any }

@Injectable()
export class PipelinesService implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('Pipelines');
  private timer: NodeJS.Timeout | null = null;
  constructor(
    @Inject(PIPELINE_REPO) private repo: PipelineRepo, @Inject(APP_REPO) private apps: AppRepo, @Inject(SECRETS) private secrets: SecretService,
    @Inject(AGENT) private agent: AgentClient, private runner: RunnerService, private audit: AuditService,
  ) {}

  onModuleInit() { if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) this.timer = setInterval(() => void this.tick().catch((e) => this.log.warn((e as Error).message)), 30_000).unref(); }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  // ---------------- definitions ----------------

  private def(p: Pick<PipelineRecord, 'yaml'>): PipelineDefinition | null { try { return parseDefinition(p.yaml); } catch { return null; } }
  private validated(text: string): PipelineDefinition {
    try { return parseDefinition(text); } catch (e) { if (e instanceof DefinitionError) throw new BadRequestException(`The pipeline is not valid: ${e.problems.join('; ')}`); throw e; }
  }
  validate(text: string) {
    try {
      const d = parseDefinition(text);
      return { ok: true as const, steps: plan(d).map((s) => ({ id: s.stepId, name: s.name, kind: s.kind })), triggers: { push: d.on.push?.branches ?? [], manual: d.on.manual, schedule: d.on.schedule ?? null } };
    } catch (e) { return { ok: false as const, problems: e instanceof DefinitionError ? e.problems : [(e as Error).message] }; }
  }
  template() { return { yaml: STARTER_YAML }; }

  private checkGit(url: string, branch: string) {
    if (!GIT_URL_RE.test(url)) throw new BadRequestException('Use the https:// (or http://) clone URL of the repository, without credentials');
    if (!BRANCH_RE.test(branch) || branch.includes('..')) throw new BadRequestException('Invalid branch name');
  }
  private async checkApp(appId: string | null | undefined) {
    if (!appId) return;
    const a = await this.apps.getApp(appId);
    if (!a) throw new BadRequestException('That application does not exist');
    if (a.sourceType === 'compose') throw new BadRequestException('A pipeline can deploy to an image, git or upload application, not a compose application');
  }

  /** Secrets a pipeline refers to but has not defined: shown as warnings, since they can be added after the pipeline is saved. */
  private async warnings(p: PipelineRecord, d: PipelineDefinition | null) {
    if (!d) return [];
    const have = new Set((await this.repo.listSecrets(p.id)).map((s) => s.name));
    const out: string[] = [];
    for (const s of d.steps) if ('run' in s) for (const n of s.secrets) if (!have.has(n)) out.push(`Step "${s.id}" uses the secret ${n}, which is not defined yet`);
    if (d.steps.some((s) => 'uses' in s && s.uses === 'deploy') && !p.appId) out.push('A deploy step needs an application: choose one in the pipeline settings');
    return out;
  }

  async view(p: PipelineRecord, withLast = true) {
    const d = this.def(p);
    const last = withLast ? (await this.repo.listRuns(p.id, 1))[0] ?? null : null;
    return {
      id: p.id, name: p.name, slug: p.slug, appId: p.appId, provider: p.provider, gitUrl: p.gitUrl, gitBranch: p.gitBranch, hasToken: !!p.gitTokenEnc, enabled: p.enabled, yaml: p.yaml,
      valid: !!d, triggers: d ? { push: d.on.push?.branches ?? [], manual: d.on.manual, schedule: d.on.schedule ?? null } : null, webhookPath: `/api/hooks/pipelines/${p.id}`,
      secrets: (await this.repo.listSecrets(p.id)).map((s) => ({ name: s.name, createdAt: s.createdAt })), warnings: await this.warnings(p, d),
      lastRun: last ? this.runView(last) : null, createdAt: p.createdAt,
    };
  }
  async list() { return Promise.all((await this.repo.list()).map((p) => this.view(p))); }
  async get(id: string) { const p = await this.repo.get(id); if (!p) throw new NotFoundException('Pipeline not found'); return p; }
  async detail(id: string) { return this.view(await this.get(id)); }

  async create(actor: string, b: z.infer<typeof createSchema>) {
    this.validated(b.yaml); this.checkGit(b.gitUrl, b.gitBranch); await this.checkApp(b.appId);
    const slug = slugify(b.name);
    if (!slug) throw new BadRequestException('Name must contain letters or digits');
    if (await this.repo.findBySlug(slug)) throw new ConflictException('A pipeline with a similar name already exists');
    const secret = hexSecret();
    const p = await this.repo.create({ name: b.name, slug, appId: b.appId ?? null, provider: b.provider, gitUrl: b.gitUrl, gitBranch: b.gitBranch, gitTokenEnc: b.gitToken ? this.secrets.encrypt(b.gitToken) : null, webhookSecretEnc: this.secrets.encrypt(secret), yaml: b.yaml, createdBy: actor });
    await this.audit.record({ actorId: actor, action: 'pipeline.created', target: p.id, meta: { name: p.name, provider: p.provider } });
    return { ...(await this.view(p)), webhookSecret: secret };
  }

  async update(actor: string, id: string, b: z.infer<typeof updateSchema>) {
    const p = await this.get(id);
    if (b.yaml !== undefined) this.validated(b.yaml);
    this.checkGit(b.gitUrl ?? p.gitUrl, b.gitBranch ?? p.gitBranch);
    if (b.appId !== undefined) await this.checkApp(b.appId);
    const patch: Partial<PipelineRecord> = {
      ...(b.name ? { name: b.name } : {}), ...(b.appId !== undefined ? { appId: b.appId } : {}), ...(b.provider ? { provider: b.provider } : {}), ...(b.gitUrl ? { gitUrl: b.gitUrl } : {}),
      ...(b.gitBranch ? { gitBranch: b.gitBranch } : {}), ...(b.yaml !== undefined ? { yaml: b.yaml } : {}), ...(b.enabled !== undefined ? { enabled: b.enabled } : {}),
      ...(b.gitToken !== undefined ? { gitTokenEnc: b.gitToken === null ? null : this.secrets.encrypt(b.gitToken) } : {}),
    };
    const u = await this.repo.update(id, patch);
    await this.audit.record({ actorId: actor, action: 'pipeline.updated', target: id, meta: { fields: Object.keys(b).filter((k) => k !== 'gitToken' && k !== 'yaml'), yaml: b.yaml !== undefined, token: b.gitToken === undefined ? undefined : b.gitToken === null ? 'removed' : 'changed' } });
    return this.view(u);
  }

  async remove(actor: string, id: string) {
    const p = await this.get(id);
    if ((await this.repo.listRuns(id, 200)).some((r) => !TERMINAL.includes(r.status))) throw new ConflictException('Cancel the runs in progress first');
    const d = this.def(p);
    for (const s of d?.steps ?? []) if ('run' in s) for (const c of s.cache) await this.agent.ciRemoveCache(this.cachePrefix(p), c.name).catch(() => undefined);
    await this.repo.delete(id);
    await this.audit.record({ actorId: actor, action: 'pipeline.deleted', target: id, meta: { name: p.name } });
  }

  private cachePrefix(p: PipelineRecord) { return p.id.replace(/-/g, '').slice(0, 24); }
  async clearCache(actor: string, id: string) {
    const p = await this.get(id); const d = this.def(p); let n = 0;
    for (const s of d?.steps ?? []) if ('run' in s) for (const c of s.cache) { await this.agent.ciRemoveCache(this.cachePrefix(p), c.name); n++; }
    await this.audit.record({ actorId: actor, action: 'pipeline.cache.cleared', target: id });
    return { cleared: n };
  }

  // ---------------- secrets & webhook ----------------

  async setSecret(actor: string, id: string, name: string, value: string) {
    await this.get(id);
    if (!SECRET_NAME.test(name)) throw new BadRequestException('A secret name is letters, digits and underscores, starting with a letter or underscore');
    if (name.startsWith('PANEL_') || ['CI'].includes(name)) throw new BadRequestException(`${name} is reserved`);
    await this.repo.upsertSecret(id, name, this.secrets.encrypt(value));
    await this.audit.record({ actorId: actor, action: 'pipeline.secret.set', target: id, meta: { name } });
    return { name };
  }
  async deleteSecret(actor: string, id: string, name: string) {
    await this.get(id); await this.repo.deleteSecret(id, name);
    await this.audit.record({ actorId: actor, action: 'pipeline.secret.deleted', target: id, meta: { name } });
  }
  async rotateWebhook(actor: string, id: string) {
    await this.get(id); const secret = hexSecret();
    await this.repo.update(id, { webhookSecretEnc: this.secrets.encrypt(secret) });
    await this.audit.record({ actorId: actor, action: 'pipeline.webhook.rotated', target: id });
    return { webhookPath: `/api/hooks/pipelines/${id}`, webhookSecret: secret };
  }

  // ---------------- runs ----------------

  runView(r: RunRecord) {
    return { id: r.id, pipelineId: r.pipelineId, number: r.number, status: r.status, trigger: r.trigger, ref: r.ref, commitSha: r.commitSha, commitMessage: r.commitMessage, actorId: r.actorId, imageRef: r.imageRef, deploymentId: r.deploymentId, error: r.error, createdAt: r.createdAt, startedAt: r.startedAt, finishedAt: r.finishedAt };
  }
  stepView(s: StepRecord) { return { position: s.position, id: s.stepId, name: s.name, kind: s.kind, status: s.status, exitCode: s.exitCode, error: s.error, decidedBy: s.decidedBy, startedAt: s.startedAt, finishedAt: s.finishedAt, logLength: s.log.length }; }

  private async newRun(p: PipelineRecord, trigger: Trigger, ref: string, actor: string | null, commit?: { sha?: string | null; message?: string | null }) {
    if (!p.enabled) throw new ConflictException('This pipeline is turned off');
    const d = this.validated(p.yaml);
    const active = (await this.repo.listRuns(p.id, 100)).filter((r) => r.status === 'queued').length;
    if (active >= MAX_QUEUED) throw new ConflictException('Too many runs are waiting; try again when some have finished');
    const number = await this.repo.nextNumber(p.id);
    const run = await this.repo.createRun(
      { pipelineId: p.id, number, key: randomBytes(10).toString('hex'), trigger, ref, commitSha: commit?.sha ?? null, commitMessage: commit?.message?.split('\n')[0].slice(0, 200) ?? null, actorId: actor, yaml: p.yaml },
      plan(d).map((s) => ({ stepId: s.stepId, name: s.name, kind: s.kind })),
    );
    void this.runner.pump();
    return run;
  }

  async trigger(actor: string, id: string, ref?: string) {
    const p = await this.get(id); const d = this.validated(p.yaml);
    if (!d.on.manual) throw new BadRequestException('Manual runs are turned off in this pipeline (on.manual: false)');
    const run = await this.newRun(p, 'manual', ref ?? p.gitBranch, actor);
    await this.audit.record({ actorId: actor, action: 'pipeline.run.started', target: id, meta: { run: run.number, ref: run.ref } });
    return this.runView(run);
  }
  async retry(actor: string, runId: string) {
    const old = await this.getRun(runId); const p = await this.get(old.pipelineId);
    if (!TERMINAL.includes(old.status)) throw new ConflictException('Only a finished run can be retried');
    const run = await this.newRun(p, 'retry', old.ref, actor, { sha: old.commitSha, message: old.commitMessage });
    await this.audit.record({ actorId: actor, action: 'pipeline.run.retried', target: p.id, meta: { run: run.number, of: old.number } });
    return this.runView(run);
  }
  async getRun(id: string) { const r = await this.repo.getRun(id); if (!r) throw new NotFoundException('Run not found'); return r; }
  async runDetail(id: string) { const r = await this.getRun(id); return { ...this.runView(r), steps: (await this.repo.listSteps(id)).map((s) => this.stepView(s)) }; }
  async listRuns(pipelineId: string | null, limit = 50) { return (await this.repo.listRuns(pipelineId, Math.min(limit, 200))).map((r) => this.runView(r)); }
  async stepLog(runId: string, position: number, offset: number) {
    await this.getRun(runId);
    const s = (await this.repo.listSteps(runId)).find((x) => x.position === position);
    if (!s) throw new NotFoundException('Step not found');
    return { log: s.log.slice(offset), logLength: s.log.length, status: s.status };
  }
  async cancel(actor: string, id: string) { await this.getRun(id); return this.runView((await this.runner.cancel(actor, id))!); }
  async decide(actor: string, id: string, approve: boolean) {
    await this.getRun(id);
    const r = await this.runner.decide(actor, id, approve);
    if (!r) throw new ConflictException('This run is not waiting for approval');
    return this.runView(r);
  }

  // ---------------- webhooks ----------------

  private header(h: HookRequest['headers'], name: string) { const v = h[name]; return Array.isArray(v) ? v[0] : v; }

  /** Verifies the request with the scheme configured for this pipeline (never one the sender picks), then starts a run for a matching push. */
  async hook(id: string, req: HookRequest) {
    const p = await this.repo.get(id);
    if (!p) throw new NotFoundException('Not found');
    const secret = this.secrets.decrypt(p.webhookSecretEnc);
    if (p.provider === 'github') {
      const sig = this.header(req.headers, 'x-hub-signature-256') ?? '';
      const want = 'sha256=' + createHmac('sha256', secret).update(req.rawBody ?? Buffer.alloc(0)).digest('hex');
      if (!req.rawBody || !safeEqual(sig, want)) throw new UnauthorizedException('Invalid signature');
    } else if (p.provider === 'gitlab') {
      if (!safeEqual(this.header(req.headers, 'x-gitlab-token') ?? '', secret)) throw new UnauthorizedException('Invalid token');
    } else if (!safeEqual(this.header(req.headers, 'x-panel-token') ?? '', secret)) throw new UnauthorizedException('Invalid token');

    const ignored = (reason: string) => ({ triggered: false as const, reason });
    const event = this.header(req.headers, 'x-github-event') ?? this.header(req.headers, 'x-gitlab-event');
    if (p.provider === 'github' && event === 'ping') return ignored('pong');
    if (p.provider === 'github' && event !== 'push') return ignored(`ignored ${event ?? 'unknown'} event`);
    if (p.provider === 'gitlab' && event !== 'Push Hook') return ignored(`ignored ${event ?? 'unknown'} event`);

    const b = req.body ?? {};
    const ref: string = typeof b.ref === 'string' ? b.ref : `refs/heads/${p.gitBranch}`;
    const sha: string | null = (p.provider === 'gitlab' ? b.checkout_sha : p.provider === 'github' ? b.after : b.sha) ?? null;
    if (!ref.startsWith('refs/heads/')) return ignored('not a branch push');
    if (b.deleted === true || (sha && /^0+$/.test(sha))) return ignored('branch deleted');
    if (sha && !/^[0-9a-f]{7,64}$/i.test(sha)) throw new BadRequestException('Invalid commit id');
    const branch = ref.slice('refs/heads/'.length);
    const d = this.def(p);
    if (!d) return ignored('the pipeline definition is invalid');
    if (!p.enabled) return ignored('the pipeline is turned off');
    if (!d.on.push) return ignored('this pipeline does not run on pushes');
    if (!branchMatches(d.on.push.branches, branch)) return ignored(`branch ${branch} is not in the push filter`);
    const message: string | null = b.head_commit?.message ?? (Array.isArray(b.commits) ? b.commits[b.commits.length - 1]?.message : null) ?? b.message ?? null;
    // a provider retries a delivery it thinks failed: do not run the same commit twice in a row
    const recent = (await this.repo.listRuns(p.id, 5)).find((r) => r.trigger === 'webhook' && r.commitSha && sha && r.commitSha === sha && Date.now() - r.createdAt.getTime() < 120_000);
    if (recent) return ignored('this commit was already received');
    const run = await this.newRun(p, 'webhook', ref, null, { sha, message: typeof message === 'string' ? message : null });
    await this.audit.record({ actorId: null, action: 'pipeline.run.started', target: p.id, meta: { run: run.number, ref, trigger: 'webhook' } });
    return { triggered: true as const, run: run.number };
  }

  // ---------------- schedules ----------------

  /** Starts a run for every pipeline whose schedule fired since the last check. Safe to call often; each firing starts exactly one run. */
  async tick(now = new Date()) {
    let started = 0;
    for (const p of await this.repo.list()) {
      const d = this.def(p);
      if (!p.enabled || !d?.on.schedule) continue;
      let spec; try { spec = parseCron(d.on.schedule); } catch { continue; }
      const since = p.lastScheduledAt ?? new Date(now.getTime() - 60_000);
      if (!firedBetween(spec, since, now)) continue;
      await this.repo.update(p.id, { lastScheduledAt: now });
      try { await this.newRun(p, 'schedule', p.gitBranch, null); started++; } catch (e) { this.log.warn(`scheduled run of ${p.slug} skipped: ${(e as Error).message}`); }
    }
    return { started };
  }
}
