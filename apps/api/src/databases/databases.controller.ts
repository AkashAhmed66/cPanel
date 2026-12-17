import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { Readable } from 'node:stream';
import type { Response } from 'express';
import { z } from 'zod';
import { RequirePermission } from '../rbac/decorators';
import { DatabasesService, createSchema, updateSchema, userSchema, NAME_RE } from './databases.service';

const parse = <T>(s: z.ZodType<T, z.ZodTypeDef, unknown>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };

@Controller()
export class DatabasesController {
  constructor(private dbs: DatabasesService) {}

  /** Called by nginx (auth_request) before it lets a request through to an admin tool. */
  @Get('tools/auth') @RequirePermission('databases:manage') toolAuth() { return { ok: true }; }

  @Get('databases/engines') @RequirePermission('databases:view') engines() { return this.dbs.engines(); }
  @Get('databases') @RequirePermission('databases:view') list() { return this.dbs.list(); }
  @Post('databases') @HttpCode(202) @RequirePermission('databases:manage') create(@Body() b: unknown, @Req() req: any) { return this.dbs.create(req.user.id, parse(createSchema, b)); }
  @Get('databases/:id') @RequirePermission('databases:view') one(@Param('id') id: string) { return this.dbs.detail(id); }
  @Patch('databases/:id') @HttpCode(202) @RequirePermission('databases:manage') update(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.dbs.update(req.user.id, id, parse(updateSchema, b)); }
  @Delete('databases/:id') @RequirePermission('databases:manage')
  async remove(@Param('id') id: string, @Query('deleteData') deleteData: string | undefined, @Req() req: any) {
    if (deleteData !== 'true' && deleteData !== 'false') throw new BadRequestException('Say whether to delete the data: ?deleteData=true or false');
    await this.dbs.remove(req.user.id, id, deleteData === 'true'); return { ok: true };
  }

  @Put('databases/:id/tools/adminer') @RequirePermission('databases:manage') adminer(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.dbs.setAdminer(req.user.id, id, parse(z.object({ enabled: z.boolean() }), b).enabled); }

  @Post('databases/:id/start') @HttpCode(200) @RequirePermission('databases:manage') start(@Param('id') id: string, @Req() req: any) { return this.dbs.lifecycle(req.user.id, id, 'start'); }
  @Post('databases/:id/stop') @HttpCode(200) @RequirePermission('databases:manage') stop(@Param('id') id: string, @Req() req: any) { return this.dbs.lifecycle(req.user.id, id, 'stop'); }
  @Post('databases/:id/restart') @HttpCode(200) @RequirePermission('databases:manage') restart(@Param('id') id: string, @Req() req: any) { return this.dbs.lifecycle(req.user.id, id, 'restart'); }

  @Get('databases/:id/log') @RequirePermission('databases:view') log(@Param('id') id: string, @Query('offset') offset = '0') { return this.dbs.logOf(id, Math.max(0, Number.parseInt(offset, 10) || 0)); }
  @Get('databases/:id/stats') @RequirePermission('databases:view') stats(@Param('id') id: string) { return this.dbs.stats(id); }
  @Get('databases/:id/logs') @RequirePermission('databases:view') @Header('Content-Type', 'text/plain; charset=utf-8')
  logs(@Param('id') id: string, @Query('tail') tail = '200') {
    const n = Number(tail); if (!Number.isInteger(n) || n < 0 || n > 5000) throw new BadRequestException('tail must be an integer between 0 and 5000');
    return this.dbs.logs(id, n);
  }
  /** Contains the password, so it needs manage rights and is audited. */
  @Get('databases/:id/connection') @RequirePermission('databases:manage') connection(@Param('id') id: string, @Query('user') user: string | undefined, @Req() req: any) { return this.dbs.connection(req.user.id, id, user); }

  @Get('databases/:id/users') @RequirePermission('databases:view') users(@Param('id') id: string) { return this.dbs.listUsers(id); }
  @Post('databases/:id/users') @HttpCode(201) @RequirePermission('databases:manage') createUser(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.dbs.createUser(req.user.id, id, parse(userSchema, b)); }
  @Delete('databases/:id/users/:name') @RequirePermission('databases:manage') async delUser(@Param('id') id: string, @Param('name') name: string, @Req() req: any) { await this.dbs.deleteUser(req.user.id, id, name); return { ok: true }; }
  @Get('databases/:id/databases') @RequirePermission('databases:view') databases(@Param('id') id: string) { return this.dbs.listDatabases(id); }
  @Post('databases/:id/databases') @HttpCode(201) @RequirePermission('databases:manage') createDb(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.dbs.createDatabase(req.user.id, id, parse(z.object({ name: z.string().regex(NAME_RE) }), b).name); }
  @Delete('databases/:id/databases/:name') @RequirePermission('databases:manage') async dropDb(@Param('id') id: string, @Param('name') name: string, @Req() req: any) { await this.dbs.dropDatabase(req.user.id, id, name); return { ok: true }; }

  @Get('databases/:id/backups') @RequirePermission('databases:view') backups(@Param('id') id: string) { return this.dbs.backups(id); }
  @Post('databases/:id/backups') @HttpCode(202) @RequirePermission('databases:manage') backup(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.dbs.backup(req.user.id, id, parse(z.object({ note: z.string().max(200).optional() }), b ?? {}).note); }
  @Post('databases/:id/backups/:bid/restore') @HttpCode(202) @RequirePermission('databases:manage')
  restore(@Param('id') id: string, @Param('bid') bid: string, @Body() b: unknown, @Req() req: any) { parse(z.object({ confirm: z.literal(true) }), b ?? {}); return this.dbs.restore(req.user.id, id, bid); }
  @Get('databases/:id/backups/:bid/download') @RequirePermission('databases:manage')
  async download(@Param('id') id: string, @Param('bid') bid: string, @Req() req: any, @Res() res: Response) {
    const { file, response } = await this.dbs.downloadBackup(req.user.id, id, bid);
    res.setHeader('Content-Type', 'application/gzip'); res.setHeader('Content-Disposition', `attachment; filename="${file}"`);
    const len = response.headers.get('content-length'); if (len) res.setHeader('Content-Length', len);
    Readable.fromWeb(response.body as any).on('error', () => res.destroy()).pipe(res);
  }
  @Delete('databases/:id/backups/:bid') @RequirePermission('databases:manage') async delBackup(@Param('id') id: string, @Param('bid') bid: string, @Req() req: any) { await this.dbs.deleteBackup(req.user.id, id, bid); return { ok: true }; }

  @Get('databases/:id/links') @RequirePermission('databases:view') links(@Param('id') id: string) { return this.dbs.links(id); }
  @Post('databases/:id/links') @HttpCode(201) @RequirePermission('databases:manage') link(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.dbs.link(req.user.id, id, parse(z.object({ appId: z.string(), envName: z.string().max(128).optional() }), b)); }
  @Delete('databases/:id/links/:appId') @RequirePermission('databases:manage') async unlink(@Param('id') id: string, @Param('appId') appId: string, @Req() req: any) { await this.dbs.unlink(req.user.id, id, appId); return { ok: true }; }
}
