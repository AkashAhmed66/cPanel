import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../rbac/decorators';
import { DnsService, rrsetSchema, settingsSchema } from './dns.service';

const parse = <T>(s: z.ZodType<T, z.ZodTypeDef, unknown>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };

@Controller('dns')
export class DnsController {
  constructor(private dns: DnsService) {}
  @Get('status') @RequirePermission('domains:view') status() { return this.dns.status(); }
  @Get('settings') @RequirePermission('domains:view') settings() { return this.dns.settings(); }
  @Put('settings') @RequirePermission('settings:manage') saveSettings(@Body() b: unknown, @Req() req: any) { return this.dns.saveSettings(req.user.id, parse(settingsSchema, b)); }

  @Get('zones') @RequirePermission('domains:view') zones() { return this.dns.listZones(); }
  @Post('zones') @RequirePermission('domains:manage') createZone(@Body() b: unknown, @Req() req: any) {
    const x = parse(z.object({ name: z.string().min(3).max(253), nameservers: settingsSchema.shape.nameservers }), b);
    return this.dns.createZone(req.user.id, x.name, { nameservers: x.nameservers });
  }
  @Get('zones/:zone') @RequirePermission('domains:view') zone(@Param('zone') zone: string, @Query('q') q?: string, @Query('type') type?: string) { return this.dns.zoneView(zone, { q, type }); }
  @Delete('zones/:zone') @RequirePermission('domains:manage') async delZone(@Param('zone') zone: string, @Req() req: any) { await this.dns.deleteZone(req.user.id, zone); return { ok: true }; }

  @Put('zones/:zone/records') @RequirePermission('domains:manage') put(@Param('zone') zone: string, @Body() b: unknown, @Req() req: any) { return this.dns.putRRSet(req.user.id, zone, parse(rrsetSchema, b)); }
  @Delete('zones/:zone/records') @RequirePermission('domains:manage')
  async del(@Param('zone') zone: string, @Query('name') name: string, @Query('type') type: string, @Req() req: any) {
    if (!name || !type) throw new BadRequestException('name and type are required');
    await this.dns.deleteRRSet(req.user.id, zone, name, type); return { ok: true };
  }
  @Get('zones/:zone/export') @RequirePermission('domains:view') @Header('Content-Type', 'text/plain; charset=utf-8')
  async export(@Param('zone') zone: string) { return this.dns.exportZone(zone); }
  @Post('zones/:zone/import') @HttpCode(200) @RequirePermission('domains:manage')
  import(@Param('zone') zone: string, @Body() b: unknown, @Req() req: any) { const x = parse(z.object({ text: z.string().min(1), mode: z.enum(['merge', 'replace']).default('merge') }), b); return this.dns.importZone(req.user.id, zone, x.text, x.mode); }
  @Get('zones/:zone/check') @RequirePermission('domains:view')
  check(@Param('zone') zone: string, @Query('name') name = '@', @Query('type') type = 'A') { return this.dns.check(zone, name, type); }
  @Get('zones/:zone/delegation') @RequirePermission('domains:view') delegation(@Param('zone') zone: string) { return this.dns.delegation(zone); }
}
