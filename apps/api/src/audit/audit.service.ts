import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { redact } from '../common/redact';
import { AUDIT_STORE } from '../infra/tokens';
import type { AuditStore } from '../users/types';

@Injectable()
export class AuditService {
  constructor(@Inject(AUDIT_STORE) private store: AuditStore) {}
  async record(e: { actorId?: string | null; action: string; target?: string | null; meta?: Record<string, unknown> }) {
    await this.store.append({ actorId: e.actorId ?? null, action: e.action, target: e.target ?? null, meta: redact(e.meta ?? {}) });
  }

  /** Newest first, a page at a time. `next` is the cursor for the following (older) page, or null at the end. */
  async list(q: { limit: number; action?: string; actorId?: string; before?: string }) {
    let before: { at: Date; id: string } | undefined;
    if (q.before) { const [iso, id] = q.before.split('|'); const at = new Date(iso); if (!id || Number.isNaN(at.getTime())) throw new BadRequestException('Invalid cursor'); before = { at, id }; }
    const rows = await this.store.list({ limit: q.limit + 1, action: q.action, actorId: q.actorId, before });
    const items = rows.slice(0, q.limit); const last = items[items.length - 1];
    return { items, next: rows.length > q.limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null };
  }
}
