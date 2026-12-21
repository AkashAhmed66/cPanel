export type Severity = 'info' | 'warning' | 'critical';
export type AlertState = 'pending' | 'firing' | 'resolved';
export type ChannelKind = 'telegram' | 'discord' | 'email';
export type NotifyKind = 'firing' | 'repeat' | 'resolved';

export interface RuleRecord {
  id: string; name: string; type: string; params: Record<string, unknown>; severity: Severity; durationMin: number; repeatMin: number;
  channelIds: string[]; enabled: boolean; createdBy: string | null; createdAt: Date;
}
export interface AlertRecord {
  id: string; ruleId: string; subject: string; state: AlertState; severity: Severity; summary: string; value: Record<string, unknown>;
  startedAt: Date; firedAt: Date | null; resolvedAt: Date | null; lastSeenAt: Date; lastNotifiedAt: Date | null; notifyCount: number; okStreak: number; silencedUntil: Date | null;
}
export interface ChannelRecord { id: string; name: string; kind: ChannelKind; configEnc: string; enabled: boolean; createdBy: string | null; createdAt: Date }
export interface NotificationRecord {
  id: string; alertId: string; channelId: string; kind: NotifyKind; status: 'pending' | 'sent' | 'dead'; attempts: number; nextAttemptAt: Date | null;
  lastError: string | null; createdAt: Date; sentAt: Date | null;
}

export interface AlertRepo {
  listRules(): Promise<RuleRecord[]>; getRule(id: string): Promise<RuleRecord | null>;
  createRule(r: Pick<RuleRecord, 'name' | 'type' | 'params' | 'severity' | 'durationMin' | 'repeatMin' | 'channelIds' | 'createdBy'> & { enabled?: boolean }): Promise<RuleRecord>;
  updateRule(id: string, patch: Partial<Omit<RuleRecord, 'id'>>): Promise<RuleRecord>; deleteRule(id: string): Promise<void>;
  /** Alerts that are not resolved yet. */ openAlerts(): Promise<AlertRecord[]>;
  recentResolved(limit: number): Promise<AlertRecord[]>; getAlert(id: string): Promise<AlertRecord | null>;
  createAlert(a: Pick<AlertRecord, 'ruleId' | 'subject' | 'state' | 'severity' | 'summary' | 'value'> & { startedAt?: Date }): Promise<AlertRecord>;
  updateAlert(id: string, patch: Partial<Omit<AlertRecord, 'id'>>): Promise<AlertRecord>; deleteAlert(id: string): Promise<void>;
  /** Drops resolved alerts older than `before`; returns how many. */ pruneResolved(before: Date): Promise<number>;
  listChannels(): Promise<ChannelRecord[]>; getChannel(id: string): Promise<ChannelRecord | null>;
  createChannel(c: Pick<ChannelRecord, 'name' | 'kind' | 'configEnc' | 'createdBy'>): Promise<ChannelRecord>;
  updateChannel(id: string, patch: Partial<Omit<ChannelRecord, 'id'>>): Promise<ChannelRecord>; deleteChannel(id: string): Promise<void>;
  addNotification(n: Pick<NotificationRecord, 'alertId' | 'channelId' | 'kind'> & { nextAttemptAt: Date }): Promise<NotificationRecord>;
  updateNotification(id: string, patch: Partial<Omit<NotificationRecord, 'id'>>): Promise<NotificationRecord>;
  dueNotifications(now: Date, limit: number): Promise<NotificationRecord[]>; notificationsFor(alertId: string): Promise<NotificationRecord[]>;
}
