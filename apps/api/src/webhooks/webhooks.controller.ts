import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission, SessionOnly } from '../rbac/decorators';
import { WebhooksService, createSchema, updateSchema } from './webhooks.service';

const parse = <T>(s: z.ZodType<T, z.ZodTypeDef, unknown>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };

/** Webhooks send the panel's events to addresses outside it, so they are managed by signed-in people only, never with an API token. */
@Controller('webhooks') @SessionOnly()
export class WebhooksController {
  constructor(private svc: WebhooksService) {}
  @Get('events') @RequirePermission('webhooks:view') events() { return this.svc.catalog(); }
  @Get() @RequirePermission('webhooks:view') list() { return this.svc.list(); }
  @Post() @RequirePermission('webhooks:manage') create(@Body() b: unknown, @Req() req: any) { return this.svc.create(req.user.id, parse(createSchema, b)); }
  @Get(':id') @RequirePermission('webhooks:view') one(@Param('id') id: string) { return this.svc.detail(id); }
  @Patch(':id') @RequirePermission('webhooks:manage') update(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.svc.update(req.user.id, id, parse(updateSchema, b)); }
  @Delete(':id') @RequirePermission('webhooks:manage') async remove(@Param('id') id: string, @Req() req: any) { await this.svc.remove(req.user.id, id); return { ok: true }; }
  @Post(':id/secret') @HttpCode(200) @RequirePermission('webhooks:manage') rotate(@Param('id') id: string, @Req() req: any) { return this.svc.rotateSecret(req.user.id, id); }
  @Post(':id/test') @HttpCode(200) @RequirePermission('webhooks:manage') test(@Param('id') id: string, @Req() req: any) { return this.svc.test(req.user.id, id); }
  @Get(':id/deliveries') @RequirePermission('webhooks:view') deliveries(@Param('id') id: string, @Query('limit') limit?: string) { return this.svc.deliveries(id, Number(limit) || 50); }
  @Post(':id/deliveries/:did/redeliver') @HttpCode(202) @RequirePermission('webhooks:manage') redeliver(@Param('id') id: string, @Param('did') did: string, @Req() req: any) { return this.svc.redeliver(req.user.id, id, did); }
}
