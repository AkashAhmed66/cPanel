import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Put, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../rbac/decorators';
import { UsersService } from './users.service';

const parse = <T>(s: z.ZodType<T>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };

@Controller()
export class UsersController {
  constructor(private users: UsersService) {}
  @Get('users') @RequirePermission('users:view') list() { return this.users.list(); }
  @Post('users') @RequirePermission('users:manage') create(@Body() b: unknown, @Req() req: any) { return this.users.create(req.user.id, parse(z.object({ email: z.string().email(), password: z.string(), role: z.string() }), b)); }
  @Patch('users/:id') @RequirePermission('users:manage') update(@Param('id') id: string, @Body() b: unknown, @Req() req: any) { return this.users.update(req.user.id, id, parse(z.object({ role: z.string().optional(), disabled: z.boolean().optional() }), b)); }
  @Delete('users/:id') @RequirePermission('users:manage') async remove(@Param('id') id: string, @Req() req: any) { await this.users.remove(req.user.id, id); return { ok: true }; }
  @Get('roles') @RequirePermission('users:view') roles() { return this.users.listRoles(); }
  @Put('roles/:name') @RequirePermission('roles:manage') async setRole(@Param('name') n: string, @Body() b: unknown, @Req() req: any) { await this.users.setRole(req.user.id, n, parse(z.object({ permissions: z.array(z.string()) }), b).permissions); return { ok: true }; }
}
