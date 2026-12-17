import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLE_REPO, USER_REPO } from '../infra/tokens';
import { PUBLIC, type AuthUser } from '../rbac/decorators';
import type { RoleRepo, UserRepo } from '../users/types';
import { SessionStore } from './session.store';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private reflector: Reflector, private sessions: SessionStore, @Inject(USER_REPO) private users: UserRepo, @Inject(ROLE_REPO) private roles: RoleRepo) {}
  async canActivate(ctx: ExecutionContext) {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest();
    const sid: string | undefined = req.cookies?.sid;
    const userId = await this.sessions.resolve(sid);
    const user = userId ? await this.users.findById(userId) : null;
    if (!user || user.disabled) throw new UnauthorizedException('Not authenticated');
    const role = await this.roles.get(user.role);
    req.sid = sid;
    req.user = { id: user.id, email: user.email, role: user.role, permissions: role?.permissions ?? [], totpEnabled: user.totpEnabled } satisfies AuthUser;
    return true;
  }
}
