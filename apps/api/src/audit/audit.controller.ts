import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../rbac/decorators';
import { AuditService } from './audit.service';

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  action: z.string().max(100).regex(/^[a-z0-9._:-]+$/i, 'action is a prefix such as "backup." or "auth.login"').optional(),
  actor: z.string().uuid().optional(), before: z.string().max(80).optional(),
}).strict();

@Controller('audit')
export class AuditController {
  constructor(private svc: AuditService) {}
  /** Who did what, newest first. Values the panel redacts (passwords, tokens, keys) were already removed when each entry was written. */
  @Get() @RequirePermission('audit:view')
  list(@Query() q: Record<string, unknown>) {
    const r = querySchema.safeParse(q); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    return this.svc.list({ limit: r.data.limit, action: r.data.action, actorId: r.data.actor, before: r.data.before });
  }
}
