import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { type AgentClient, type BuildResult, type RunSpec } from '@panel/shared';
import { AuditService } from '../audit/audit.service';
import { AGENT, APP_REPO, DB_REPO, SECRETS } from '../infra/tokens';
import type { DbRepo } from '../databases/types';
import type { SecretService } from '../secrets/secret.service';
import { stackName } from './apps.service';
import { APPS_NETWORK, appAlias } from '../domains/nginx.service';
import { RegistriesService } from './registries.service';
import type { AppRecord, AppRepo, DeploymentRecord, Snapshot } from './types';

export interface DeployOptions { attempts: number; intervalMs: number; stableMs: number; maxConcurrent: number }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Gate {
  private active = 0; private waiters: (() => void)[] = [];
  constructor(private max: () => number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    while (this.active >= this.max()) await new Promise<void>((r) => this.waiters.push(r));
    this.active++;
    try { return await fn(); } finally { this.active--; this.waiters.shift()?.(); }
  }
}

@Injectable()
export class DeployService implements OnModuleInit {
  private log = new Logger('Deploy');
  /** Tunable for tests. A container must stay running `stableMs` with no restarts to count as healthy. */
  opts: DeployOptions = { attempts: 30, intervalMs: 1000, stableMs: 4000, maxConcurrent: 2 };
  private gate = new Gate(() => this.opts.maxConcurrent);
  private inflight = new Set<Promise<void>>();

  constructor(@Inject(APP_REPO) private repo: AppRepo, @Inject(SECRETS) private secrets: SecretService, @Inject(AGENT) private agent: AgentClient, private audit: AuditService, private registries: RegistriesService, @Inject(DB_REPO) private dbRepo: DbRepo) {}

  /** Deployments interrupted by an API restart can never finish; mark them failed instead of leaving them "building" forever. */
  async onModuleInit() {
    try {
      for (const a of await this.repo.listApps()) {
        if (a.status !== 'deploying') continue;
        for (const d of await this.repo.listDeployments(a.id)) {
          if (['queued', 'building', 'starting'].includes(d.status)) await this.repo.updateDeployment(d.id, { status: 'failed', error: 'Interrupted by a panel restart', finishedAt: new Date() });
        }
        await this.repo.updateApp(a.id, { status: a.currentDeploymentId ? 'running' : 'failed' });
      }
    } catch (e) { this.log.warn(`reconcile skipped: ${(e as Error).message}`); }
  }

  /** Resolves when every in-flight deployment has settled (used by tests and graceful shutdown). */
  async whenIdle() { while (this.inflight.size) await Promise.allSettled([...this.inflight]); }

  private snapshotOf(a: AppRecord, env: { key: string; valueEnc: string; secret: boolean }[]): Snapshot {
    return { port: a.port, hostPort: a.hostPort, memoryMb: a.memoryMb, cpus: a.cpus, restart: a.restart, composeEnc: a.composeEnc, env: Object.fromEntries(env.map((e) => [e.key, { valueEnc: e.valueEnc, secret: e.secret }])) };
  }

  private async begin(actor: string, appId: string, trigger: 'manual' | 'rollback' | 'pipeline', imageRef: string | null, snapshot?: Snapshot) {
    const a = await this.repo.getApp(appId);
    if (!a) throw new NotFoundException('Application not found');
    if (a.status === 'deploying') throw new ConflictException('A deployment is already in progress for this application');
    const snap = snapshot ?? this.snapshotOf(a, await this.repo.listEnv(appId));
    const dep = await this.repo.createDeployment({ appId, trigger, imageRef, snapshot: snap, actorId: actor });
    await this.repo.updateApp(appId, { status: 'deploying' });
    return { a, dep };
  }

