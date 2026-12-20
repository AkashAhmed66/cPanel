import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { RequirePermission, SessionOnly } from '../rbac/decorators';
import { TokensService, createSchema } from './tokens.service';

/** Tokens are managed with a signed-in session only: a token can never create, list or revoke tokens. */
@Controller('tokens') @SessionOnly()
export class TokensController {
  constructor(private svc: TokensService) {}
  @Get() mine(@Req() req: any) { return this.svc.list(req.user.id); }
  @Post() @HttpCode(201) create(@Body() b: unknown, @Req() req: any) {
    const r = createSchema.safeParse(b); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    return this.svc.create(req.user.id, req.user.permissions, r.data);
  }
  @Get('all') @RequirePermission('users:view') all() { return this.svc.listAll(); }
  @Delete(':id') async revoke(@Param('id') id: string, @Req() req: any) { await this.svc.revoke(req.user, id); return { ok: true }; }
}
