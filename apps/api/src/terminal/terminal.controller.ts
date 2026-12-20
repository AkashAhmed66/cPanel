import { BadRequestException, Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission, SessionOnly } from '../rbac/decorators';
import { TerminalService } from './terminal.service';

const schema = z.object({ container: z.string().min(1).max(200), password: z.string().min(1).max(500), code: z.string().max(20).optional() });

@Controller('terminal') @SessionOnly()
export class TerminalController {
  constructor(private svc: TerminalService) {}
  @Get('containers') @RequirePermission('terminal:use') containers() { return this.svc.eligible(); }

  /** Opens a terminal ticket. Needs the terminal permission and the user's password (and authenticator code, if they use one) again. */
  @Post('tickets') @HttpCode(200) @RequirePermission('terminal:use')
  ticket(@Body() b: unknown, @Req() req: any) {
    const r = schema.safeParse(b); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    return this.svc.openTicket(req.user.id, req.ip, r.data);
  }
}