  /** Starts a deployment from the app's configured source. `archive` is required for upload apps. */
  async deploy(actor: string, appId: string, archive?: Uint8Array) {
    const a0 = await this.repo.getApp(appId);
    if (!a0) throw new NotFoundException('Application not found');
    if (a0.sourceType === 'upload' && !archive?.length) throw new BadRequestException('Upload a zip, tar or tar.gz archive to deploy this application');
    if (a0.sourceType !== 'upload' && archive) throw new BadRequestException('This application does not deploy from uploads');
    const { a, dep } = await this.begin(actor, appId, 'manual', null);
    await this.audit.record({ actorId: actor, action: 'app.deploy', target: appId, meta: { deployment: dep.number } });
    if (a.sourceType === 'compose') this.launchStack(dep.id, true);
    else this.launch(dep.id, async (line) => this.resolveImage(a, dep, archive, line));
    return dep;
  }

  /** Deploys an image a pipeline just built (it exists on this host only, so it is never pulled). Compose applications cannot take a single image. */
  async deployImage(actor: string, appId: string, imageRef: string, note: string, commit?: { sha: string | null; subject: string | null }) {
    const a0 = await this.repo.getApp(appId);
    if (!a0) throw new NotFoundException('Application not found');
    if (a0.sourceType === 'compose') throw new BadRequestException('A pipeline cannot deploy a single image to a compose application');
    const { dep } = await this.begin(actor, appId, 'pipeline', imageRef);
    if (commit?.sha && /^[0-9a-f]{40,64}$/.test(commit.sha)) await this.repo.updateDeployment(dep.id, { commit: commit.sha, commitSubject: (commit.subject ?? '').slice(0, 200) || null }); // the history says which commit the pipeline built
    await this.audit.record({ actorId: actor, action: 'app.deploy', target: appId, meta: { deployment: dep.number, pipeline: note } });
    this.launch(dep.id, async (line) => { line(`Deploying ${imageRef} (${note})`); return imageRef; });
    return dep;
  }

