import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuditService } from '../audit/audit.service';
import { PERM } from './decorators';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private reflector: Reflector, private audit: AuditService) {}
  async canActivate(ctx: ExecutionContext) {
    const need = this.reflector.getAllAndOverride<string>(PERM, [ctx.getHandler(), ctx.getClass()]);
    if (!need) return true;
    const req = ctx.switchToHttp().getRequest();
    if (req.user?.permissions?.includes(need)) return true;
    await this.audit.record({ actorId: req.user?.id, action: 'permission.denied', target: `${req.method} ${req.path}`, meta: { permission: need } });
    throw new ForbiddenException('Insufficient permissions');
  }
}
