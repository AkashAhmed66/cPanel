import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../rbac/decorators';
import { AlertsService, channelCreateSchema, channelUpdateSchema, ruleCreateSchema, ruleUpdateSchema, silenceSchema } from './alerts.service';

const parse = <T>(s: z.ZodType<T, z.ZodTypeDef, unknown>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };

@Controller('alerts')
export class AlertsController {
  constructor(private svc: AlertsService) {}
  @Get() @RequirePermission('alerts:view') list() { return this.svc.list(); }
  @Get('summary') @RequirePermission('alerts:view') summary() { return this.svc.summary(); }
  @Get('types') @RequirePermission('alerts:view') types() { return this.svc.types(); }

  @Get('rules') @RequirePermission('alerts:view') rules() { return this.svc.listRules(); }
  @Post('rules') @RequirePermission('alerts:manage') createRule(@Body() b: unknown, @Req() req: any) { return this.svc.createRule(req.user.id, parse(ruleCreateSchema, b)); }
  @Post('rules/recommended') @HttpCode(201) @RequirePermission('alerts:manage') recommended(@Req() req: any) { return this.svc.addRecommended(req.user.id); }
  @Patch('rules/:id') @RequirePermission('alerts:manage') updateRule(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.svc.updateRule(req.user.id, id, parse(ruleUpdateSchema, b)); }
  @Delete('rules/:id') @RequirePermission('alerts:manage') async deleteRule(@Param('id') id: string, @Req() req: any) { await this.svc.deleteRule(req.user.id, id); return { ok: true }; }

  /** Channels name where messages go (chat ids, email addresses), so they are for the people who manage alerts. Secrets are never returned. */
  @Get('channels') @RequirePermission('alerts:manage') channels() { return this.svc.listChannels(); }
  @Post('channels') @RequirePermission('alerts:manage') createChannel(@Body() b: unknown, @Req() req: any) { return this.svc.createChannel(req.user.id, parse(channelCreateSchema, b)); }
  @Patch('channels/:id') @RequirePermission('alerts:manage') updateChannel(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.svc.updateChannel(req.user.id, id, parse(channelUpdateSchema, b)); }
  @Delete('channels/:id') @RequirePermission('alerts:manage') async deleteChannel(@Param('id') id: string, @Req() req: any) { await this.svc.deleteChannel(req.user.id, id); return { ok: true }; }
  @Post('channels/:id/test') @HttpCode(200) @RequirePermission('alerts:manage') testChannel(@Param('id') id: string, @Req() req: any) { return this.svc.testChannel(req.user.id, id); }

  @Post(':id/silence') @HttpCode(200) @RequirePermission('alerts:manage') silence(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.svc.silence(req.user.id, id, parse(silenceSchema, b).minutes); }
  @Delete(':id/silence') @RequirePermission('alerts:manage') unsilence(@Param('id') id: string, @Req() req: any) { return this.svc.unsilence(req.user.id, id); }
}
