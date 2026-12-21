import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { DeliveryRecord, DeliveryStatus, WebhookRecord, WebhookRepo } from '../webhooks/types';

export class PrismaWebhookRepo implements WebhookRepo {
  constructor(private db: PrismaClient) {}
  async create(w: any) { return (await this.db.webhook.create({ data: w })) as WebhookRecord; }
  async get(id: string) { return (await this.db.webhook.findUnique({ where: { id } })) as WebhookRecord | null; }
  async list() { return (await this.db.webhook.findMany({ orderBy: { createdAt: 'asc' } })) as WebhookRecord[]; }
  async update(id: string, patch: any) { return (await this.db.webhook.update({ where: { id }, data: patch })) as WebhookRecord; }
  async delete(id: string) { await this.db.webhook.delete({ where: { id } }); }
  async subscribed(event: string) { return (await this.db.webhook.findMany({ where: { enabled: true, events: { has: event } } })) as WebhookRecord[]; }
  async addDelivery(d: any) { return (await this.db.webhookDelivery.create({ data: d })) as unknown as DeliveryRecord; }
  async getDelivery(id: string) { return (await this.db.webhookDelivery.findUnique({ where: { id } })) as unknown as DeliveryRecord | null; }
  async updateDelivery(id: string, patch: any) { return (await this.db.webhookDelivery.update({ where: { id }, data: patch })) as unknown as DeliveryRecord; }
  async listDeliveries(webhookId: string, limit: number) { return (await this.db.webhookDelivery.findMany({ where: { webhookId }, orderBy: { createdAt: 'desc' }, take: limit })) as unknown as DeliveryRecord[]; }
  async due(now: Date, limit: number) { return (await this.db.webhookDelivery.findMany({ where: { status: 'pending', nextAttemptAt: { lte: now } }, orderBy: { nextAttemptAt: 'asc' }, take: limit })) as unknown as DeliveryRecord[]; }
  async countDeliveries(webhookId: string, status: DeliveryStatus) { return this.db.webhookDelivery.count({ where: { webhookId, status } }); }
  async prune(before: Date, keep: number) {
    let n = (await this.db.webhookDelivery.deleteMany({ where: { status: { not: 'pending' }, createdAt: { lt: before } } })).count;
    for (const w of await this.db.webhook.findMany({ select: { id: true } })) {
      const extra = await this.db.webhookDelivery.findMany({ where: { webhookId: w.id, status: { not: 'pending' } }, orderBy: { createdAt: 'desc' }, skip: keep, select: { id: true } });
      if (extra.length) n += (await this.db.webhookDelivery.deleteMany({ where: { id: { in: extra.map((e) => e.id) } } })).count;
    }
    return n;
  }
}

export class MemoryWebhookRepo implements WebhookRepo {
  hooks = new Map<string, WebhookRecord>(); deliveries = new Map<string, DeliveryRecord>();
  async create(w: any) { const r: WebhookRecord = { id: randomUUID(), enabled: true, disabledReason: null, consecutiveFails: 0, lastDeliveryAt: null, lastStatus: null, createdAt: new Date(), ...w }; this.hooks.set(r.id, r); return r; }
  async get(id: string) { return this.hooks.get(id) ?? null; }
  async list() { return [...this.hooks.values()].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()); }
  async update(id: string, patch: any) { const r = { ...this.hooks.get(id)!, ...patch }; this.hooks.set(id, r); return r; }
  async delete(id: string) { this.hooks.delete(id); for (const d of [...this.deliveries.values()]) if (d.webhookId === id) this.deliveries.delete(d.id); }
  async subscribed(event: string) { return [...this.hooks.values()].filter((h) => h.enabled && h.events.includes(event)); }
  async addDelivery(d: any) { const r: DeliveryRecord = { id: randomUUID(), attempts: 0, lastStatusCode: null, lastError: null, durationMs: null, createdAt: new Date(), finishedAt: null, ...d }; this.deliveries.set(r.id, r); return r; }
  async getDelivery(id: string) { return this.deliveries.get(id) ?? null; }
  async updateDelivery(id: string, patch: any) { const r = { ...this.deliveries.get(id)!, ...patch }; this.deliveries.set(id, r); return r; }
  async listDeliveries(webhookId: string, limit: number) { return [...this.deliveries.values()].filter((d) => d.webhookId === webhookId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1)).slice(0, limit); }
  async due(now: Date, limit: number) { return [...this.deliveries.values()].filter((d) => d.status === 'pending' && d.nextAttemptAt && d.nextAttemptAt <= now).sort((a, b) => a.nextAttemptAt!.getTime() - b.nextAttemptAt!.getTime()).slice(0, limit); }
  async countDeliveries(webhookId: string, status: DeliveryStatus) { return [...this.deliveries.values()].filter((d) => d.webhookId === webhookId && d.status === status).length; }
  async prune(before: Date, keep: number) {
    let n = 0;
    for (const d of [...this.deliveries.values()]) if (d.status !== 'pending' && d.createdAt < before) { this.deliveries.delete(d.id); n++; }
    for (const w of this.hooks.keys()) { const finished = [...this.deliveries.values()].filter((d) => d.webhookId === w && d.status !== 'pending').sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()); for (const d of finished.slice(keep)) { this.deliveries.delete(d.id); n++; } }
    return n;
  }
}
