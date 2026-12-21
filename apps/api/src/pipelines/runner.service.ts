import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { AgentClient } from '@panel/shared';
import { AuditService } from '../audit/audit.service';
import { DeployService } from '../apps/deploy.service';
import type { Env } from '../config/env';
import { AGENT, ENV, HTTP_POST, PIPELINE_REPO, SECRETS, URL_GUARD } from '../infra/tokens';
import type { SecretService } from '../secrets/secret.service';
import { parseDefinition, plan, type PipelineDefinition, type StepDefinition } from './definition';
import { Masker } from './mask';
import { MAX_STEP_LOG, TERMINAL, type PipelineRecord, type PipelineRepo, type RunRecord, type StepRecord } from './types';

export interface RunnerOptions { maxRuns: number; logFlushMs: number; keepRuns: number; deployTimeoutMs: number; deployPollMs: number }
interface StepOutcome { ok: boolean; error?: string; exitCode?: number }
type Guard = (url: string) => Promise<void>;
type Post = (url: string, body: unknown) => Promise<number>;

const CHECKOUT_SCRIPT = `
if [ -n "$PANEL_GIT_TOKEN" ]; then
  mkdir -p /tmp/gitask
  printf '%s\\n' '#!/bin/sh' 'case "$1" in Username*) echo "$PANEL_GIT_USER";; *) echo "$PANEL_GIT_TOKEN";; esac' > /tmp/gitask/askpass
  chmod +x /tmp/gitask/askpass
  export GIT_ASKPASS=/tmp/gitask/askpass
fi
export GIT_TERMINAL_PROMPT=0
git init -q .
git remote add origin "$PANEL_GIT_URL"
git fetch -q --depth 1 origin "$PANEL_FETCH"
git checkout -q FETCH_HEAD
rm -rf /tmp/gitask
git log -1 --format='Checked out %h: %s'
echo "panel-commit $(git rev-parse HEAD)"
git log -1 --format='panel-subject %s'
`.trim();

/** Batches log lines so a chatty build does not turn into thousands of database writes. */
class LogSink {
  private buf: string[] = []; private timer: NodeJS.Timeout | null = null; private chain: Promise<void> = Promise.resolve();
  constructor(private write: (text: string) => Promise<void>, private mask: (s: string) => string, private everyMs: number) {}
  private size = 0; private full = false;
  push(line: string) {
    if (this.full) return;
    const text = this.mask(line);
    this.size += text.length + 1;
    if (this.size > MAX_STEP_LOG) { this.full = true; this.buf.push('[the log limit was reached; the rest of the output is not stored]'); }
    else this.buf.push(text);
    if (!this.timer) this.timer = setTimeout(() => void this.flush(), this.everyMs);
  }
  flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.buf.length) { const text = this.buf.join('\n') + '\n'; this.buf = []; this.chain = this.chain.then(() => this.write(text)).catch(() => undefined); }
    return this.chain;
  }
}

@Injectable()
export class RunnerService implements OnModuleInit {
  private log = new Logger('Pipelines');
  opts: RunnerOptions = { maxRuns: 2, logFlushMs: 250, keepRuns: 50, deployTimeoutMs: 10 * 60_000, deployPollMs: 1000 };
  private active = new Set<string>(); private inflight = new Set<Promise<void>>(); private pumpChain: Promise<void> = Promise.resolve();

  constructor(
    @Inject(PIPELINE_REPO) private repo: PipelineRepo, @Inject(SECRETS) private secrets: SecretService, @Inject(AGENT) private agent: AgentClient,
    @Inject(ENV) private env: Env, @Inject(URL_GUARD) private guard: Guard, @Inject(HTTP_POST) private post: Post, private deploys: DeployService, private audit: AuditService,
  ) {}

