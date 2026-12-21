import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Query, Req, Header, PayloadTooLargeException } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../rbac/decorators';
import { AppsService, createSchema, updateSchema } from './apps.service';
import { DeployService } from './deploy.service';
import type { DeploymentRecord } from './types';

const parse = <T>(s: z.ZodType<T, z.ZodTypeDef, unknown>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };
const feedQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), app: z.string().uuid().optional(), status: z.enum(['queued', 'building', 'starting', 'live', 'failed', 'superseded']).optional(), before: z.string().max(80).optional() }).strict();
export const MAX_UPLOAD = 256 * 1024 * 1024;

/** The list/detail view never includes env values (they live encrypted in the snapshot). */
const depView = (d: DeploymentRecord) => { const { snapshot, log, ...r } = d; return { ...r, logLength: log.length, envKeys: Object.keys(snapshot.env) }; };

function looksLikeArchive(b: Buffer) {
  if (b.length < 4) return false;
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4) return true; // zip
  if (b[0] === 0x1f && b[1] === 0x8b) return true; // gzip
  return b.length > 262 && b.subarray(257, 262).toString() === 'ustar'; // tar
}

async function readBody(req: any): Promise<Buffer> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > MAX_UPLOAD) throw new PayloadTooLargeException(`Upload exceeds ${MAX_UPLOAD / 1024 / 1024} MB`);
  const chunks: Buffer[] = []; let n = 0;
  for await (const c of req as AsyncIterable<Buffer>) { n += c.length; if (n > MAX_UPLOAD) throw new PayloadTooLargeException(`Upload exceeds ${MAX_UPLOAD / 1024 / 1024} MB`); chunks.push(c); }
  return Buffer.concat(chunks);
}

@Controller()
export class AppsController {
  constructor(private apps: AppsService, private deploys: DeployService) {}

  @Get('projects') @RequirePermission('apps:view') projects() { return this.apps.listProjects(); }
  @Post('projects') @RequirePermission('apps:manage') project(@Body() b: unknown, @Req() req: any) { const x = parse(z.object({ name: z.string().trim().min(1).max(60), description: z.string().max(300).optional() }), b); return this.apps.createProject(req.user.id, x.name, x.description); }

  @Get('apps') @RequirePermission('apps:view') list() { return this.apps.list(); }
  @Post('apps') @RequirePermission('apps:manage') create(@Body() b: unknown, @Req() req: any) { return this.apps.create(req.user.id, parse(createSchema, b)); }
  @Get('apps/:id') @RequirePermission('apps:view') one(@Param('id') id: string) { return this.apps.detail(id); }
  @Patch('apps/:id') @RequirePermission('apps:manage') update(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.apps.update(req.user.id, id, parse(updateSchema, b)); }
  @Delete('apps/:id') @RequirePermission('apps:manage') async remove(@Param('id') id: string, @Query('volumes') volumes: string | undefined, @Req() req: any) { await this.apps.remove(req.user.id, id, volumes === 'true'); return { ok: true }; }

  @Post('apps/validate-compose') @HttpCode(200) @RequirePermission('apps:manage')
  validateCompose(@Body() b: unknown) { const x = parse(z.object({ compose: z.string().min(1).max(256 * 1024), env: z.record(z.string()).optional() }), b); return this.apps.previewCompose(x.compose, x.env); }
  @Get('apps/:id/compose') @RequirePermission('apps:manage') compose(@Param('id') id: string, @Req() req: any) { return this.apps.composeText(req.user.id, id); }
  @Get('apps/:id/services') @RequirePermission('apps:view') services(@Param('id') id: string) { return this.apps.services(id); }

  @Get('apps/:id/env') @RequirePermission('apps:view') env(@Param('id') id: string) { return this.apps.listEnv(id); }
  @Put('apps/:id/env') @RequirePermission('apps:manage') async setEnv(@Param('id') id: string, @Body() b: unknown, @Req() req: any) {
    const x = parse(z.object({ key: z.string(), value: z.string(), secret: z.boolean().default(true) }), b);
    await this.apps.setEnv(req.user.id, id, x.key, x.value, x.secret); return { ok: true };
  }
  @Delete('apps/:id/env/:key') @RequirePermission('apps:manage') async delEnv(@Param('id') id: string, @Param('key') key: string, @Req() req: any) { await this.apps.deleteEnv(req.user.id, id, key); return { ok: true }; }

  @Post('apps/:id/deploy') @HttpCode(202) @RequirePermission('apps:deploy')
  async deploy(@Param('id') id: string, @Req() req: any) { return depView(await this.deploys.deploy(req.user.id, id)); }
  @Post('apps/:id/deploy/upload') @HttpCode(202) @RequirePermission('apps:deploy')
  async upload(@Param('id') id: string, @Req() req: any) {
    const body = await readBody(req);
    if (!looksLikeArchive(body)) throw new BadRequestException('Upload a .zip, .tar or .tar.gz file');
    return depView(await this.deploys.deploy(req.user.id, id, body));
  }
  @Post('apps/:id/rollback') @HttpCode(202) @RequirePermission('apps:deploy')
  async rollback(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return depView(await this.deploys.rollback(req.user.id, id, parse(z.object({ deploymentId: z.string() }), b).deploymentId)); }

  @Post('apps/:id/start') @HttpCode(200) @RequirePermission('apps:deploy') start(@Param('id') id: string, @Req() req: any) { return this.apps.lifecycle(req.user.id, id, 'start'); }
  @Post('apps/:id/stop') @HttpCode(200) @RequirePermission('apps:deploy') stop(@Param('id') id: string, @Req() req: any) { return this.apps.lifecycle(req.user.id, id, 'stop'); }
  @Post('apps/:id/restart') @HttpCode(200) @RequirePermission('apps:deploy') restart(@Param('id') id: string, @Req() req: any) { return this.apps.lifecycle(req.user.id, id, 'restart'); }

  /** Every deployment of every application, newest first (the per-application list is under apps/:id/deployments). */
  @Get('deployments') @RequirePermission('apps:view') feed(@Query() q: Record<string, unknown>) {
    const r = feedQuery.safeParse(q); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    return this.apps.deploymentFeed({ limit: r.data.limit, appId: r.data.app, status: r.data.status, before: r.data.before });
  }
  @Get('git') @RequirePermission('apps:view') git() { return this.apps.gitRepositories(); }
  @Get('apps/:id/deployments') @RequirePermission('apps:view') async deployments(@Param('id') id: string) { await this.apps.get(id); return (await this.apps.repo.listDeployments(id)).map(depView); }
  @Get('deployments/:id') @RequirePermission('apps:view')
  async deployment(@Param('id') id: string, @Query('offset') offset = '0') {
    const d = await this.apps.repo.getDeployment(id); if (!d) throw new NotFoundException('Deployment not found');
    const o = Math.max(0, Number.parseInt(offset, 10) || 0);
    return { ...depView(d), log: d.log.slice(o), logOffset: o };
  }
  @Get('apps/:id/logs') @RequirePermission('apps:view') @Header('Content-Type', 'text/plain; charset=utf-8')
  logs(@Param('id') id: string, @Query('tail') tail = '200', @Query('service') service?: string) {
    const n = Number(tail); if (!Number.isInteger(n) || n < 0 || n > 5000) throw new BadRequestException('tail must be an integer between 0 and 5000');
    return this.apps.logs(id, n, service);
  }
}
