import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../rbac/decorators';
import { RegistriesService, registrySchema } from './registries.service';

const parse = <T>(s: z.ZodType<T, z.ZodTypeDef, unknown>, v: unknown): T => { const r = s.safeParse(v); if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); return r.data; };

/** Registry credentials are administrative: settings:manage for every operation, and passwords are never returned. */
@Controller('registries')
export class RegistriesController {
  constructor(private regs: RegistriesService) {}
  @Get() @RequirePermission('settings:manage') list() { return this.regs.list(); }
  @Post() @RequirePermission('settings:manage') create(@Body() b: unknown, @Req() req: any) { return this.regs.create(req.user.id, parse(registrySchema, b)); }
  @Patch(':id') @RequirePermission('settings:manage') update(@Param('id') id: string, @Body() b: unknown, @Req() req: any) {
    return this.regs.update(req.user.id, id, parse(z.object({ name: z.string().trim().min(1).max(60).optional(), username: z.string().trim().min(1).max(200).optional(), password: z.string().min(1).max(2000).optional(), verify: z.boolean().optional() }), b));
  }
  @Delete(':id') @RequirePermission('settings:manage') async remove(@Param('id') id: string, @Req() req: any) { await this.regs.remove(req.user.id, id); return { ok: true }; }
}