  /** After a restart a running run can never finish (its step container is gone from our view): fail it. Queued and approval-waiting runs carry on. */
  async onModuleInit() {
    try {
      for (const r of await this.repo.listActiveRuns()) {
        if (r.status !== 'running') continue;
        for (const s of await this.repo.listSteps(r.id)) if (s.status === 'running') await this.repo.updateStep(s.id, { status: 'failed', error: 'Interrupted by a panel restart', finishedAt: new Date() });
        await this.repo.updateRun(r.id, { status: 'failed', error: 'Interrupted by a panel restart', finishedAt: new Date() });
        await this.agent.ciRemove(r.key).catch(() => undefined);
      }
      void this.pump();
    } catch (e) { this.log.warn(`recovery skipped: ${(e as Error).message}`); }
  }

  async whenIdle() { for (;;) { await this.pumpChain; if (!this.inflight.size) return; await Promise.allSettled([...this.inflight]); } }

  /** Starts as many queued runs as capacity allows. One run per pipeline at a time, so two pushes never deploy at the same moment. */
  pump(): Promise<void> {
    this.pumpChain = this.pumpChain.then(async () => {
      const queued = (await this.repo.listActiveRuns()).filter((r) => r.status === 'queued');
      for (const run of queued) {
        if (this.active.size >= this.opts.maxRuns) break;
        if (this.active.has(run.id)) continue;
        const sameBusy = [...this.active].some((id) => this.activePipeline.get(id) === run.pipelineId);
        if (sameBusy) continue;
        this.active.add(run.id); this.activePipeline.set(run.id, run.pipelineId);
        const p = this.execute(run.id).catch((e) => this.log.error(`run ${run.id}: ${(e as Error).message}`)).finally(() => { this.active.delete(run.id); this.activePipeline.delete(run.id); this.inflight.delete(p); void this.pump(); });
        this.inflight.add(p);
      }
    }).catch(() => undefined);
    return this.pumpChain;
  }
  private activePipeline = new Map<string, string>();

  async cancel(actor: string, runId: string) {
    const run = await this.repo.getRun(runId);
    if (!run || TERMINAL.includes(run.status)) return run;
    if (run.status === 'running') {
      await this.repo.updateRun(run.id, { cancelRequested: true });
      await this.agent.ciCancel(run.key).catch(() => undefined);
    } else { await this.finishUnstarted(run, 'canceled', `Canceled by a user`); }
    await this.audit.record({ actorId: actor, action: 'pipeline.run.canceled', target: run.pipelineId, meta: { run: run.number } });
    return this.repo.getRun(runId);
  }

  /** A queued or approval-waiting run is finished without running its remaining steps. */
  private async finishUnstarted(run: RunRecord, status: 'canceled' | 'failed', reason: string) {
    for (const s of await this.repo.listSteps(run.id)) if (['pending', 'waiting'].includes(s.status)) await this.repo.updateStep(s.id, { status: status === 'canceled' ? 'canceled' : 'skipped', finishedAt: new Date() });
    await this.repo.updateRun(run.id, { status, error: reason, finishedAt: new Date() });
    await this.agent.ciRemove(run.key).catch(() => undefined);
  }

  /** Approve or reject the step a run is waiting on. Approving resumes the run where it stopped. */
  async decide(actor: string, runId: string, approve: boolean) {
    const run = await this.repo.getRun(runId);
    if (!run || run.status !== 'waiting_approval') return null;
    const step = (await this.repo.listSteps(runId)).find((s) => s.status === 'waiting');
    if (!step) return null;
    await this.repo.updateStep(step.id, approve ? { status: 'succeeded', decidedBy: actor, finishedAt: new Date() } : { status: 'failed', decidedBy: actor, error: 'Rejected', finishedAt: new Date() });
    await this.repo.appendStepLog(step.id, `${approve ? 'Approved' : 'Rejected'} by ${actor}\n`);
    await this.repo.updateRun(runId, { status: 'queued' });
    await this.audit.record({ actorId: actor, action: approve ? 'pipeline.run.approved' : 'pipeline.run.rejected', target: run.pipelineId, meta: { run: run.number, step: step.stepId } });
    void this.pump();
    return this.repo.getRun(runId);
  }

  // ---------------- execution ----------------

