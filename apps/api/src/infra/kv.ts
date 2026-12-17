export interface Kv {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSec?: number): Promise<void>;
  del(key: string): Promise<void>;
  /** Increment; the TTL is applied only when the key is created (fixed window). */
  incr(key: string, ttlSec: number): Promise<number>;
}

export class MemoryKv implements Kv {
  private m = new Map<string, { v: string; exp: number | null }>();
  constructor(private now: () => number = Date.now) {}
  private live(key: string) {
    const e = this.m.get(key);
    if (e && e.exp !== null && e.exp <= this.now()) { this.m.delete(key); return undefined; }
    return e;
  }
  async get(key: string) { return this.live(key)?.v ?? null; }
  async set(key: string, value: string, ttlSec?: number) { this.m.set(key, { v: value, exp: ttlSec ? this.now() + ttlSec * 1000 : null }); }
  async del(key: string) { this.m.delete(key); }
  async incr(key: string, ttlSec: number) {
    const e = this.live(key); const n = (e ? Number(e.v) : 0) + 1;
    this.m.set(key, { v: String(n), exp: e ? e.exp : this.now() + ttlSec * 1000 });
    return n;
  }
}

export class RedisKv implements Kv {
  constructor(private r: import('ioredis').Redis) {}
  get(key: string) { return this.r.get(key); }
  async set(key: string, value: string, ttlSec?: number) { if (ttlSec) await this.r.set(key, value, 'EX', ttlSec); else await this.r.set(key, value); }
  async del(key: string) { await this.r.del(key); }
  async incr(key: string, ttlSec: number) { const n = await this.r.incr(key); if (n === 1) await this.r.expire(key, ttlSec); return n; }
}
