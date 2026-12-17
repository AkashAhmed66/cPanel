import { HttpException, Inject, Injectable } from '@nestjs/common';
import { KV } from '../infra/tokens';
import type { Kv } from '../infra/kv';

const MAX_FAILS = 5, WINDOW_SEC = 15 * 60;

@Injectable()
export class RateLimiter {
  constructor(@Inject(KV) private kv: Kv) {}
  private key(email: string, ip: string) { return `rl:login:${email.toLowerCase()}|${ip}`; }
  async check(email: string, ip: string) {
    const n = Number((await this.kv.get(this.key(email, ip))) ?? 0);
    if (n >= MAX_FAILS) throw new HttpException('Too many failed attempts. Try again later.', 429);
  }
  fail(email: string, ip: string) { return this.kv.incr(this.key(email, ip), WINDOW_SEC); }
  reset(email: string, ip: string) { return this.kv.del(this.key(email, ip)); }
}