  private async execute(runId: string) {
    let run = (await this.repo.getRun(runId))!;
    const pipeline = await this.repo.get(run.pipelineId);
    if (!pipeline) return;
    let def: PipelineDefinition;
    try { def = parseDefinition(run.yaml); } catch (e) { await this.finishUnstarted(run, 'failed', (e as Error).message); return; }
    const planned = plan(def);
    const secretValues = new Map<string, string>();
    for (const s of await this.repo.listSecrets(pipeline.id)) secretValues.set(s.name, this.secrets.decrypt(s.valueEnc));
    const gitToken = pipeline.gitTokenEnc ? this.secrets.decrypt(pipeline.gitTokenEnc) : null;
    const masker = new Masker([...secretValues.values(), ...(gitToken ? [gitToken] : [])]);

    run = await this.repo.updateRun(run.id, { status: 'running', startedAt: run.startedAt ?? new Date() });
    const steps = await this.repo.listSteps(run.id);
    // a resumed run (after an approval) carries its earlier failures with it
    let failed = steps.some((s) => s.status === 'failed' && !this.continueOnError(planned.find((p) => p.stepId === s.stepId)?.def ?? null) && planned.find((p) => p.stepId === s.stepId)?.kind !== 'notify');
    let firstError: string | null = run.error;
    if (failed && !firstError) { const f = steps.find((x) => x.status === 'failed' && x.kind !== 'notify'); if (f) firstError = `${f.name}: ${f.error ?? 'failed'}`; }

    for (const step of steps) {
      if (['succeeded', 'failed', 'skipped', 'canceled'].includes(step.status)) continue;
      const fresh = (await this.repo.getRun(run.id))!;
      if (fresh.cancelRequested) { await this.cancelRemaining(run, steps); await this.finish(run, pipeline, 'canceled', 'Canceled by a user'); return; }
      const sdef = planned.find((p) => p.stepId === step.stepId)?.def ?? null;
      const cond = sdef?.if ?? 'success';
      if ((cond === 'success' && failed) || (cond === 'failure' && !failed)) { await this.repo.updateStep(step.id, { status: 'skipped', finishedAt: new Date() }); continue; }

      if (step.kind === 'approval') {
        const msg = sdef && 'uses' in sdef && sdef.uses === 'approval' ? sdef.with.message : undefined;
        await this.repo.updateStep(step.id, { status: 'waiting', startedAt: new Date() });
        await this.repo.appendStepLog(step.id, `${msg ?? 'Waiting for approval'}\n`);
        await this.repo.updateRun(run.id, { status: 'waiting_approval' });
        return; // the workspace is kept; decide() resumes the run
      }

      await this.repo.updateStep(step.id, { status: 'running', startedAt: new Date() });
      const sink = new LogSink((t) => this.repo.appendStepLog(step.id, t), (s) => masker.mask(s), this.opts.logFlushMs);
      let out: StepOutcome;
      try { out = await this.runStep(run, pipeline, def, step, sdef, secretValues, gitToken, masker, (l) => sink.push(l), failed); }
      catch (e) { out = { ok: false, error: masker.mask((e as Error).message || 'The step failed') }; }
      await sink.flush();
      const after = (await this.repo.getRun(run.id))!;
      if (after.cancelRequested) {
        await this.repo.updateStep(step.id, { status: 'canceled', exitCode: out.exitCode ?? null, error: 'Canceled', finishedAt: new Date() });
        await this.cancelRemaining(run, steps); await this.finish(run, pipeline, 'canceled', 'Canceled by a user'); return;
      }
      await this.repo.updateStep(step.id, { status: out.ok ? 'succeeded' : 'failed', exitCode: out.exitCode ?? null, error: out.ok ? null : (out.error ?? 'Failed'), finishedAt: new Date() });
      if (!out.ok && step.kind !== 'notify' && !this.continueOnError(sdef)) { failed = true; firstError ??= `${step.name}: ${out.error ?? 'failed'}`; }
    }
    await this.finish(run, pipeline, failed ? 'failed' : 'succeeded', failed ? firstError : null);
  }

  private continueOnError(d: StepDefinition | null) { return !!d && d['continue-on-error'] === true; }

