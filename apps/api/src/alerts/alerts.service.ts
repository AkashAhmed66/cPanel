import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { ALERT_MAILER, ALERT_REPO, SECRETS, URL_GUARD, WEBHOOK_POST } from '../infra/tokens';
import type { SecretService } from '../secrets/secret.service';
import { CHANNEL_SCHEMAS, TEST_NOTIFICATION, describeChannel, renderNotification, type Notification } from './channels';
import { FactsCollector } from './facts';
import { RECOMMENDED, RULE_TYPE, RULE_TYPES } from './rules';
import type { SmtpConfig, MailMessage } from './smtp';
import type { AlertRecord, AlertRepo, ChannelKind, ChannelRecord, NotificationRecord, NotifyKind, RuleRecord } from './types';

type Guard = (url: string) => Promise<void>;
type Post = (url: string, raw: string, headers: Record<string, string>, timeoutMs?: number) => Promise<{ status: number; ms: number }>;
type Mailer = (cfg: SmtpConfig, m: MailMessage) => Promise<void>;

export const MAX_RULES = 100, MAX_CHANNELS = 20;
const severity = z.enum(['info', 'warning', 'critical']);
const base = { name: z.string().trim().min(1).max(80), severity, durationMin: z.number().int().min(0).max(1440), repeatMin: z.number().int().refine((n) => n === 0 || (n >= 5 && n <= 10080), 'Repeat every 5 minutes to 7 days, or 0 for never'), channelIds: z.array(z.string().uuid()).max(MAX_CHANNELS) };
export const ruleCreateSchema = z.object({ ...base, type: z.string().max(50), params: z.record(z.unknown()).default({}), enabled: z.boolean().default(true) }).partial({ severity: true, durationMin: true, repeatMin: true, channelIds: true }).strict();
export const ruleUpdateSchema = z.object({ ...base, params: z.record(z.unknown()), enabled: z.boolean() }).partial().strict();
export const channelCreateSchema = z.object({ name: z.string().trim().min(1).max(60), kind: z.enum(['telegram', 'discord', 'email']), config: z.record(z.unknown()) }).strict();
export const channelUpdateSchema = z.object({ name: z.string().trim().min(1).max(60).optional(), enabled: z.boolean().optional(), config: z.record(z.unknown()).optional() }).strict();
export const silenceSchema = z.object({ minutes: z.number().int().min(5).max(10080) }).strict();

export interface AlertOptions { tickMs: number; resolveAfterOk: number; notifyRetrySec: number[]; keepResolvedDays: number; timeoutMs: number }
export const DEFAULT_ALERT_OPTIONS: AlertOptions = { tickMs: 30_000, resolveAfterOk: 2, notifyRetrySec: [60, 300], keepResolvedDays: 30, timeoutMs: 10_000 };

const ruleView = (r: RuleRecord) => ({ id: r.id, name: r.name, type: r.type, params: r.params, severity: r.severity, durationMin: r.durationMin, repeatMin: r.repeatMin, channelIds: r.channelIds, enabled: r.enabled, createdAt: r.createdAt });

