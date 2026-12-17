import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DOMAIN_REPO, KV } from '../infra/tokens';
import type { Kv } from '../infra/kv';
import { CertsService } from './certs.service';
import type { DomainRepo } from './types';

export const RENEW_BEFORE_DAYS = 30;
const RETRY_AFTER_MS = 6 * 3600_000;

@Injectable()
export class RenewalService implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('Renewal');
  private timers: NodeJS.Timeout[] = [];
  constructor(@Inject(DOMAIN_REPO) private repo: DomainRepo, @Inject(KV) private kv: Kv, private certs: CertsService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return; // tests call runOnce() directly
    this.timers.push(setTimeout(() => void this.runOnce(), 2 * 60_000).unref(), setInterval(() => void this.runOnce(), 6 * 3600_000).unref());
  }
  onModuleDestroy() { this.timers.forEach(clearTimeout); }

  /** Renews every automatic certificate that expires within 30 days. Failures are recorded and retried after 6 hours. */
  async runOnce(now = new Date()) {
    const result = { renewed: 0, failed: 0, skipped: 0 };
    if (await this.kv.get('renewal:lock')) return result; // another run is in progress
    await this.kv.set('renewal:lock', '1', 30 * 60);
    try {
      for (const c of await this.repo.listCerts()) {
        const dueMs = c.notAfter.getTime() - now.getTime();
        if (c.status !== 'active' || !c.autoRenew || c.kind === 'custom' || dueMs > RENEW_BEFORE_DAYS * 86_400_000) { result.skipped++; continue; }
        if (c.lastRenewError && c.lastRenewAt && now.getTime() - c.lastRenewAt.getTime() < RETRY_AFTER_MS) { result.skipped++; continue; }
        try { await this.certs.renew(null, 'admin@localhost', c.id); result.renewed++; }
        catch (e) { result.failed++; this.log.warn(`renewal of ${c.domain} failed: ${(e as Error).message}`); }
      }
    } finally { await this.kv.del('renewal:lock'); }
    return result;
  }
}