  private async cancelRemaining(run: RunRecord, steps: StepRecord[]) {
    for (const s of await this.repo.listSteps(run.id)) if (['pending', 'waiting', 'running'].includes(s.status) && steps.some((x) => x.id === s.id)) await this.repo.updateStep(s.id, { status: s.status === 'running' ? 'canceled' : 'skipped', finishedAt: new Date() });
  }

  private async finish(run: RunRecord, pipeline: PipelineRecord, status: 'succeeded' | 'failed' | 'canceled', error: string | null) {
    await this.repo.updateRun(run.id, { status, error, finishedAt: new Date() });
    await this.agent.ciRemove(run.key).catch(() => undefined);
    await this.audit.record({ actorId: run.actorId, action: `pipeline.run.${status}`, target: pipeline.id, meta: { run: run.number, ...(error ? { error } : {}) } });
    for (const key of await this.repo.pruneRuns(pipeline.id, this.opts.keepRuns)) await this.agent.ciRemove(key).catch(() => undefined);
  }

  private buildEnv(run: RunRecord, pipeline: PipelineRecord, def: PipelineDefinition): Record<string, string> {
    return {
      ...Object.fromEntries(Object.entries(def.env).map(([k, v]) => [k, String(v)])),
      PANEL_PIPELINE: pipeline.slug, PANEL_RUN_NUMBER: String(run.number), PANEL_REF: run.ref, PANEL_BRANCH: run.ref.replace(/^refs\/heads\//, ''),
      ...(run.commitSha ? { PANEL_COMMIT: run.commitSha } : {}),
    };
  }

  private async runStep(
    run: RunRecord, pipeline: PipelineRecord, def: PipelineDefinition, step: StepRecord, sdef: StepDefinition | null,
    secretValues: Map<string, string>, gitToken: string | null, masker: Masker, line: (s: string) => void, failedSoFar: boolean,
  ): Promise<StepOutcome> {
    run = (await this.repo.getRun(run.id)) ?? run; // the checkout step learns the commit, which later steps see in PANEL_COMMIT
    const base = this.buildEnv(run, pipeline, def);
    const cachePrefix = `${pipeline.id.replace(/-/g, '').slice(0, 24)}`;

    if (step.kind === 'checkout') {
      const branch = run.ref.replace(/^refs\/heads\//, '');
      const env = {
        ...base, PANEL_GIT_URL: pipeline.gitUrl, PANEL_FETCH: run.commitSha ?? `refs/heads/${branch}`,
        ...(gitToken ? { PANEL_GIT_TOKEN: gitToken, PANEL_GIT_USER: pipeline.provider === 'github' ? 'x-access-token' : pipeline.provider === 'gitlab' ? 'oauth2' : 'git' } : {}),
      };
      let sha: string | null = null, subject: string | null = null;
      const out = await this.exec({ run: run.key, image: 'alpine/git:2.45.2', script: CHECKOUT_SCRIPT, env, timeoutSec: 600, memoryMb: 512 }, (l) => {
        const c = /^panel-commit ([0-9a-f]{40,64})$/.exec(l), s = /^panel-subject (.*)$/.exec(l);
        if (c) sha = c[1]; else if (s) subject = s[1]; else line(l);
      });
      if (out.ok && sha) await this.repo.updateRun(run.id, { commitSha: sha, ...(run.commitMessage ? {} : { commitMessage: (subject ?? '').slice(0, 200) || null }) });
      return out;
    }

    if (step.kind === 'run' && sdef && 'run' in sdef) {
      const env: Record<string, string> = { ...base, ...Object.fromEntries(Object.entries(sdef.env).map(([k, v]) => [k, String(v)])) };
      for (const name of sdef.secrets) {
        const v = secretValues.get(name);
        if (v === undefined) return { ok: false, error: `the secret ${name} is not defined for this pipeline` };
        env[name] = v;
      }
      return this.exec({
        run: run.key, image: sdef.image, script: sdef.run, env, ...(sdef.workdir ? { workdir: sdef.workdir } : {}), timeoutSec: sdef.timeout, memoryMb: sdef.memory,
        ...(sdef.cpus ? { cpus: sdef.cpus } : {}), ...(sdef.network ? {} : { noNetwork: true }), ...(sdef.cache.length ? { cachePrefix, caches: sdef.cache } : {}),
      }, line);
    }

    if (step.kind === 'build-image' && sdef && 'uses' in sdef && sdef.uses === 'build-image') {
      const tag = `panel/ci-${pipeline.slug}:${run.number}`;
      line(`Building ${tag}`);
      const r = await this.agent.ciBuild({ run: run.key, tag, ...(sdef.with.context ? { context: sdef.with.context } : {}), ...(sdef.with.dockerfile ? { dockerfile: sdef.with.dockerfile } : {}), ...(sdef.with.args ? { buildArgs: Object.fromEntries(Object.entries(sdef.with.args).map(([k, v]) => [k, String(v)])) } : {}) }, line);
      if (!r.ok) return { ok: false, error: r.error ?? 'The image build failed' };
      await this.repo.updateRun(run.id, { imageRef: r.image ?? tag });
      line(`Built ${r.image ?? tag}`);
      return { ok: true };
    }

    if (step.kind === 'deploy') {
      const fresh = (await this.repo.getRun(run.id))!;
      if (!pipeline.appId) return { ok: false, error: 'This pipeline is not linked to an application. Choose one in the pipeline settings.' };
      if (!fresh.imageRef) return { ok: false, error: 'There is no built image to deploy' };
      line(`Deploying ${fresh.imageRef}`);
      const dep = await this.deploys.deployImage(run.actorId ?? pipeline.createdBy ?? 'pipeline', pipeline.appId, fresh.imageRef, `${pipeline.slug}#${run.number}`, { sha: fresh.commitSha ?? null, subject: fresh.commitMessage ?? null });
      await this.repo.updateRun(run.id, { deploymentId: dep.id });
      line(`Deployment #${dep.number} started; waiting for it to become healthy`);
      const done = await this.deploys.waitForDeployment(dep.id, this.opts.deployTimeoutMs, this.opts.deployPollMs);
      for (const l of done.log.split('\n').filter(Boolean).slice(-12)) line(`  ${l}`);
      return done.status === 'failed' ? { ok: false, error: done.error ?? 'The deployment failed' } : { ok: true };
    }

    if (step.kind === 'notify' && sdef && 'uses' in sdef && sdef.uses === 'notify') {
      const url = sdef.with.webhook;
      try { await this.guard(url); } catch (e) { return { ok: false, error: `webhook refused: ${(e as Error).message}` }; }
      const status = failedSoFar ? 'failed' : 'succeeded';
      const payload = {
        event: 'pipeline.run', pipeline: { name: pipeline.name, slug: pipeline.slug }, run: { number: run.number, status, ref: run.ref, commit: run.commitSha, trigger: run.trigger },
        message: masker.mask(sdef.with.message ?? `Pipeline ${pipeline.name} #${run.number} ${status}`),
      };
      const code = await this.post(url, payload);
      line(`Webhook answered ${code}`);
      return code >= 200 && code < 300 ? { ok: true } : { ok: false, error: `the webhook answered ${code}` };
    }
    return { ok: false, error: `unsupported step ${step.kind}` };
  }

  private async exec(spec: Parameters<AgentClient['ciStep']>[0], line: (s: string) => void): Promise<StepOutcome> {
    const r = await this.agent.ciStep(spec, line);
    if (!r.ok) return { ok: false, error: r.error ?? 'The host agent could not run the step' };
    if (r.timedOut) return { ok: false, error: `Timed out after ${spec.timeoutSec ?? 3600} seconds`, exitCode: r.exitCode };
    if (r.canceled) return { ok: false, error: 'Canceled', exitCode: r.exitCode };
    if (r.truncated) return { ok: false, error: 'The step produced more output than the limit and was stopped', exitCode: r.exitCode };
    return r.exitCode === 0 ? { ok: true, exitCode: 0 } : { ok: false, error: `Exited with code ${r.exitCode}`, exitCode: r.exitCode };
  }
}
