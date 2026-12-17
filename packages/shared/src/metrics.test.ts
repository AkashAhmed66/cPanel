import { describe, expect, it } from 'vitest';
import { MemoryMetricsStore, sampleOnce, RETENTION_MS, rangeToMs, type MetricSnapshot } from './metrics';

const snap = (cpu: number): MetricSnapshot => ({ cpuPercent: cpu, mem: { used: 1, total: 2 }, disk: [], net: { rxBytes: 0, txBytes: 0 }, load: [0, 0, 0], uptimeSec: 1 });

describe('metrics history', () => {
  it('sampleOnce stores the agent snapshot with a timestamp', async () => {
    const store = new MemoryMetricsStore();
    await sampleOnce({ metrics: async () => snap(42) }, store, () => 1000);
    expect(await store.since(0)).toEqual([{ ts: 1000, snapshot: snap(42) }]);
  });
  it('prunes samples older than 7 days', async () => {
    const store = new MemoryMetricsStore();
    await sampleOnce({ metrics: async () => snap(1) }, store, () => 1);
    await sampleOnce({ metrics: async () => snap(2) }, store, () => RETENTION_MS + 10);
    expect((await store.since(0)).map((s) => s.snapshot.cpuPercent)).toEqual([2]);
  });
  it('a failing agent does not throw out of the sampler loop and stores nothing', async () => {
    const store = new MemoryMetricsStore();
    await expect(sampleOnce({ metrics: async () => { throw new Error('down'); } }, store, () => 5)).resolves.toBe(false);
    expect(await store.since(0)).toEqual([]);
  });
  it('rangeToMs accepts 1h|24h|7d and rejects others', () => {
    expect(rangeToMs('1h')).toBe(3_600_000); expect(rangeToMs('7d')).toBe(7 * 86_400_000); expect(rangeToMs('2y')).toBeNull();
  });
});

import { RedisMetricsStore, type RedisLike } from './metrics';
class FakeRedis implements RedisLike {
  z: { score: number; member: string }[] = [];
  async zadd(_k: string, score: number, member: string) { this.z.push({ score, member }); return 1; }
  async zrangebyscore(_k: string, min: number | string) { return this.z.filter((e) => e.score >= Number(min)).map((e) => e.member); }
  async zremrangebyscore(_k: string, _min: string | number, max: number | string) { const m = Number(String(max).replace('(', '')); this.z = this.z.filter((e) => e.score >= m); return 1; }
}
describe('RedisMetricsStore', () => {
  it('round-trips samples ordered by time and prunes old ones', async () => {
    const s = new RedisMetricsStore(new FakeRedis());
    await s.append({ ts: 10, snapshot: snap(1) }); await s.append({ ts: 20, snapshot: snap(2) });
    expect((await s.since(15)).map((x) => x.ts)).toEqual([20]);
    await s.pruneBefore(15);
    expect((await s.since(0)).map((x) => x.ts)).toEqual([20]);
  });
});
