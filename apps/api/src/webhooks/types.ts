export type DeliveryStatus = 'pending' | 'succeeded' | 'failed' | 'dead';
export interface WebhookRecord {
  id: string; name: string; url: string; secretEnc: string; events: string[]; enabled: boolean; disabledReason: string | null; consecutiveFails: number;
  lastDeliveryAt: Date | null; lastStatus: 'succeeded' | 'failed' | null; createdBy: string | null; createdAt: Date;
}
export interface DeliveryRecord {
  id: string; webhookId: string; event: string; payload: unknown; status: DeliveryStatus; attempts: number; nextAttemptAt: Date | null;
  lastStatusCode: number | null; lastError: string | null; durationMs: number | null; createdAt: Date; finishedAt: Date | null;
}
export interface WebhookRepo {
  create(w: Pick<WebhookRecord, 'name' | 'url' | 'secretEnc' | 'events' | 'createdBy'>): Promise<WebhookRecord>;
  get(id: string): Promise<WebhookRecord | null>;
  list(): Promise<WebhookRecord[]>;
  update(id: string, patch: Partial<Omit<WebhookRecord, 'id'>>): Promise<WebhookRecord>;
  delete(id: string): Promise<void>;
  /** Enabled endpoints subscribed to `event`. */
  subscribed(event: string): Promise<WebhookRecord[]>;
  addDelivery(d: Pick<DeliveryRecord, 'webhookId' | 'event' | 'payload' | 'status' | 'nextAttemptAt'>): Promise<DeliveryRecord>;
  getDelivery(id: string): Promise<DeliveryRecord | null>;
  updateDelivery(id: string, patch: Partial<Omit<DeliveryRecord, 'id'>>): Promise<DeliveryRecord>;
  listDeliveries(webhookId: string, limit: number): Promise<DeliveryRecord[]>;
  /** Pending deliveries whose time has come, oldest first. */
  due(now: Date, limit: number): Promise<DeliveryRecord[]>;
  /** Keeps the newest `keep` deliveries of each endpoint and drops finished ones older than `before`. */
  prune(before: Date, keep: number): Promise<number>;
  countDeliveries(webhookId: string, status: DeliveryStatus): Promise<number>;
}
