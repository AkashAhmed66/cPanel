import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../rbac/decorators';
import { BackupService, restoreSchema, runSchema, scheduleSchema, scheduleUpdateSchema, targetSchema } from './backups.service';
import { targetConfigSchema } from './stores';

const parse = <T>(s: z.ZodType<T, z.ZodTypeDef, unknown>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };
const idx = (v: string) => { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 500) throw new BadRequestException('Invalid item'); return n; };

@Controller('backups')
export class BackupsController {
  constructor(private svc: BackupService) {}

  @Get('status') @RequirePermission('backups:view') status() { return this.svc.status(); }

  @Get('targets') @RequirePermission('backups:view') targets() { return this.svc.listTargets(); }
  @Post('targets/probe') @HttpCode(200) @RequirePermission('backups:manage') probe(@Body() b: unknown) { return this.svc.probe(parse(z.object({ config: targetConfigSchema }).strict(), b).config); }
  @Post('targets') @RequirePermission('backups:manage') createTarget(@Body() b: unknown, @Req() req: any) { return this.svc.createTarget(req.user.id, parse(targetSchema, b)); }
  @Post('targets/:id/test') @HttpCode(200) @RequirePermission('backups:manage') test(@Param('id') id: string) { return this.svc.testTarget(id); }
  @Delete('targets/:id') @RequirePermission('backups:manage') async delTarget(@Param('id') id: string, @Req() req: any) { await this.svc.deleteTarget(req.user.id, id); return { ok: true }; }

  @Get('schedules') @RequirePermission('backups:view') schedules() { return this.svc.listSchedules(); }
  @Post('schedules') @RequirePermission('backups:manage') createSchedule(@Body() b: unknown, @Req() req: any) { return this.svc.createSchedule(req.user.id, parse(scheduleSchema, b)); }
  @Patch('schedules/:id') @RequirePermission('backups:manage') updateSchedule(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.svc.updateSchedule(req.user.id, id, parse(scheduleUpdateSchema, b)); }
  @Delete('schedules/:id') @RequirePermission('backups:manage') async delSchedule(@Param('id') id: string, @Req() req: any) { await this.svc.deleteSchedule(req.user.id, id); return { ok: true }; }

  @Get('runs') @RequirePermission('backups:view') runs(@Query('limit') limit?: string) { return this.svc.listRuns(Number(limit) || 50); }
  @Post('runs') @HttpCode(202) @RequirePermission('backups:manage') start(@Body() b: unknown, @Req() req: any) { return this.svc.start(req.user.id, parse(runSchema, b)); }
  @Get('runs/:id') @RequirePermission('backups:view') run(@Param('id') id: string) { return this.svc.runDetail(id); }
  @Post('runs/:id/verify') @HttpCode(200) @RequirePermission('backups:manage') verify(@Param('id') id: string, @Req() req: any) { return this.svc.verify(req.user.id, id); }
  @Delete('runs/:id') @RequirePermission('backups:manage') async delRun(@Param('id') id: string, @Req() req: any) { await this.svc.deleteRun(req.user.id, id); return { ok: true }; }
  @Get('runs/:id/items/:n/preview') @RequirePermission('backups:restore') preview(@Param('id') id: string, @Param('n') n: string) { return this.svc.preview(id, idx(n)); }
  @Post('runs/:id/items/:n/restore') @HttpCode(200) @RequirePermission('backups:restore') restore(@Param('id') id: string, @Param('n') n: string, @Body() b: unknown, @Req() req: any) { return this.svc.restore(req.user.id, id, idx(n), parse(restoreSchema, b)); }
}
