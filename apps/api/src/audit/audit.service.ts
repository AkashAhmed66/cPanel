import { Inject, Injectable } from '@nestjs/common';
import { redact } from '../common/redact';
import { AUDIT_STORE } from '../infra/tokens';
import type { AuditStore } from '../users/types';

@Injectable()
export class AuditService {
  constructor(@Inject(AUDIT_STORE) private store: AuditStore) {}
  async record(e: { actorId?: string | null; action: string; target?: string | null; meta?: Record<string, unknown> }) {
    await this.store.append({ actorId: e.actorId ?? null, action: e.action, target: e.target ?? null, meta: redact(e.meta ?? {}) });
  }
}
