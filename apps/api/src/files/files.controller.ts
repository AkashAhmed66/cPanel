import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { AgentRejectedError, type AgentClient } from '@panel/shared';
import type { Response } from 'express';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { viaAgent } from '../common/agent-errors';
import { AGENT, APP_REPO, DB_REPO } from '../infra/tokens';
import type { AppRepo } from '../apps/types';
import type { DbRepo } from '../databases/types';

const VOL = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const MAX_EDIT = 2 * 1024 * 1024;
const MAX_UPLOAD = 512 * 1024 * 1024;
const parse = <T>(s: z.ZodType<T, z.ZodTypeDef, unknown>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };
const path = z.string().max(1024);
const isDb = (vol: string) => vol.startsWith('panel-db-');

/**
 * The file manager. What it may touch is decided twice: here (an application's files need `apps:manage`, a database's need
 * `databases:manage`, and a database's files are read-only) and in the agent (only application and database volumes exist for it at all).
 * File contents are never written to the audit log, only what was done to which path.
 */
@Controller('files')
export class FilesController {
  constructor(@Inject(AGENT) private agent: AgentClient, @Inject(APP_REPO) private apps: AppRepo, @Inject(DB_REPO) private dbs: DbRepo, private audit: AuditService) {}

  private can(req: any, vol: string) { return req.user.permissions.includes(isDb(vol) ? 'databases:manage' : 'apps:manage'); }
  private async gate(req: any, vol: string, write = false) {
    if (!VOL.test(vol)) throw new BadRequestException('Invalid volume');
    if (!this.can(req, vol)) { await this.audit.record({ actorId: req.user.id, action: 'permission.denied', target: `files ${vol}`, meta: { permission: isDb(vol) ? 'databases:manage' : 'apps:manage' } }); throw new ForbiddenException('Insufficient permissions'); }
    if (write && isDb(vol)) throw new ForbiddenException('Database files are read-only here: change data with the database tools, not the files underneath a running engine');
  }
  private async act<T>(fn: () => Promise<T>): Promise<T> {
    try { return await viaAgent(fn); } catch (e) { if (e instanceof AgentRejectedError) throw new BadRequestException(e.message); throw e; }
  }
  private log(req: any, action: string, vol: string, meta: Record<string, unknown> = {}) { return this.audit.record({ actorId: req.user.id, action: `files.${action}`, target: vol, meta }); }

  /** The storage this user may browse: application volumes, and database volumes (read-only), each with the name of what owns it. */
  @Get('volumes')
  async volumes(@Req() req: any) {
    const perms: string[] = req.user.permissions;
    if (!perms.includes('apps:manage') && !perms.includes('databases:manage')) throw new ForbiddenException('Insufficient permissions');
    const all = await viaAgent(() => this.agent.volumes());
    const apps = new Map((await this.apps.listApps()).map((a) => [a.slug, a.name]));
    const out = [];
    for (const v of all) {
      if ((v.kind !== 'application' && v.kind !== 'database') || !this.can(req, v.name)) continue;
      const ownerName = v.kind === 'application' ? apps.get(v.owner ?? '') ?? null : (await this.dbs.findBySlug(v.owner ?? ''))?.name ?? null;
      out.push({ name: v.name, kind: v.kind, owner: v.owner ?? null, ownerName, access: v.access, size: v.size, usedBy: v.usedBy });
    }
    return out;
  }

  @Get(':vol/list') async list(@Param('vol') vol: string, @Query('path') p = '', @Req() req: any) { await this.gate(req, vol); return this.act(() => this.agent.fileList(vol, p)); }
  @Get(':vol/search') async search(@Param('vol') vol: string, @Query('path') p = '', @Query('q') q = '', @Req() req: any) { await this.gate(req, vol); return this.act(() => this.agent.fileSearch(vol, p, q)); }
  @Get(':vol/read')
  async read(@Param('vol') vol: string, @Query('path') p = '', @Req() req: any) {
    await this.gate(req, vol); const r = await this.act(() => this.agent.fileRead(vol, p));
    await this.log(req, 'read', vol, { path: p }); return r;
  }

