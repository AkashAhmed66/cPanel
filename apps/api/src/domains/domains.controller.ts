import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../rbac/decorators';
import { PROXY_PROBE } from '../infra/tokens';
import { CertsService } from './certs.service';
import { DomainsService, optionsSchema } from './domains.service';
import { NginxService } from './nginx.service';

const parse = <T>(s: z.ZodType<T, z.ZodTypeDef, unknown>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };
export type Probe = (host: string) => Promise<{ status: number; ms: number }>;

@Controller()
export class DomainsController {
  constructor(private domains: DomainsService, private certs: CertsService, private nginx: NginxService, @Inject(PROXY_PROBE) private probe: Probe) {}

  @Get('domains') @RequirePermission('domains:view') list() { return this.domains.list(); }
  @Post('domains') @RequirePermission('domains:manage') create(@Body() b: unknown, @Req() req: any) { return this.domains.create(req.user.id, parse(z.object({ name: z.string().min(1).max(253) }), b).name); }
  @Get('domains/:id') @RequirePermission('domains:view') one(@Param('id') id: string) { return this.domains.detail(id); }
  @Delete('domains/:id') @RequirePermission('domains:manage') async remove(@Param('id') id: string, @Req() req: any) { await this.domains.remove(req.user.id, id); return { ok: true }; }
  @Post('domains/:id/verify') @HttpCode(200) @RequirePermission('domains:manage') verify(@Param('id') id: string, @Req() req: any) { return this.domains.verify(req.user.id, id); }
  @Put('domains/:id/app') @RequirePermission('domains:manage') assign(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.domains.assign(req.user.id, id, parse(z.object({ appId: z.string().nullable() }), b).appId); }
  @Patch('domains/:id') @RequirePermission('domains:manage') update(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.domains.update(req.user.id, id, parse(z.object({ forceHttps: z.boolean().optional(), options: optionsSchema.optional(), aliases: z.array(z.string().max(253)).max(10).optional() }), b)); }
  @Put('domains/:id/panel') @RequirePermission('settings:manage') panel(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.domains.setPanel(req.user.id, id, parse(z.object({ enabled: z.boolean() }), b).enabled); }
  @Post('domains/:id/dns-assist') @HttpCode(200) @RequirePermission('domains:manage') dnsAssist(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.domains.dnsAssist(req.user.id, id, parse(z.object({ ip: z.string().max(64).optional() }), b ?? {}).ip); }
  @Get('domains/:id/health') @RequirePermission('domains:view') health(@Param('id') id: string) { return this.domains.health(id, this.probe); }

  // custom nginx snippet: edit = draft, approve = go live (settings:manage)
  @Get('domains/:id/snippet') @RequirePermission('settings:manage') snippet(@Param('id') id: string) { return this.domains.snippet(id); }
  @Put('domains/:id/snippet') @RequirePermission('settings:manage') setSnippet(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.domains.setSnippet(req.user.id, id, parse(z.object({ snippet: z.string().max(16384).nullable() }), b).snippet); }
  @Post('domains/:id/snippet/approve') @HttpCode(200) @RequirePermission('settings:manage') approve(@Param('id') id: string, @Req() req: any) { return this.domains.approveSnippet(req.user.id, id); }

  @Post('domains/:id/certificate') @HttpCode(201) @RequirePermission('domains:manage')
  issue(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { const x = parse(z.object({ type: z.enum(['acme', 'selfsigned']), method: z.enum(['http-01', 'dns-01']).optional(), wildcard: z.boolean().optional() }), b); return this.certs.issue(req.user.id, req.user.email, id, x.type, { method: x.method, wildcard: x.wildcard }); }
  @Post('domains/:id/certificate/use') @HttpCode(200) @RequirePermission('domains:manage')
  useCert(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.certs.use(req.user.id, id, parse(z.object({ certificateId: z.string() }), b).certificateId); }
  @Post('domains/:id/certificate/import') @HttpCode(201) @RequirePermission('domains:manage')
  import(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { const x = parse(z.object({ fullchain: z.string().min(50).max(100_000), privkey: z.string().min(20).max(20_000) }), b); return this.certs.importCustom(req.user.id, id, x.fullchain, x.privkey); }

  @Get('certificates') @RequirePermission('domains:view') certificates() { return this.certs.list(); }
  @Post('certificates/:id/renew') @HttpCode(200) @RequirePermission('domains:manage') renew(@Param('id') id: string, @Req() req: any) { return this.certs.renew(req.user.id, req.user.email, id); }
  @Post('certificates/:id/revoke') @HttpCode(200) @RequirePermission('domains:manage') async revoke(@Param('id') id: string, @Req() req: any) { await this.certs.revoke(req.user.id, id); return { ok: true }; }
  @Patch('certificates/:id') @RequirePermission('domains:manage') autorenew(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.certs.setAutoRenew(req.user.id, id, parse(z.object({ autoRenew: z.boolean() }), b).autoRenew); }
  @Delete('certificates/:id') @RequirePermission('domains:manage') async delCert(@Param('id') id: string, @Req() req: any) { await this.certs.remove(req.user.id, id); return { ok: true }; }

  // nginx: generated config, version history, rollback, logs
  @Get('nginx/config') @RequirePermission('domains:view') config() { return this.nginx.current(); }
  @Post('nginx/apply') @HttpCode(200) @RequirePermission('domains:manage') async apply(@Req() req: any) { const v = await this.nginx.apply(req.user.id, 'manual re-apply'); return { ok: true, version: v?.number ?? null }; }
  @Get('nginx/versions') @RequirePermission('domains:view') versions() { return this.nginx.versions(); }
  @Get('nginx/versions/:id') @RequirePermission('domains:view') version(@Param('id') id: string) { return this.nginx.version(id); }
  @Post('nginx/versions/:id/rollback') @HttpCode(200) @RequirePermission('settings:manage') rollback(@Param('id') id: string, @Req() req: any) { return this.nginx.rollback(req.user.id, id); }
  @Get('nginx/logs') @RequirePermission('domains:manage')
  logs(@Query('kind') kind = 'access', @Query('domain') domain?: string, @Query('tail') tail = '200') {
    if (kind !== 'access' && kind !== 'error') throw new BadRequestException('kind must be access or error');
    const n = Number(tail); if (!Number.isInteger(n) || n < 0 || n > 2000) throw new BadRequestException('tail must be an integer between 0 and 2000');
    return this.nginx.logs(kind, domain, n);
  }
}
