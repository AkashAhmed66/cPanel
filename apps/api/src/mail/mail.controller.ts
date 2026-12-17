import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../rbac/decorators';
import { MailService, aliasSchema, domainSchema, installSchema, listSchema, mailboxSchema, mailboxUpdateSchema, recipientsSchema } from './mail.service';

const parse = <T>(s: z.ZodType<T, z.ZodTypeDef, unknown>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };
const boolQuery = (v: string | undefined, what: string) => { if (v !== 'true' && v !== 'false') throw new BadRequestException(`Say whether to ${what}: ?${what.split(' ').pop()}=true or false`); return v === 'true'; };

@Controller('mail')
export class MailController {
  constructor(private mail: MailService) {}

  // ---- server ----
  @Get('status') @RequirePermission('mail:view') status() { return this.mail.status(); }
  @Get('preflight') @RequirePermission('mail:view') preflight() { return this.mail.preflight(); }
  @Post('server') @HttpCode(202) @RequirePermission('mail:manage') install(@Body() b: unknown, @Req() req: any) { return this.mail.install(req.user.id, parse(installSchema, b)); }
  @Get('server/install-log') @RequirePermission('mail:view') installLog(@Query('offset') offset = '0') { return this.mail.installLog(Math.max(0, Number.parseInt(offset, 10) || 0)); }
  @Post('server/reset') @HttpCode(200) @RequirePermission('mail:manage') async reset(@Req() req: any) { await this.mail.resetFailed(req.user.id); return { ok: true }; }
  @Post('server/:action') @HttpCode(200) @RequirePermission('mail:manage')
  lifecycle(@Param('action') action: string, @Req() req: any) { if (!['start', 'stop', 'restart'].includes(action)) throw new BadRequestException('Unknown action'); return this.mail.lifecycle(req.user.id, action as 'start' | 'stop' | 'restart'); }
  @Delete('server') @RequirePermission('mail:manage') async uninstall(@Query('deleteData') d: string | undefined, @Req() req: any) { await this.mail.uninstall(req.user.id, boolQuery(d, 'delete the mail data (deleteData)')); return { ok: true }; }
  @Get('server/logs') @RequirePermission('mail:view') @Header('Content-Type', 'text/plain; charset=utf-8')
  logs(@Query('tail') tail = '200') { const n = Number(tail); if (!Number.isInteger(n) || n < 0 || n > 5000) throw new BadRequestException('tail must be an integer between 0 and 5000'); return this.mail.serverLogs(n); }

  // ---- domains ----
  @Get('domains') @RequirePermission('mail:view') domains() { return this.mail.listDomains(); }
  @Post('domains') @RequirePermission('mail:manage') addDomain(@Body() b: unknown, @Req() req: any) { return this.mail.addDomain(req.user.id, parse(domainSchema, b)); }
  @Delete('domains/:name') @RequirePermission('mail:manage')
  async removeDomain(@Param('name') name: string, @Query('removeDns') rd: string | undefined, @Req() req: any) { await this.mail.removeDomain(req.user.id, name, rd === 'true'); return { ok: true }; }
  @Get('domains/:name/records') @RequirePermission('mail:view') records(@Param('name') name: string) { return this.mail.records(name); }
  @Post('domains/:name/publish-dns') @HttpCode(200) @RequirePermission('mail:manage') publish(@Param('name') name: string, @Req() req: any) { return this.mail.publishDns(req.user.id, name); }
  @Get('domains/:name/deliverability') @RequirePermission('mail:view') deliverability(@Param('name') name: string) { return this.mail.deliverability(name); }
  @Get('domains/:name/catch-all') @RequirePermission('mail:view') catchAll(@Param('name') name: string) { return this.mail.getCatchAll(name); }
  @Put('domains/:name/catch-all') @RequirePermission('mail:manage')
  setCatchAll(@Param('name') name: string, @Body() b: unknown, @Req() req: any) { return this.mail.setCatchAll(req.user.id, name, parse(z.object({ address: z.string().max(320).nullable() }), b).address); }

  // ---- mailboxes ----
  @Get('mailboxes') @RequirePermission('mail:view') mailboxes(@Query('domain') domain?: string) { return this.mail.listMailboxes(domain || undefined); }
  @Post('mailboxes') @RequirePermission('mail:manage') createMailbox(@Body() b: unknown, @Req() req: any) { return this.mail.createMailbox(req.user.id, parse(mailboxSchema, b)); }
  @Patch('mailboxes/:email') @RequirePermission('mail:manage') updateMailbox(@Param('email') email: string, @Body() b: unknown, @Req() req: any) { return this.mail.updateMailbox(req.user.id, email, parse(mailboxUpdateSchema, b)); }
  @Post('mailboxes/:email/reset-password') @HttpCode(200) @RequirePermission('mail:manage') resetPassword(@Param('email') email: string, @Req() req: any) { return this.mail.resetPassword(req.user.id, email); }
  @Delete('mailboxes/:email') @RequirePermission('mail:manage') async deleteMailbox(@Param('email') email: string, @Req() req: any) { await this.mail.deleteMailbox(req.user.id, email); return { ok: true }; }
  @Post('mailboxes/:email/aliases') @RequirePermission('mail:manage') addAlias(@Param('email') email: string, @Body() b: unknown, @Req() req: any) { return this.mail.addAlias(req.user.id, email, parse(aliasSchema, b)); }
  @Delete('mailboxes/:email/aliases/:alias') @RequirePermission('mail:manage') async removeAlias(@Param('email') email: string, @Param('alias') alias: string, @Req() req: any) { await this.mail.removeAlias(req.user.id, email, alias); return { ok: true }; }

  // ---- forwarders & lists ----
  @Get('lists') @RequirePermission('mail:view') lists(@Query('domain') domain?: string) { return this.mail.listLists(domain || undefined); }
  @Post('lists') @RequirePermission('mail:manage') createList(@Body() b: unknown, @Req() req: any) { return this.mail.createList(req.user.id, parse(listSchema, b)); }
  @Put('lists/:email') @RequirePermission('mail:manage') updateList(@Param('email') email: string, @Body() b: unknown, @Req() req: any) { return this.mail.updateList(req.user.id, email, parse(z.object({ recipients: recipientsSchema }), b).recipients); }
  @Delete('lists/:email') @RequirePermission('mail:manage') async deleteList(@Param('email') email: string, @Req() req: any) { await this.mail.deleteList(req.user.id, email); return { ok: true }; }

  // ---- queue ----
  @Get('queue') @RequirePermission('mail:view') queue() { return this.mail.queue(); }
  @Post('queue/:id/retry') @HttpCode(200) @RequirePermission('mail:manage') async retry(@Param('id') id: string, @Req() req: any) { await this.mail.retryQueued(req.user.id, id); return { ok: true }; }
  @Delete('queue/:id') @RequirePermission('mail:manage') async dropQueued(@Param('id') id: string, @Req() req: any) { await this.mail.deleteQueued(req.user.id, id); return { ok: true }; }

  // ---- webmail ----
  @Put('webmail') @RequirePermission('mail:manage')
  webmail(@Body() b: unknown, @Req() req: any) { return parse(z.object({ enabled: z.boolean() }), b).enabled ? this.mail.enableWebmail(req.user.id) : this.mail.disableWebmail(req.user.id); }
  @Put('webmail/domains/:id') @RequirePermission('mail:manage') webmailDomain(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.mail.setWebmailDomain(req.user.id, id, parse(z.object({ enabled: z.boolean() }), b).enabled); }
}
