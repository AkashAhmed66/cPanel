export interface MetricSnapshot {
  cpuPercent: number;
  mem: { used: number; total: number };
  disk: { mount: string; used: number; total: number }[];
  net: { rxBytes: number; txBytes: number };
  load: number[];
  uptimeSec: number;
}
export interface MetricSample { ts: number; snapshot: MetricSnapshot }
export interface MetricsStore { append(s: MetricSample): Promise<void>; since(ts: number): Promise<MetricSample[]>; pruneBefore(ts: number): Promise<void> }

export const RETENTION_MS = 7 * 86_400_000;
const RANGES: Record<string, number> = { '1h': 3_600_000, '24h': 86_400_000, '7d': 7 * 86_400_000 };
export const rangeToMs = (r: string): number | null => RANGES[r] ?? null;

export class MemoryMetricsStore implements MetricsStore {
  private rows: MetricSample[] = [];
  async append(s: MetricSample) { this.rows.push(s); }
  async since(ts: number) { return this.rows.filter((r) => r.ts >= ts); }
  async pruneBefore(ts: number) { this.rows = this.rows.filter((r) => r.ts >= ts); }
}

/** Takes one sample. Returns false (never throws) when the agent is unreachable so a worker loop keeps running. */
export async function sampleOnce(agent: { metrics(): Promise<MetricSnapshot> }, store: MetricsStore, now: () => number = Date.now): Promise<boolean> {
  try {
    const snapshot = await agent.metrics();
    const ts = now();
    await store.append({ ts, snapshot });
    await store.pruneBefore(ts - RETENTION_MS);
    return true;
  } catch {
    return false;
  }
}

/** Structural subset of ioredis so this package needs no redis dependency. */
export interface RedisLike {
  zadd(key: string, score: number, member: string): Promise<unknown>;
  zrangebyscore(key: string, min: number | string, max: number | string): Promise<string[]>;
  zremrangebyscore(key: string, min: number | string, max: number | string): Promise<unknown>;
}
export class RedisMetricsStore implements MetricsStore {
  constructor(private r: RedisLike, private key = 'metrics:host') {}
  async append(s: MetricSample) { await this.r.zadd(this.key, s.ts, JSON.stringify(s)); }
  async since(ts: number) { return (await this.r.zrangebyscore(this.key, ts, '+inf')).map((m) => JSON.parse(m) as MetricSample); }
  async pruneBefore(ts: number) { await this.r.zremrangebyscore(this.key, '-inf', `(${ts}`); }
}
