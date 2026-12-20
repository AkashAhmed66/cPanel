import { BadRequestException, Body, Controller, Get, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Public, SessionOnly } from '../rbac/decorators';
import { AuthService } from './auth.service';
import { SESSION_TTL_SEC, SessionStore } from './session.store';

const parse = <T>(s: z.ZodType<T>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };
const setCookie = (res: Response, sid: string) => res.cookie('sid', sid, { httpOnly: true, sameSite: 'lax', secure: (process.env.COOKIE_SECURE ?? String(process.env.NODE_ENV === 'production')) === 'true', maxAge: SESSION_TTL_SEC * 1000, path: '/' });

@Controller('auth') @SessionOnly()
export class AuthController {
  constructor(private auth: AuthService, private sessions: SessionStore) {}

  @Public() @Post('login')
  async login(@Body() body: unknown, @Req() req: any, @Res({ passthrough: true }) res: Response) {
    const b = parse(z.object({ email: z.string().email(), password: z.string().min(1), totp: z.string().optional() }), body);
    const { sid, user } = await this.auth.login(b.email, b.password, b.totp, req.ip ?? 'unknown');
    setCookie(res, sid);
    return { id: user.id, email: user.email, role: user.role };
  }
  @Post('logout')
  async logout(@Req() req: any, @Res({ passthrough: true }) res: Response) { await this.sessions.destroy(req.sid); res.clearCookie('sid'); return { ok: true }; }
  @Get('me') me(@Req() req: any) { return req.user; }
  @Post('password')
  async password(@Body() body: unknown, @Req() req: any, @Res({ passthrough: true }) res: Response) {
    const b = parse(z.object({ oldPassword: z.string(), newPassword: z.string() }), body);
    setCookie(res, await this.auth.changePassword(req.user.id, b.oldPassword, b.newPassword)); return { ok: true };
  }
  @Post('2fa/setup') setup(@Req() req: any) { return this.auth.setup2fa(req.user.id); }
  @Post('2fa/enable') async enable(@Body() body: unknown, @Req() req: any) { const b = parse(z.object({ code: z.string() }), body); return { recoveryCodes: await this.auth.enable2fa(req.user.id, b.code) }; }
  @Post('2fa/disable') async disable(@Body() body: unknown, @Req() req: any) { const b = parse(z.object({ password: z.string() }), body); await this.auth.disable2fa(req.user.id, b.password); return { ok: true }; }
}
