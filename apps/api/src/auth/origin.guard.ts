import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';

/**
 * CSRF defence in depth on top of SameSite=Lax cookies: a browser request that changes something must come from the panel's own
 * origin. Requests with no Origin header (scripts, curl, the agent) and requests authenticated by an API token are not browser
 * cookie requests and pass; provider webhooks authenticate with their own secret.
 */
@Injectable()
export class OriginGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
    if (/^Bearer\s/i.test(String(req.headers.authorization ?? ''))) return true;
    if (String(req.path ?? req.url).startsWith('/api/hooks/')) return true;
    const origin = req.headers.origin as string | undefined;
    if (!origin) { if (req.headers['sec-fetch-site'] === 'cross-site') throw new ForbiddenException('Cross-site request refused'); return true; }
    let host: string;
    try { host = new URL(origin).host.toLowerCase(); } catch { throw new ForbiddenException('Cross-site request refused'); }
    const mine = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim().toLowerCase();
    if (host !== mine) throw new ForbiddenException('Cross-site request refused');
    return true;
  }
}
