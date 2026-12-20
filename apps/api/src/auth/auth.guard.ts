import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLE_REPO, USER_REPO } from '../infra/tokens';
import { PUBLIC, SESSION_ONLY, type AuthUser } from '../rbac/decorators';
import { TokensService, TOKEN_PREFIX } from '../tokens/tokens.service';
import type { RoleRepo, UserRepo } from '../users/types';
import { SessionStore } from './session.store';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private reflector: Reflector, private sessions: SessionStore, private tokens: TokensService, @Inject(USER_REPO) private users: UserRepo, @Inject(ROLE_REPO) private roles: RoleRepo) {}
  async canActivate(ctx: ExecutionContext) {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest();
    const bearer = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ''))?.[1];
    if (bearer) return this.viaToken(ctx, req, bearer);
    const sid: string | undefined = req.cookies?.sid;
    const userId = await this.sessions.resolve(sid);
    const user = userId ? await this.users.findById(userId) : null;
    if (!user || user.disabled) throw new UnauthorizedException('Not authenticated');
    const role = await this.roles.get(user.role);
    req.sid = sid;
    req.user = { id: user.id, email: user.email, role: user.role, permissions: role?.permissions ?? [], totpEnabled: user.totpEnabled } satisfies AuthUser;
    return true;
  }

  /** API token: `Authorization: Bearer pnl_…`. Rate limited per token; never for session-only routes. */
  private async viaToken(ctx: ExecutionContext, req: any, presented: string) {
    if (this.reflector.getAllAndOverride<boolean>(SESSION_ONLY, [ctx.getHandler(), ctx.getClass()])) throw new ForbiddenException('This action needs a signed-in session, not an API token');
    const id = presented.startsWith(TOKEN_PREFIX) ? await this.tokens.authenticate(presented) : null;
    if (!id) throw new UnauthorizedException('Not authenticated');
    const res = ctx.switchToHttp().getResponse();
    try {
      const rl = await this.tokens.rateLimit(id.token);
      res.setHeader?.('X-RateLimit-Limit', String(rl.limit)); res.setHeader?.('X-RateLimit-Remaining', String(rl.remaining));
    } catch (e: any) { if (e.retryAfter) res.setHeader?.('Retry-After', String(e.retryAfter)); throw e; }
    const user = (await this.users.findById(id.userId))!;
    req.user = { id: user.id, email: user.email, role: user.role, permissions: id.permissions, totpEnabled: user.totpEnabled, viaToken: id.token.id } satisfies AuthUser;
    return true;
  }
}