@Injectable()
export class AlertsService implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('Alerts');
  opts: AlertOptions = { ...DEFAULT_ALERT_OPTIONS };
  private timer: NodeJS.Timeout | null = null; private running: Promise<void> | null = null; private lastPrune = 0;

  constructor(
    @Inject(ALERT_REPO) private repo: AlertRepo, @Inject(SECRETS) private secrets: SecretService, private facts: FactsCollector, @Inject(URL_GUARD) private guard: Guard,
    @Inject(WEBHOOK_POST) private post: Post, @Inject(ALERT_MAILER) private mailer: Mailer, private audit: AuditService,
  ) {}

  onModuleInit() { if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) this.timer = setInterval(() => void this.tick().catch((e) => this.log.warn((e as Error).message)), this.opts.tickMs).unref(); }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  // ---- catalog ----
  types() { return RULE_TYPES.map((t) => ({ type: t.type, group: t.group, label: t.label, description: t.description, defaults: t.defaults })); }

  // ---- rules ----
  async listRules() { return (await this.repo.listRules()).map(ruleView); }
  private parseParams(type: string, params: Record<string, unknown>) {
    const t = RULE_TYPE.get(type); if (!t) throw new BadRequestException(`Unknown rule type ${type}`);
    const r = t.params.safeParse({ ...t.defaults.params, ...params });
    if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.') || 'params'}: ${i.message}`).join('; '));
    return r.data;
  }
  private async checkChannels(ids: string[]) { for (const id of ids) if (!(await this.repo.getChannel(id))) throw new BadRequestException('Unknown notification channel'); }

  async createRule(actor: string, b: z.infer<typeof ruleCreateSchema>) {
    if ((await this.repo.listRules()).length >= MAX_RULES) throw new BadRequestException(`At most ${MAX_RULES} rules`);
    const t = RULE_TYPE.get(b.type); if (!t) throw new BadRequestException(`Unknown rule type ${b.type}`);
    const params = this.parseParams(b.type, b.params); const channelIds = [...new Set(b.channelIds ?? [])]; await this.checkChannels(channelIds);
    const r = await this.repo.createRule({ name: b.name, type: b.type, params, severity: b.severity ?? t.defaults.severity, durationMin: b.durationMin ?? t.defaults.durationMin, repeatMin: b.repeatMin ?? 360, channelIds, createdBy: actor, enabled: b.enabled });
    await this.audit.record({ actorId: actor, action: 'alert.rule.created', target: r.id, meta: { name: r.name, type: r.type } });
    return ruleView(r);
  }
  async updateRule(actor: string, id: string, b: z.infer<typeof ruleUpdateSchema>) {
    const r = await this.repo.getRule(id); if (!r) throw new NotFoundException('Rule not found');
    const patch: Partial<RuleRecord> = { ...(b.name ? { name: b.name } : {}), ...(b.severity ? { severity: b.severity } : {}), ...(b.durationMin !== undefined ? { durationMin: b.durationMin } : {}), ...(b.repeatMin !== undefined ? { repeatMin: b.repeatMin } : {}) };
    if (b.params) patch.params = this.parseParams(r.type, b.params);
    if (b.channelIds) { patch.channelIds = [...new Set(b.channelIds)]; await this.checkChannels(patch.channelIds); }
    if (b.enabled !== undefined) patch.enabled = b.enabled;
    const u = await this.repo.updateRule(id, patch);
    if (b.enabled === false || b.params) await this.closeOpen(id, 'The rule was changed or turned off');
    await this.audit.record({ actorId: actor, action: 'alert.rule.updated', target: id, meta: { name: u.name, enabled: u.enabled } });
    return ruleView(u);
  }
  async deleteRule(actor: string, id: string) {
    const r = await this.repo.getRule(id); if (!r) throw new NotFoundException('Rule not found');
    await this.repo.deleteRule(id); await this.audit.record({ actorId: actor, action: 'alert.rule.deleted', target: id, meta: { name: r.name } });
  }
  /** Adds the recommended rules that are not there yet (matched by name). */
  async addRecommended(actor: string) {
    const have = new Set((await this.repo.listRules()).map((r) => r.name)); let created = 0;
    for (const x of RECOMMENDED) { if (have.has(x.name)) continue; await this.createRule(actor, { name: x.name, type: x.type, params: x.params ?? {}, severity: x.severity, durationMin: x.durationMin, enabled: true }); created++; }
    return { created };
  }
  /** Alerts of a rule that was switched off or changed end quietly: nobody is told "resolved" about a rule they turned off. */
  private async closeOpen(ruleId: string, why: string) {
    for (const a of (await this.repo.openAlerts()).filter((x) => x.ruleId === ruleId)) {
      if (a.state === 'pending') await this.repo.deleteAlert(a.id); else await this.repo.updateAlert(a.id, { state: 'resolved', resolvedAt: new Date(), summary: `${a.summary} (${why})` });
    }
  }

  // ---- channels ----
  private cfg(c: ChannelRecord): any { return JSON.parse(this.secrets.decrypt(c.configEnc)); }
  private channelView(c: ChannelRecord) { let description = ''; try { description = describeChannel(c.kind, this.cfg(c)); } catch { description = c.kind; } return { id: c.id, name: c.name, kind: c.kind, enabled: c.enabled, description, createdAt: c.createdAt }; }
  async listChannels() { return (await this.repo.listChannels()).map((c) => this.channelView(c)); }

  private async parseConfig(kind: ChannelKind, config: Record<string, unknown>) {
    const r = (CHANNEL_SCHEMAS[kind] as z.ZodType<any>).safeParse(config);
    if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`).join('; '));
    try { if (kind === 'discord') await this.guard(r.data.url); else if (kind === 'email') await this.guard(`https://${r.data.host}`); }
    catch (e) { throw new BadRequestException(`That address cannot be used: ${(e as Error).message}`); }
    return r.data;
  }
  async createChannel(actor: string, b: z.infer<typeof channelCreateSchema>) {
    if ((await this.repo.listChannels()).length >= MAX_CHANNELS) throw new BadRequestException(`At most ${MAX_CHANNELS} channels`);
    const config = await this.parseConfig(b.kind, b.config);
    const c = await this.repo.createChannel({ name: b.name, kind: b.kind, configEnc: this.secrets.encrypt(JSON.stringify(config)), createdBy: actor });
    await this.audit.record({ actorId: actor, action: 'alert.channel.created', target: c.id, meta: { name: c.name, kind: c.kind } });
    return this.channelView(c);
  }
  async updateChannel(actor: string, id: string, b: z.infer<typeof channelUpdateSchema>) {
    const c = await this.repo.getChannel(id); if (!c) throw new NotFoundException('Channel not found');
    const patch: Partial<ChannelRecord> = { ...(b.name ? { name: b.name } : {}), ...(b.enabled !== undefined ? { enabled: b.enabled } : {}) };
    if (b.config) patch.configEnc = this.secrets.encrypt(JSON.stringify(await this.parseConfig(c.kind, b.config)));
    const u = await this.repo.updateChannel(id, patch);
    await this.audit.record({ actorId: actor, action: 'alert.channel.updated', target: id, meta: { name: u.name, enabled: u.enabled, configChanged: !!b.config } });
    return this.channelView(u);
  }
  async deleteChannel(actor: string, id: string) {
    const c = await this.repo.getChannel(id); if (!c) throw new NotFoundException('Channel not found');
    await this.repo.deleteChannel(id);
    for (const r of await this.repo.listRules()) if (r.channelIds.includes(id)) await this.repo.updateRule(r.id, { channelIds: r.channelIds.filter((x) => x !== id) });
    await this.audit.record({ actorId: actor, action: 'alert.channel.deleted', target: id, meta: { name: c.name } });
  }
  async testChannel(actor: string, id: string) {
    const c = await this.repo.getChannel(id); if (!c) throw new NotFoundException('Channel not found');
    await this.audit.record({ actorId: actor, action: 'alert.channel.tested', target: id });
    try { await this.send(c, TEST_NOTIFICATION); return { ok: true as const }; } catch (e) { return { ok: false as const, error: (e as Error).message.slice(0, 300) }; }
  }

  /** One message to one channel; throws with a readable reason. The address is checked again each time (a name can start to resolve somewhere else). */
  private async send(c: ChannelRecord, n: Notification) {
    const cfg = this.cfg(c);
    if (c.kind === 'email') { await this.guard(`https://${cfg.host}`); return this.mailer(cfg, { subject: n.title, text: n.text }); }
    let url: string, body: unknown;
    if (c.kind === 'telegram') { url = `https://api.telegram.org/bot${cfg.botToken}/sendMessage`; body = { chat_id: cfg.chatId, text: n.text, disable_web_page_preview: true }; }
    else { await this.guard(cfg.url); url = cfg.url; body = { username: 'Panel', content: n.text.slice(0, 1900) }; }
    const r = await this.post(url, JSON.stringify(body), { 'content-type': 'application/json', 'user-agent': 'panel-alerts' }, this.opts.timeoutMs);
    if (r.status < 200 || r.status >= 300) throw new Error(`${c.kind === 'telegram' ? 'Telegram' : 'Discord'} answered ${r.status}`);
  }

  // ---- alerts ----
  private async alertView(a: AlertRecord, rules: Map<string, RuleRecord>) {
    const rule = rules.get(a.ruleId); const notes = await this.repo.notificationsFor(a.id);
    return { id: a.id, ruleId: a.ruleId, rule: rule?.name ?? 'Deleted rule', type: rule?.type ?? null, subject: a.subject, state: a.state, severity: a.severity, summary: a.summary, startedAt: a.startedAt, firedAt: a.firedAt, resolvedAt: a.resolvedAt, lastSeenAt: a.lastSeenAt, silencedUntil: a.silencedUntil, notifyCount: a.notifyCount,
      notifications: notes.slice(0, 5).map((n) => ({ channelId: n.channelId, kind: n.kind, status: n.status, attempts: n.attempts, lastError: n.lastError })) };
  }
  async list() {
    const rules = new Map((await this.repo.listRules()).map((r) => [r.id, r]));
    const open = await Promise.all((await this.repo.openAlerts()).map((a) => this.alertView(a, rules))); const recent = await Promise.all((await this.repo.recentResolved(50)).map((a) => this.alertView(a, rules)));
    const rank = { critical: 0, warning: 1, info: 2 } as const;
    return { firing: open.filter((a) => a.state === 'firing').sort((a, b) => rank[a.severity] - rank[b.severity]), pending: open.filter((a) => a.state === 'pending'), resolved: recent };
  }
  async summary() {
    const open = await this.repo.openAlerts(); const firing = open.filter((a) => a.state === 'firing' && !(a.silencedUntil && a.silencedUntil > new Date()));
    return { firing: firing.length, critical: firing.filter((a) => a.severity === 'critical').length, pending: open.filter((a) => a.state === 'pending').length };
  }
  async silence(actor: string, id: string, minutes: number) {
    const a = await this.repo.getAlert(id); if (!a) throw new NotFoundException('Alert not found'); if (a.state === 'resolved') throw new ConflictException('That alert has already resolved');
    const until = new Date(Date.now() + minutes * 60_000); await this.repo.updateAlert(id, { silencedUntil: until });
    await this.audit.record({ actorId: actor, action: 'alert.silenced', target: id, meta: { minutes, subject: a.subject } }); return { silencedUntil: until };
  }
  async unsilence(actor: string, id: string) {
    if (!(await this.repo.getAlert(id))) throw new NotFoundException('Alert not found'); await this.repo.updateAlert(id, { silencedUntil: null });
    await this.audit.record({ actorId: actor, action: 'alert.unsilenced', target: id }); return { ok: true };
  }

  // ---- evaluation ----
  /** Evaluates every rule against fresh facts, then sends what is due. Overlapping calls share one run. */
  tick(): Promise<void> {
    if (this.running) return this.running;
    this.running = (async () => {
      await this.evaluate(); await this.deliverDue();
      if (Date.now() - this.lastPrune > 3600_000) { this.lastPrune = Date.now(); await this.repo.pruneResolved(new Date(Date.now() - this.opts.keepResolvedDays * 86400_000)); }
    })().finally(() => { this.running = null; });
    return this.running;
  }

  async evaluate(now = new Date()) {
    const facts = await this.facts.collect(now); const rules = (await this.repo.listRules()).filter((r) => r.enabled);
    const open = await this.repo.openAlerts();
    for (const rule of rules) {
      const t = RULE_TYPE.get(rule.type); if (!t) continue;
      const ev = t.evaluate(rule.params, facts); if (!ev.known) continue; // what cannot be seen neither fires nor clears
      const mine = new Map(open.filter((a) => a.ruleId === rule.id).map((a) => [a.subject, a])); const seen = new Set<string>();
      for (const v of ev.violations) {
        seen.add(v.subject); let a = mine.get(v.subject);
        if (!a) a = await this.repo.createAlert({ ruleId: rule.id, subject: v.subject, state: 'pending', severity: rule.severity, summary: v.summary, value: v.value, startedAt: now });
        else a = await this.repo.updateAlert(a.id, { summary: v.summary, value: v.value, lastSeenAt: now, okStreak: 0, severity: rule.severity });
        if (a.state === 'pending' && now.getTime() - a.startedAt.getTime() >= rule.durationMin * 60_000) { a = await this.repo.updateAlert(a.id, { state: 'firing', firedAt: now }); await this.announce(a, rule, 'firing', now); }
        else if (a.state === 'firing' && rule.repeatMin > 0 && a.lastNotifiedAt && now.getTime() - a.lastNotifiedAt.getTime() >= rule.repeatMin * 60_000) await this.announce(a, rule, 'repeat', now);
      }
      for (const [subject, a] of mine) {
        if (seen.has(subject)) continue;
        if (a.state === 'pending') { await this.repo.deleteAlert(a.id); continue; } // never fired: forget it
        const ok = a.okStreak + 1;
        if (ok < this.opts.resolveAfterOk) { await this.repo.updateAlert(a.id, { okStreak: ok }); continue; }
        const r = await this.repo.updateAlert(a.id, { state: 'resolved', resolvedAt: now, okStreak: ok });
        await this.announce(r, rule, 'resolved', now);
      }
    }
  }

  /** Queues the message for each of the rule's channels (unless silenced) and tells webhooks. */
  private async announce(a: AlertRecord, rule: RuleRecord, kind: NotifyKind, now: Date) {
    const silenced = !!a.silencedUntil && a.silencedUntil > now;
    await this.repo.updateAlert(a.id, { lastNotifiedAt: now, notifyCount: a.notifyCount + 1 });
    if (silenced) return;
    for (const id of rule.channelIds) { const c = await this.repo.getChannel(id); if (c?.enabled) await this.repo.addNotification({ alertId: a.id, channelId: id, kind, nextAttemptAt: now }); }
    if (kind !== 'repeat') await this.audit.record({ actorId: null, action: kind === 'firing' ? 'alert.firing' : 'alert.resolved', target: a.id, meta: { rule: rule.name, type: rule.type, severity: a.severity, subject: a.subject, summary: a.summary } });
  }

  async deliverDue(now = new Date()) {
    for (const n of await this.repo.dueNotifications(now, 20)) await this.deliver(n);
  }
  private async deliver(n: NotificationRecord) {
    const c = await this.repo.getChannel(n.channelId); const a = await this.repo.getAlert(n.alertId); const rule = a ? await this.repo.getRule(a.ruleId) : null;
    if (!c || !c.enabled || !a || !rule) { await this.repo.updateNotification(n.id, { status: 'dead', nextAttemptAt: null, lastError: !c ? 'The channel was deleted' : !c.enabled ? 'The channel is turned off' : 'The alert was deleted' }); return; }
    const attempts = n.attempts + 1;
    try { await this.send(c, renderNotification(a, rule, n.kind)); await this.repo.updateNotification(n.id, { status: 'sent', attempts, nextAttemptAt: null, lastError: null, sentAt: new Date() }); }
    catch (e) {
      const delay = this.opts.notifyRetrySec[attempts - 1]; const msg = (e as Error).message.slice(0, 300);
      await this.repo.updateNotification(n.id, delay === undefined ? { status: 'dead', attempts, nextAttemptAt: null, lastError: msg } : { attempts, nextAttemptAt: new Date(Date.now() + delay * 1000), lastError: msg });
    }
  }
}
