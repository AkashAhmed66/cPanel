import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { USER_REPO, SECRETS, URL_GUARD, WEBHOOK_POST, WEBHOOK_REPO } from '../infra/tokens';
import type { SecretService } from '../secrets/secret.service';
import type { UserRepo } from '../users/types';
import { TEST_EVENT, WEBHOOK_EVENTS, eventForAudit, isWebhookEvent } from './events';
import { generateSecret, signedHeaders } from './signature';
import type { DeliveryRecord, WebhookRecord, WebhookRepo } from './types';

type Guard = (url: string) => Promise<void>;
type Post = (url: string, raw: string, headers: Record<string, string>, timeoutMs?: number) => Promise<{ status: number; ms: number }>;

export const MAX_WEBHOOKS = 20;
const MAX_PAYLOAD_BYTES = 16 * 1024;

const events = z.array(z.string().refine(isWebhookEvent, 'Unknown event')).min(1, 'Choose at least one event').max(WEBHOOK_EVENTS.length);
const url = z.string().trim().min(8).max(500);
export const createSchema = z.object({ name: z.string().trim().min(1).max(60), url, events }).strict();
export const updateSchema = z.object({ name: z.string().trim().min(1).max(60).optional(), url: url.optional(), events: events.optional(), enabled: z.boolean().optional() }).strict();

export interface WebhookOptions {
  tickMs: number; /** seconds to wait before attempt 2, 3, ... (so the number of attempts is this length + 1) */ retryDelaysSec: number[];
  maxConsecutiveFailures: number; timeoutMs: number; retentionDays: number; keepPerEndpoint: number; claimSec: number;
}
export const DEFAULT_OPTIONS: WebhookOptions = { tickMs: 5000, retryDelaysSec: [60, 300, 1800, 7200, 21600], maxConsecutiveFailures: 10, timeoutMs: 10_000, retentionDays: 14, keepPerEndpoint: 200, claimSec: 120 };

/** Addresses of webhooks often carry a secret in the path or query (chat tools do), so the audit log only ever gets the host. */
const hostOf = (u: string) => { try { return new URL(u).host; } catch { return ''; } };
const view = (w: WebhookRecord, pending = 0) => ({ id: w.id, name: w.name, url: w.url, events: w.events, enabled: w.enabled, disabledReason: w.disabledReason, consecutiveFails: w.consecutiveFails, lastDeliveryAt: w.lastDeliveryAt, lastStatus: w.lastStatus, createdAt: w.createdAt, pending });
const deliveryView = (d: DeliveryRecord) => ({ id: d.id, event: d.event, status: d.status, attempts: d.attempts, nextAttemptAt: d.nextAttemptAt, lastStatusCode: d.lastStatusCode, lastError: d.lastError, durationMs: d.durationMs, createdAt: d.createdAt, finishedAt: d.finishedAt, payload: d.payload });

