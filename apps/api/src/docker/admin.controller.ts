import { BadRequestException, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import type { AgentClient } from '@panel/shared';
import { AuditService } from '../audit/audit.service';
import { viaAgent } from '../common/agent-errors';
import { AGENT } from '../infra/tokens';
import { RequirePermission } from '../rbac/decorators';
import { AgentRejectedError } from '@panel/shared';

const VOL = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const IMG = /^(sha256:)?[a-f0-9]{12,64}$/;
const NET = /^[a-f0-9]{12,64}$/;

/** What is on the Docker host: images, volumes, networks. Removal is refused for anything the panel depends on (the agent decides). */
@Controller('docker')
export class DockerAdminController {
  constructor(@Inject(AGENT) private agent: AgentClient, private audit: AuditService) {}

  /** The agent's refusals carry a reason the user should see (409 in use / protected). */
  private async guarded<T>(fn: () => Promise<T>): Promise<T> {
    try { return await viaAgent(fn); } catch (e) { if (e instanceof AgentRejectedError) throw new BadRequestException(e.message); throw e; }
  }

  @Get('images') @RequirePermission('docker:view') images() { return viaAgent(() => this.agent.images()); }
  @Get('volumes') @RequirePermission('docker:view') volumes() { return viaAgent(() => this.agent.volumes()); }
  @Get('networks') @RequirePermission('docker:view') networks() { return viaAgent(() => this.agent.networks()); }
  @Get('containers/:id/top') @RequirePermission('docker:view') top(@Param('id') id: string) { return viaAgent(() => this.agent.top(id)); }

  @Delete('images/:id') @RequirePermission('docker:manage')
  async removeImage(@Param('id') id: string, @Req() req: any) {
    if (!IMG.test(id)) throw new BadRequestException('Invalid image id');
    await this.guarded(() => this.agent.removeImage(id));
    await this.audit.record({ actorId: req.user.id, action: 'docker.image.removed', target: id }); return { ok: true };
  }
  @Post('images/prune') @HttpCode(200) @RequirePermission('docker:manage')
  async prune(@Req() req: any) {
    const r = await this.guarded(() => this.agent.pruneImages());
    await this.audit.record({ actorId: req.user.id, action: 'docker.images.pruned', meta: r }); return r;
  }
  @Delete('volumes/:name') @RequirePermission('docker:manage')
  async removeVolume(@Param('name') name: string, @Req() req: any) {
    if (!VOL.test(name)) throw new BadRequestException('Invalid volume name');
    await this.guarded(() => this.agent.removeUnusedVolume(name));
    await this.audit.record({ actorId: req.user.id, action: 'docker.volume.removed', target: name }); return { ok: true };
  }
  @Delete('networks/:id') @RequirePermission('docker:manage')
  async removeNetwork(@Param('id') id: string, @Req() req: any) {
    if (!NET.test(id)) throw new BadRequestException('Invalid network id');
    await this.guarded(() => this.agent.removeNetworkById(id));
    await this.audit.record({ actorId: req.user.id, action: 'docker.network.removed', target: id }); return { ok: true };
  }
}
