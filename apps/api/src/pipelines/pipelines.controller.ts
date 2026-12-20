import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { Public, RequirePermission } from '../rbac/decorators';
import { PipelinesService, createSchema, runSchema, secretSchema, updateSchema } from './pipelines.service';

const parse = <T>(s: z.ZodType<T, z.ZodTypeDef, unknown>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };
const int = (v: string | undefined, d: number) => { const n = Number.parseInt(v ?? '', 10); return Number.isFinite(n) && n >= 0 ? n : d; };

@Controller()
export class PipelinesController {
  constructor(private svc: PipelinesService) {}

  @Get('pipelines') @RequirePermission('pipelines:view') list() { return this.svc.list(); }
  @Get('pipelines/template') @RequirePermission('pipelines:view') template() { return this.svc.template(); }
  @Post('pipelines/validate') @HttpCode(200) @RequirePermission('pipelines:view') validate(@Body() b: unknown) { return this.svc.validate(parse(z.object({ yaml: z.string().max(70_000) }), b).yaml); }
  @Post('pipelines') @RequirePermission('pipelines:manage') create(@Body() b: unknown, @Req() req: any) { return this.svc.create(req.user.id, parse(createSchema, b)); }
  @Get('pipelines/:id') @RequirePermission('pipelines:view') one(@Param('id') id: string) { return this.svc.detail(id); }
  @Patch('pipelines/:id') @RequirePermission('pipelines:manage') update(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.svc.update(req.user.id, id, parse(updateSchema, b)); }
  @Delete('pipelines/:id') @RequirePermission('pipelines:manage') async remove(@Param('id') id: string, @Req() req: any) { await this.svc.remove(req.user.id, id); return { ok: true }; }

  @Put('pipelines/:id/secrets/:name') @RequirePermission('pipelines:manage') setSecret(@Param('id') id: string, @Param('name') name: string, @Body() b: unknown, @Req() req: any) { return this.svc.setSecret(req.user.id, id, name, parse(secretSchema, b).value); }
  @Delete('pipelines/:id/secrets/:name') @RequirePermission('pipelines:manage') async delSecret(@Param('id') id: string, @Param('name') name: string, @Req() req: any) { await this.svc.deleteSecret(req.user.id, id, name); return { ok: true }; }
  @Post('pipelines/:id/webhook/rotate') @HttpCode(200) @RequirePermission('pipelines:manage') rotate(@Param('id') id: string, @Req() req: any) { return this.svc.rotateWebhook(req.user.id, id); }
  @Delete('pipelines/:id/cache') @RequirePermission('pipelines:manage') clearCache(@Param('id') id: string, @Req() req: any) { return this.svc.clearCache(req.user.id, id); }

  @Post('pipelines/:id/runs') @HttpCode(202) @RequirePermission('pipelines:run') start(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.svc.trigger(req.user.id, id, parse(runSchema, b ?? {}).ref); }
  @Get('pipelines/:id/runs') @RequirePermission('pipelines:view') runs(@Param('id') id: string, @Query('limit') limit?: string) { return this.svc.listRuns(id, int(limit, 50)); }
  @Get('pipeline-runs') @RequirePermission('pipelines:view') allRuns(@Query('limit') limit?: string) { return this.svc.listRuns(null, int(limit, 50)); }
  @Get('pipeline-runs/:runId') @RequirePermission('pipelines:view') run(@Param('runId') id: string) { return this.svc.runDetail(id); }
  @Get('pipeline-runs/:runId/steps/:position/log') @RequirePermission('pipelines:view') log(@Param('runId') id: string, @Param('position') pos: string, @Query('offset') offset?: string) { return this.svc.stepLog(id, int(pos, -1), int(offset, 0)); }
  @Post('pipeline-runs/:runId/cancel') @HttpCode(200) @RequirePermission('pipelines:run') cancel(@Param('runId') id: string, @Req() req: any) { return this.svc.cancel(req.user.id, id); }
  @Post('pipeline-runs/:runId/retry') @HttpCode(202) @RequirePermission('pipelines:run') retry(@Param('runId') id: string, @Req() req: any) { return this.svc.retry(req.user.id, id); }
  @Post('pipeline-runs/:runId/approve') @HttpCode(200) @RequirePermission('pipelines:run') approve(@Param('runId') id: string, @Req() req: any) { return this.svc.decide(req.user.id, id, true); }
  @Post('pipeline-runs/:runId/reject') @HttpCode(200) @RequirePermission('pipelines:run') reject(@Param('runId') id: string, @Req() req: any) { return this.svc.decide(req.user.id, id, false); }

  /** Called by GitHub, GitLab or a script. No panel session: the request proves itself with the pipeline's webhook secret. */
  @Public() @Post('hooks/pipelines/:id') @HttpCode(202)
  hook(@Param('id') id: string, @Req() req: any, @Body() body: unknown) { return this.svc.hook(id, { headers: req.headers, rawBody: req.rawBody, body }); }
}