  @Put(':vol/content')
  async save(@Param('vol') vol: string, @Body() b: unknown, @Req() req: any) {
    await this.gate(req, vol, true);
    const { path: p, content } = parse(z.object({ path: path.min(1), content: z.string() }), b);
    const bytes = Buffer.from(content, 'utf8');
    if (bytes.length > MAX_EDIT) throw new BadRequestException('Files over 2 MB cannot be edited here; upload a replacement instead');
    const i = p.lastIndexOf('/');
    await this.act(() => this.agent.fileWrite(vol, i < 0 ? '' : p.slice(0, i), p.slice(i + 1), bytes, bytes.length, true));
    await this.log(req, 'edit', vol, { path: p, bytes: bytes.length }); return { ok: true, bytes: bytes.length };
  }

  /** Raw upload: the body is the file. The length must be declared, and is capped. */
  @Post(':vol/upload') @HttpCode(201)
  async upload(@Param('vol') vol: string, @Query('dir') dir = '', @Query('name') name = '', @Query('overwrite') overwrite = 'false', @Req() req: any) {
    await this.gate(req, vol, true);
    const size = Number(req.headers['content-length']);
    if (!Number.isInteger(size) || size < 0) throw new BadRequestException('Send the file with a Content-Length');
    if (size > MAX_UPLOAD) throw new BadRequestException('Files over 512 MB cannot be uploaded here');
    await this.act(() => this.agent.fileWrite(vol, dir, name, req as NodeJS.ReadableStream, size, overwrite === 'true'));
    await this.log(req, 'upload', vol, { path: `${dir}/${name}`.replace(/^\//, ''), bytes: size }); return { ok: true };
  }

  @Post(':vol/mkdir') @HttpCode(200)
  async mkdir(@Param('vol') vol: string, @Body() b: unknown, @Req() req: any) { await this.gate(req, vol, true); const { path: p } = parse(z.object({ path: path.min(1) }), b); await this.act(() => this.agent.fileMkdir(vol, p)); await this.log(req, 'mkdir', vol, { path: p }); return { ok: true }; }
  @Post(':vol/move') @HttpCode(200)
  async move(@Param('vol') vol: string, @Body() b: unknown, @Req() req: any) { await this.gate(req, vol, true); const { from, to } = parse(z.object({ from: path.min(1), to: path.min(1) }), b); await this.act(() => this.agent.fileMove(vol, from, to)); await this.log(req, 'move', vol, { from, to }); return { ok: true }; }
  @Post(':vol/copy') @HttpCode(200)
  async copy(@Param('vol') vol: string, @Body() b: unknown, @Req() req: any) { await this.gate(req, vol, true); const { from, to } = parse(z.object({ from: path.min(1), to: path.min(1) }), b); await this.act(() => this.agent.fileCopy(vol, from, to)); await this.log(req, 'copy', vol, { from, to }); return { ok: true }; }
  @Post(':vol/extract') @HttpCode(200)
  async extract(@Param('vol') vol: string, @Body() b: unknown, @Req() req: any) { await this.gate(req, vol, true); const { path: p, dest } = parse(z.object({ path: path.min(1), dest: path }), b); await this.act(() => this.agent.fileExtract(vol, p, dest)); await this.log(req, 'extract', vol, { path: p, dest }); return { ok: true }; }
  @Delete(':vol')
  async remove(@Param('vol') vol: string, @Query('path') p = '', @Req() req: any) { await this.gate(req, vol, true); if (!p.replace(/\//g, '')) throw new BadRequestException('Choose a file or folder to delete'); await this.act(() => this.agent.fileDelete(vol, p)); await this.log(req, 'delete', vol, { path: p }); return { ok: true }; }

  @Get(':vol/download')
  async download(@Param('vol') vol: string, @Query('path') p = '', @Req() req: any, @Res() res: Response) {
    await this.gate(req, vol);
    const r = await this.act(() => this.agent.fileDownload(vol, p));
    await this.log(req, 'download', vol, { path: p });
    res.status(200);
    for (const h of ['content-type', 'content-disposition', 'content-length', 'x-content-type-options']) { const v = r.headers.get(h); if (v) res.setHeader(h, v); }
    if (!r.body) { res.end(); return; }
    Readable.fromWeb(r.body as any).on('error', () => res.destroy()).pipe(res);
  }
}
