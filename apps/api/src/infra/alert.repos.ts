import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { AlertRecord, AlertRepo, ChannelRecord, NotificationRecord, RuleRecord } from '../alerts/types';

export class PrismaAlertRepo implements AlertRepo {
  constructor(private db: PrismaClient) {}
  async listRules() { return (await this.db.alertRule.findMany({ orderBy: { createdAt: 'asc' } })) as unknown as RuleRecord[]; }
  async getRule(id: string) { return (await this.db.alertRule.findUnique({ where: { id } })) as unknown as RuleRecord | null; }
  async createRule(r: any) { return (await this.db.alertRule.create({ data: r })) as unknown as RuleRecord; }
  async updateRule(id: string, patch: any) { return (await this.db.alertRule.update({ where: { id }, data: patch })) as unknown as RuleRecord; }
  async deleteRule(id: string) { await this.db.alertRule.delete({ where: { id } }); }
  async openAlerts() { return (await this.db.alert.findMany({ where: { state: { not: 'resolved' } }, orderBy: { startedAt: 'asc' } })) as unknown as AlertRecord[]; }
  async recentResolved(limit: number) { return (await this.db.alert.findMany({ where: { state: 'resolved' }, orderBy: { resolvedAt: 'desc' }, take: limit })) as unknown as AlertRecord[]; }
  async getAlert(id: string) { return (await this.db.alert.findUnique({ where: { id } })) as unknown as AlertRecord | null; }
  async createAlert(a: any) { return (await this.db.alert.create({ data: a })) as unknown as AlertRecord; }
  async updateAlert(id: string, patch: any) { return (await this.db.alert.update({ where: { id }, data: patch })) as unknown as AlertRecord; }
  async deleteAlert(id: string) { await this.db.alert.delete({ where: { id } }); }
  async pruneResolved(before: Date) { return (await this.db.alert.deleteMany({ where: { state: 'resolved', resolvedAt: { lt: before } } })).count; }
  async listChannels() { return (await this.db.alertChannel.findMany({ orderBy: { createdAt: 'asc' } })) as unknown as ChannelRecord[]; }
  async getChannel(id: string) { return (await this.db.alertChannel.findUnique({ where: { id } })) as unknown as ChannelRecord | null; }
  async createChannel(c: any) { return (await this.db.alertChannel.create({ data: c })) as unknown as ChannelRecord; }
  async updateChannel(id: string, patch: any) { return (await this.db.alertChannel.update({ where: { id }, data: patch })) as unknown as ChannelRecord; }
  async deleteChannel(id: string) { await this.db.alertChannel.delete({ where: { id } }); }
  async addNotification(n: any) { return (await this.db.alertNotification.create({ data: { ...n, status: 'pending' } })) as unknown as NotificationRecord; }
  async updateNotification(id: string, patch: any) { return (await this.db.alertNotification.update({ where: { id }, data: patch })) as unknown as NotificationRecord; }
  async dueNotifications(now: Date, limit: number) { return (await this.db.alertNotification.findMany({ where: { status: 'pending', nextAttemptAt: { lte: now } }, orderBy: { nextAttemptAt: 'asc' }, take: limit })) as unknown as NotificationRecord[]; }
  async notificationsFor(alertId: string) { return (await this.db.alertNotification.findMany({ where: { alertId }, orderBy: { createdAt: 'desc' }, take: 50 })) as unknown as NotificationRecord[]; }
}

export class MemoryAlertRepo implements AlertRepo {
  rules = new Map<string, RuleRecord>(); alerts = new Map<string, AlertRecord>(); channels = new Map<string, ChannelRecord>(); notes = new Map<string, NotificationRecord>();
  async listRules() { return [...this.rules.values()].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()); }
  async getRule(id: string) { return this.rules.get(id) ?? null; }
  async createRule(r: any) { const x: RuleRecord = { id: randomUUID(), enabled: true, createdAt: new Date(), ...r }; this.rules.set(x.id, x); return x; }
  async updateRule(id: string, patch: any) { const x = { ...this.rules.get(id)!, ...patch }; this.rules.set(id, x); return x; }
  async deleteRule(id: string) { this.rules.delete(id); for (const a of [...this.alerts.values()]) if (a.ruleId === id) { this.alerts.delete(a.id); for (const n of [...this.notes.values()]) if (n.alertId === a.id) this.notes.delete(n.id); } }
  async openAlerts() { return [...this.alerts.values()].filter((a) => a.state !== 'resolved').sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime()); }
  async recentResolved(limit: number) { return [...this.alerts.values()].filter((a) => a.state === 'resolved').sort((a, b) => b.resolvedAt!.getTime() - a.resolvedAt!.getTime()).slice(0, limit); }
  async getAlert(id: string) { return this.alerts.get(id) ?? null; }
  async createAlert(a: any) { const x: AlertRecord = { firedAt: null, resolvedAt: null, lastNotifiedAt: null, notifyCount: 0, okStreak: 0, silencedUntil: null, startedAt: new Date(), lastSeenAt: new Date(), ...a, id: randomUUID() }; this.alerts.set(x.id, x); return x; }
  async updateAlert(id: string, patch: any) { const x = { ...this.alerts.get(id)!, ...patch }; this.alerts.set(id, x); return x; }
  async deleteAlert(id: string) { this.alerts.delete(id); for (const n of [...this.notes.values()]) if (n.alertId === id) this.notes.delete(n.id); }
  async pruneResolved(before: Date) { let n = 0; for (const a of [...this.alerts.values()]) if (a.state === 'resolved' && a.resolvedAt! < before) { await this.deleteAlert(a.id); n++; } return n; }
  async listChannels() { return [...this.channels.values()].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()); }
  async getChannel(id: string) { return this.channels.get(id) ?? null; }
  async createChannel(c: any) { const x: ChannelRecord = { id: randomUUID(), enabled: true, createdAt: new Date(), ...c }; this.channels.set(x.id, x); return x; }
  async updateChannel(id: string, patch: any) { const x = { ...this.channels.get(id)!, ...patch }; this.channels.set(id, x); return x; }
  async deleteChannel(id: string) { this.channels.delete(id); }
  async addNotification(n: any) { const x: NotificationRecord = { id: randomUUID(), status: 'pending', attempts: 0, lastError: null, createdAt: new Date(), sentAt: null, ...n }; this.notes.set(x.id, x); return x; }
  async updateNotification(id: string, patch: any) { const x = { ...this.notes.get(id)!, ...patch }; this.notes.set(id, x); return x; }
  async dueNotifications(now: Date, limit: number) { return [...this.notes.values()].filter((n) => n.status === 'pending' && n.nextAttemptAt && n.nextAttemptAt <= now).sort((a, b) => a.nextAttemptAt!.getTime() - b.nextAttemptAt!.getTime()).slice(0, limit); }
  async notificationsFor(alertId: string) { return [...this.notes.values()].filter((n) => n.alertId === alertId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()); }
}