@Injectable()
export class WebhooksService implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('Webhooks');
  opts: WebhookOptions = { ...DEFAULT_OPTIONS };
  private timer: NodeJS.Timeout | null = null; private inflight = new Set<Promise<void>>(); private claimed = new Set<string>(); private lastPrune = 0;

  constructor(
    @Inject(WEBHOOK_REPO) private repo: WebhookRepo, @Inject(SECRETS) private secrets: SecretService, @Inject(USER_REPO) private users: UserRepo,
    @Inject(URL_GUARD) private guard: Guard, @Inject(WEBHOOK_POST) private post: Post, private audit: AuditService,
  ) {}

  onModuleInit() {
    this.audit.onRecord((row) => this.track(this.onAudit(row)));
    if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) this.timer = setInterval(() => void this.tick().catch((e) => this.log.warn((e as Error).message)), this.opts.tickMs).unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  /** Resolves when nothing is being delivered (tests, shutdown). */
  async whenIdle() { while (this.inflight.size) await Promise.allSettled([...this.inflight]); }
  private track(p: Promise<void>) { this.inflight.add(p); void p.finally(() => this.inflight.delete(p)); return p; }

  // ---- endpoints ----
  catalog() { return WEBHOOK_EVENTS; }
  async list() { const all = await this.repo.list(); return Promise.all(all.map(async (w) => view(w, await this.repo.countDeliveries(w.id, 'pending')))); }
  private async get(id: string) { const w = await this.repo.get(id); if (!w) throw new NotFoundException('Webhook not found'); return w; }
  async detail(id: string) { const w = await this.get(id); return view(w, await this.repo.countDeliveries(id, 'pending')); }

  private async checkUrl(u: string) {
    try { await this.guard(u); } catch (e) { throw new BadRequestException(`That address cannot be used: ${(e as Error).message}`); }
  }

  async create(actor: string, b: z.infer<typeof createSchema>) {
    if ((await this.repo.list()).length >= MAX_WEBHOOKS) throw new BadRequestException(`At most ${MAX_WEBHOOKS} webhooks`);
    await this.checkUrl(b.url);
    const secret = generateSecret();
    const w = await this.repo.create({ name: b.name, url: b.url, secretEnc: this.secrets.encrypt(secret), events: [...new Set(b.events)], createdBy: actor });
    await this.audit.record({ actorId: actor, action: 'webhook.created', target: w.id, meta: { name: w.name, host: hostOf(w.url), events: w.events } });
    return { ...view(w), secret }; // the only time the secret is shown
  }

  async update(actor: string, id: string, b: z.infer<typeof updateSchema>) {
    const w = await this.get(id);
    if (b.url && b.url !== w.url) await this.checkUrl(b.url);
    const patch: Partial<WebhookRecord> = { ...(b.name ? { name: b.name } : {}), ...(b.url ? { url: b.url } : {}), ...(b.events ? { events: [...new Set(b.events)] } : {}) };
    if (b.enabled !== undefined) Object.assign(patch, b.enabled ? { enabled: true, disabledReason: null, consecutiveFails: 0 } : { enabled: false, disabledReason: 'Turned off by an administrator' });
    const u = await this.repo.update(id, patch);
    await this.audit.record({ actorId: actor, action: 'webhook.updated', target: id, meta: { name: b.name, host: b.url ? hostOf(b.url) : undefined, events: b.events, enabled: b.enabled } });
    return view(u, await this.repo.countDeliveries(id, 'pending'));
  }

  async rotateSecret(actor: string, id: string) {
    await this.get(id);
    const secret = generateSecret(); await this.repo.update(id, { secretEnc: this.secrets.encrypt(secret) });
    await this.audit.record({ actorId: actor, action: 'webhook.secret.rotated', target: id });
    return { secret };
  }

  async remove(actor: string, id: string) {
    const w = await this.get(id); await this.repo.delete(id);
    await this.audit.record({ actorId: actor, action: 'webhook.deleted', target: id, meta: { name: w.name, host: hostOf(w.url) } });
  }

  async deliveries(id: string, limit: number) { await this.get(id); return (await this.repo.listDeliveries(id, Math.min(100, Math.max(1, limit)))).map(deliveryView); }

  // ---- events in ----
  private async onAudit(row: { actorId: string | null; action: string; target: string | null; meta: Record<string, unknown> }) {
    const event = eventForAudit(row.action); if (!event) return;
    const hooks = await this.repo.subscribed(event); if (!hooks.length) return;
    const actor = row.actorId ? await this.users.findById(row.actorId) : null;
    let data: unknown = row.meta;
    if (Buffer.byteLength(JSON.stringify(data ?? {})) > MAX_PAYLOAD_BYTES) data = { truncated: true };
    const payload = { id: `evt_${randomUUID()}`, type: event, createdAt: new Date().toISOString(), actor: actor ? { id: actor.id, email: actor.email } : null, target: row.target, data };
    for (const h of hooks) await this.repo.addDelivery({ webhookId: h.id, event, payload, status: 'pending', nextAttemptAt: new Date() });
    this.kick();
  }

  // ---- deliveries out ----
  private kick() { void this.track(this.tick().catch((e) => this.log.warn((e as Error).message))); }

  /** Delivers what is due, and now and then clears old records. */
  async tick() {
    const now = new Date();
    const due = (await this.repo.due(now, 20)).filter((d) => !this.claimed.has(d.id));
    await Promise.all(due.map((d) => this.attempt(d.id)));
    if (Date.now() - this.lastPrune > 3600_000) { this.lastPrune = Date.now(); await this.repo.prune(new Date(Date.now() - this.opts.retentionDays * 86400_000), this.opts.keepPerEndpoint); }
  }

  /** One attempt. `retry` false (a test ping) records the outcome and never schedules another. */
  private async attempt(id: string, retry = true): Promise<DeliveryRecord> {
    if (this.claimed.has(id)) return (await this.repo.getDelivery(id))!;
    this.claimed.add(id);
    try {
      const d = (await this.repo.getDelivery(id))!; const w = await this.repo.get(d.webhookId);
      if (!w) return d;
      if (!w.enabled && d.event !== TEST_EVENT) return this.repo.updateDelivery(id, { status: 'dead', nextAttemptAt: null, lastError: 'The endpoint is turned off', finishedAt: new Date() });
      await this.repo.updateDelivery(id, { nextAttemptAt: new Date(Date.now() + this.opts.claimSec * 1000) }); // if this process dies mid-attempt, it is retried after the claim runs out
      const body = JSON.stringify(d.payload);
      let code: number | null = null, error: string | null = null, ms = 0;
      try {
        await this.guard(w.url); // the name is checked again every time: it may resolve somewhere else than when it was saved
        const r = await this.post(w.url, body, signedHeaders(this.secrets.decrypt(w.secretEnc), d.id, d.event, body), this.opts.timeoutMs);
        code = r.status; ms = r.ms; if (code < 200 || code >= 300) error = `The endpoint answered ${code}`;
      } catch (e) { error = (e as Error).message.slice(0, 300); }
      const attempts = d.attempts + 1; const ok = error === null;
      if (ok) {
        const u = await this.repo.updateDelivery(id, { status: 'succeeded', attempts, nextAttemptAt: null, lastStatusCode: code, lastError: null, durationMs: ms, finishedAt: new Date() });
        if (d.event !== TEST_EVENT) await this.repo.update(w.id, { consecutiveFails: 0, lastDeliveryAt: new Date(), lastStatus: 'succeeded' });
        return u;
      }
      const gone = code === 410; const delay = this.opts.retryDelaysSec[attempts - 1];
      const final = !retry || gone || delay === undefined;
      const u = await this.repo.updateDelivery(id, { status: final ? (retry ? 'dead' : 'failed') : 'pending', attempts, nextAttemptAt: final ? null : new Date(Date.now() + delay * 1000), lastStatusCode: code, lastError: error, durationMs: ms || null, finishedAt: final ? new Date() : null });
      if (d.event !== TEST_EVENT) {
        const fails = final ? w.consecutiveFails + 1 : w.consecutiveFails;
        const patch: Partial<WebhookRecord> = { lastDeliveryAt: new Date(), lastStatus: 'failed', consecutiveFails: fails };
        if (gone) Object.assign(patch, { enabled: false, disabledReason: 'The endpoint answered 410 Gone' });
        else if (fails >= this.opts.maxConsecutiveFailures) Object.assign(patch, { enabled: false, disabledReason: `Turned off after ${fails} deliveries in a row failed` });
        await this.repo.update(w.id, patch);
        if (patch.enabled === false) await this.audit.record({ actorId: null, action: 'webhook.disabled', target: w.id, meta: { name: w.name, reason: patch.disabledReason } });
      }
      return u;
    } finally { this.claimed.delete(id); }
  }

  /** Sends a sample event now and says what happened. Not counted against the endpoint's failures. */
  async test(actor: string, id: string) {
    const w = await this.get(id);
    const payload = { id: `evt_${randomUUID()}`, type: TEST_EVENT, createdAt: new Date().toISOString(), actor: null, target: w.id, data: { message: 'This is a test event from the panel' } };
    const d = await this.repo.addDelivery({ webhookId: w.id, event: TEST_EVENT, payload, status: 'pending', nextAttemptAt: null });
    await this.audit.record({ actorId: actor, action: 'webhook.tested', target: id });
    const done = this.attempt(d.id, false); void this.track(done.then(() => undefined));
    return deliveryView(await done);
  }

  /** Sends the same event again as a new delivery. */
  async redeliver(actor: string, id: string, deliveryId: string) {
    const w = await this.get(id); const old = await this.repo.getDelivery(deliveryId);
    if (!old || old.webhookId !== id) throw new NotFoundException('Delivery not found');
    if (old.event === TEST_EVENT) throw new ConflictException('Test events are not re-sent: use Send test');
    if (!w.enabled) throw new ConflictException('Turn the webhook back on first');
    const d = await this.repo.addDelivery({ webhookId: id, event: old.event, payload: old.payload, status: 'pending', nextAttemptAt: new Date() });
    await this.audit.record({ actorId: actor, action: 'webhook.redelivered', target: id, meta: { delivery: deliveryId } });
    this.kick();
    return deliveryView(d);
  }
}