  /** Waits until a deployment is live or has failed. */
  async waitForDeployment(depId: string, timeoutMs = 10 * 60_000, pollMs = 1000): Promise<DeploymentRecord> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const d = await this.repo.getDeployment(depId);
      if (!d) throw new NotFoundException('Deployment not found');
      if (['live', 'failed', 'superseded'].includes(d.status)) return d;
      if (Date.now() > until) throw new Error('The deployment did not finish in time');
      await sleep(pollMs);
    }
  }

  async rollback(actor: string, appId: string, targetId: string) {
    const t = await this.repo.getDeployment(targetId);
    if (!t || t.appId !== appId) throw new NotFoundException('Deployment not found');
    if (!t.imageRef || !['superseded', 'live'].includes(t.status)) throw new BadRequestException('Only a previously successful deployment can be rolled back to');
    const app = await this.repo.getApp(appId);
    if (app?.currentDeploymentId === t.id && app.status === 'running') throw new BadRequestException('That deployment is already live');
    const { a, dep } = await this.begin(actor, appId, 'rollback', t.imageRef, t.snapshot);
    if (t.commit) await this.repo.updateDeployment(dep.id, { commit: t.commit, commitSubject: t.commitSubject }); // the code that comes back is that deployment's
    await this.audit.record({ actorId: actor, action: 'app.rollback', target: appId, meta: { to: t.number, deployment: dep.number } });
    if (a.sourceType === 'compose') this.launchStack(dep.id, false);
    else this.launch(dep.id, async (line) => { line(`Rolling back to deployment #${t.number} (${t.imageRef})`); return t.imageRef!; });
    return dep;
  }

  private launch(depId: string, getImage: (line: (s: string) => void) => Promise<string>) {
    const p = this.gate.run(() => this.execute(depId, getImage)).catch((e) => this.log.error(`deployment ${depId}: ${(e as Error).message}`)).finally(() => this.inflight.delete(p));
    this.inflight.add(p);
  }

  private async resolveImage(a: AppRecord, dep: DeploymentRecord, archive: Uint8Array | undefined, line: (s: string) => void): Promise<string> {
    const tag = `panel/${a.slug}:${dep.number}`;
    let r: BuildResult;
    const registries = await this.registries.auths();
    if (a.sourceType === 'image') {
      const auth = await this.registries.authFor(a.image!);
      line(`Pulling ${a.image}${auth ? ` (signed in to ${auth.server})` : ''}`); r = await this.agent.pullImage(a.image!, line, auth);
    }
    else if (a.sourceType === 'git') {
      line(`Building from ${a.gitUrl}${a.gitBranch ? ` (${a.gitBranch})` : ''}`);
      r = await this.agent.buildGit({ url: a.gitUrl!, branch: a.gitBranch ?? undefined, token: a.gitTokenEnc ? this.secrets.decrypt(a.gitTokenEnc) : undefined, tag, dockerfile: a.dockerfile ?? undefined, root: a.rootDir ?? undefined, registries }, line);
    } else { line('Building from uploaded archive'); r = await this.agent.buildArchive(archive!, { tag, dockerfile: a.dockerfile ?? undefined, root: a.rootDir ?? undefined, registries }, line); }
    if (r.commit && /^[0-9a-f]{40,64}$/.test(r.commit)) await this.repo.updateDeployment(dep.id, { commit: r.commit, commitSubject: (r.commitSubject ?? '').slice(0, 200) || null }); // also when the build fails: the history says which commit failed
    if (!r.ok) throw new Error(r.error ?? 'Build failed');
    if (r.detected) line(`Detected: ${r.detected}`);
    // a detected port fills in the app's port only when the user has not chosen one
    if (r.port && !a.port) { await this.repo.updateApp(a.id, { port: r.port }); await this.repo.updateDeployment(dep.id, { snapshot: { ...dep.snapshot, port: r.port } }); line(`Using detected port ${r.port}`); }
    return a.sourceType === 'image' ? a.image! : (r.image ?? tag);
  }

  private async execute(depId: string, getImage: (line: (s: string) => void) => Promise<string>) {
    let dep = (await this.repo.getDeployment(depId))!;
    const app0 = (await this.repo.getApp(dep.appId))!;
    const out = (s: string) => this.repo.appendLog(depId, s.endsWith('\n') ? s : s + '\n').catch(() => {});
    const prev = app0.currentDeploymentId ? await this.repo.getDeployment(app0.currentDeploymentId) : null;
    const prevLive = prev && prev.status === 'live' ? prev : null;
    let prevStopped = false; let startedName: string | null = null;
    try {
      await this.repo.updateDeployment(depId, { status: 'building' });
      await out(`Deployment #${dep.number} started`);
      const imageRef = await getImage(out);
      dep = (await this.repo.getDeployment(depId))!;
      await this.repo.updateDeployment(depId, { imageRef, status: 'starting' });

      const snap = dep.snapshot;
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(snap.env)) env[k] = this.secrets.decrypt(v.valueEnc);
      if (snap.port && env.PORT === undefined) env.PORT = String(snap.port);
      const name = `app-${app0.slug}-${dep.number}`;
      const spec: RunSpec = {
        name, image: imageRef, env, restart: snap.restart as RunSpec['restart'],
        ports: snap.port ? [{ container: snap.port, host: snap.hostPort ?? 0 }] : [],
        ...(snap.memoryMb ? { memoryMb: snap.memoryMb } : {}), ...(snap.cpus ? { cpus: snap.cpus } : {}),
        labels: { 'panel.app': app0.id, 'panel.deployment': dep.id },
        // reachable by the public nginx under a stable name that every new version takes over
        network: APPS_NETWORK, aliases: [appAlias(app0.slug)],
        // private networks of the databases this application is linked to
        extraNetworks: (await this.dbRepo.linksForApp(app0.id)).map((l) => l.instance.networkName),
      };
      // A fixed host port cannot be shared by two containers: free it first, restore the old version on failure.
      if (snap.hostPort && prevLive?.containerName) { await out(`Stopping previous version to free port ${snap.hostPort}`); await this.agent.containerAction(prevLive.containerName, 'stop'); prevStopped = true; }
      await out(`Starting container ${name}`);
      const detail = await this.agent.runContainer(spec); startedName = name;
      const hostPort = snap.port ? detail.ports.find((p) => p.private === snap.port && p.public)?.public ?? null : null;
      await this.repo.updateDeployment(depId, { containerId: detail.id, containerName: name, hostPort });

      await out('Waiting for the container to become healthy');
      const health = await this.waitHealthy(name);
      if (!health.ok) {
        const logs = await this.agent.logs(name, 40).catch(() => '');
        if (logs) await out(`--- last container output ---\n${logs}`);
        throw new Error(health.reason);
      }

      await this.repo.updateDeployment(depId, { status: 'live', finishedAt: new Date() });
      await this.repo.updateApp(dep.appId, { status: 'running', currentDeploymentId: depId });
      await out(`Deployment #${dep.number} is live${hostPort ? ` on port ${hostPort}` : ''}`);
      if (prevLive?.containerName) {
        await this.agent.removeContainer(prevLive.containerName).catch((e) => out(`Could not remove previous container: ${(e as Error).message}`));
        await this.repo.updateDeployment(prevLive.id, { status: 'superseded' });
      }
      await this.audit.record({ actorId: dep.actorId, action: 'app.deploy.succeeded', target: dep.appId, meta: { deployment: dep.number } });
    } catch (e) {
      const msg = (e as Error).message || 'Deployment failed';
      await out(`ERROR: ${msg}`);
      if (startedName) await this.agent.removeContainer(startedName).catch(() => {});
      if (prevStopped && prevLive?.containerName) {
        await this.agent.containerAction(prevLive.containerName, 'start').then(() => out('Restored the previous version'), (er) => out(`Could not restore previous version: ${(er as Error).message}`));
      }
      await this.repo.updateDeployment(depId, { status: 'failed', error: msg, finishedAt: new Date() });
      // a failed deploy never replaces a working version
      await this.repo.updateApp(dep.appId, { status: prevLive ? (app0.status === 'stopped' ? 'stopped' : 'running') : 'failed' });
      await this.audit.record({ actorId: dep.actorId, action: 'app.deploy.failed', target: dep.appId, meta: { deployment: dep.number, error: msg } });
    }
  }

  private launchStack(depId: string, pull: boolean) {
    const p = this.gate.run(() => this.executeCompose(depId, pull)).catch((e) => this.log.error(`deployment ${depId}: ${(e as Error).message}`)).finally(() => this.inflight.delete(p));
    this.inflight.add(p);
  }

  private async stackInputs(snap: Snapshot) {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(snap.env)) env[k] = this.secrets.decrypt(v.valueEnc);
    if (!snap.composeEnc) throw new Error('This deployment has no compose file');
    return { compose: this.secrets.decrypt(snap.composeEnc), env };
  }

  /** Compose stacks update in place (no second copy runs side by side), so a failed update is repaired by redeploying the previous version. */
  private async executeCompose(depId: string, pull: boolean) {
    const dep = (await this.repo.getDeployment(depId))!;
    const app = (await this.repo.getApp(dep.appId))!;
    const out = (s: string) => this.repo.appendLog(depId, s.endsWith('\n') ? s : s + '\n').catch(() => {});
    const prev = app.currentDeploymentId ? await this.repo.getDeployment(app.currentDeploymentId) : null;
    const prevLive = prev && prev.status === 'live' && prev.id !== depId ? prev : null;
    const project = stackName(app.slug);
    try {
      await this.repo.updateDeployment(depId, { status: 'building' });
      await out(`Deployment #${dep.number} started (stack ${project})`);
      const { compose, env } = await this.stackInputs(dep.snapshot);
      const registries = await this.registries.auths();
      await out('Checking the compose file');
      const v = await this.agent.validateStack(project, { compose, env });
      if (!v.ok) throw new Error(`Compose file rejected: ${v.errors.slice(0, 8).join('; ')}`);
      await out(`Services: ${v.services.map((s) => `${s.name} (${s.image})`).join(', ')}`);
      await this.repo.updateDeployment(depId, { status: 'starting', imageRef: `compose:${project}`, containerName: project });
      const r = await this.agent.deployStack(project, { compose, env, appId: app.id, pull, registries, ...(app.routeService ? { route: { service: app.routeService, alias: appAlias(app.slug) } } : {}) }, out);
      if (!r.ok) throw new Error(r.error ?? 'docker compose failed');
      await out('Waiting for all services to become healthy');
      const health = await this.waitStackHealthy(project);
      if (!health.ok) throw new Error(health.reason);
      const hostPort = (await this.agent.stackStatus(project)).flatMap((s) => s.ports)[0]?.public ?? null;
      await this.repo.updateDeployment(depId, { status: 'live', hostPort, finishedAt: new Date() });
      await this.repo.updateApp(dep.appId, { status: 'running', currentDeploymentId: depId });
      if (prevLive) await this.repo.updateDeployment(prevLive.id, { status: 'superseded' });
      await out(`Deployment #${dep.number} is live${hostPort ? ` on port ${hostPort}` : ''}`);
      await this.audit.record({ actorId: dep.actorId, action: 'app.deploy.succeeded', target: dep.appId, meta: { deployment: dep.number } });
    } catch (e) {
      const msg = (e as Error).message || 'Deployment failed';
      await out(`ERROR: ${msg}`);
      const logs = await this.agent.stackLogs(project, undefined, 40).catch(() => '');
      if (logs) await out(`--- last service output ---\n${logs}`);
      if (prevLive) {
        await out('Restoring the previous version');
        try {
          const old = await this.stackInputs(prevLive.snapshot);
          const rr = await this.agent.deployStack(project, { ...old, appId: app.id, pull: false, registries: await this.registries.auths(), ...(app.routeService ? { route: { service: app.routeService, alias: appAlias(app.slug) } } : {}) }, out);
          await out(rr.ok ? 'Previous version restored' : `Could not restore the previous version: ${rr.error ?? 'unknown error'}`);
        } catch (er) { await out(`Could not restore the previous version: ${(er as Error).message}`); }
      } else {
        await this.agent.removeStack(project, true).catch(() => {}); // first deployment: nothing worth keeping
      }
      await this.repo.updateDeployment(depId, { status: 'failed', error: msg, finishedAt: new Date() });
      await this.repo.updateApp(dep.appId, { status: prevLive ? 'running' : 'failed' });
      await this.audit.record({ actorId: dep.actorId, action: 'app.deploy.failed', target: dep.appId, meta: { deployment: dep.number, error: msg } });
    }
  }

  private async waitStackHealthy(project: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    const { attempts, intervalMs, stableMs } = this.opts;
    let since: number | null = null;
    for (let i = 0; i < attempts; i++) {
      const svcs = await this.agent.stackStatus(project);
      if (!svcs.length) return { ok: false, reason: 'No services are running' };
      const bad = svcs.find((s) => (s.state === 'exited' && s.exitCode !== 0) || s.state === 'dead' || s.state === 'restarting' || s.health === 'unhealthy');
      if (bad) return { ok: false, reason: `Service "${bad.service}" ${bad.health === 'unhealthy' ? 'is failing its health check' : bad.state === 'restarting' ? 'keeps crashing and restarting' : `exited with code ${bad.exitCode}`}` };
      // one-shot services (migrations, init jobs) may finish with exit code 0
      const ready = svcs.every((s) => (s.state === 'running' && (!s.health || s.health === 'healthy')) || (s.state === 'exited' && s.exitCode === 0));
      if (ready) { since ??= Date.now(); if (Date.now() - since >= stableMs) return { ok: true }; } else since = null;
      await sleep(intervalMs);
    }
    return { ok: false, reason: 'The services did not become healthy in time' };
  }

  private async waitHealthy(name: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    const { attempts, intervalMs, stableMs } = this.opts;
    let since: number | null = null;
    for (let i = 0; i < attempts; i++) {
      const d = await this.agent.container(name);
      if (d.state === 'exited' || d.state === 'dead') return { ok: false, reason: 'The container exited right after starting' };
      if (d.restartCount > 0 || d.state === 'restarting') return { ok: false, reason: 'The container keeps crashing and restarting' };
      if (d.health === 'unhealthy') return { ok: false, reason: 'The container health check is failing' };
      if (d.state === 'running' && (!d.health || d.health === 'healthy')) { since ??= Date.now(); if (Date.now() - since >= stableMs) return { ok: true }; } else since = null;
      await sleep(intervalMs);
    }
    return { ok: false, reason: 'The container did not become healthy in time' };
  }
}
