import { BadRequestException, Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission, SessionOnly } from '../rbac/decorators';
import { UpdatesService, applySchema, checkSchema, rollbackSchema } from './updates.service';

const parse = <T>(s: z.ZodType<T, z.ZodTypeDef, unknown>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };

/** Updating runs code from the repository's remote with the host's Docker, so it is for signed-in people only (never an API token) and asks for the password again. */
@Controller('updates') @SessionOnly()
export class UpdatesController {
  constructor(private svc: UpdatesService) {}
  @Get() @RequirePermission('updates:view') status() { return this.svc.status(); }
  @Post('check') @HttpCode(202) @RequirePermission('updates:manage') check(@Body() b: unknown, @Req() req: any) { return this.svc.check(req.user.id, parse(checkSchema, b ?? {})); }
  @Post('apply') @HttpCode(202) @RequirePermission('updates:manage') apply(@Body() b: unknown, @Req() req: any) { return this.svc.apply(req.user.id, req.ip ?? 'unknown', parse(applySchema, b)); }
  @Post('rollback') @HttpCode(202) @RequirePermission('updates:manage') rollback(@Body() b: unknown, @Req() req: any) { return this.svc.rollback(req.user.id, req.ip ?? 'unknown', parse(rollbackSchema, b)); }
}
