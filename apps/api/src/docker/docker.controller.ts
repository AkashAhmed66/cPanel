import { BadRequestException, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Header } from '@nestjs/common';
import { isContainerRef, type AgentClient, type ContainerAction } from '@panel/shared';
import { AuditService } from '../audit/audit.service';
import { viaAgent } from '../common/agent-errors';
import { AGENT } from '../infra/tokens';
import { RequirePermission } from '../rbac/decorators';

const ACTIONS: ContainerAction[] = ['start', 'stop', 'restart'];
const ref = (id: string) => { if (!isContainerRef(id)) throw new BadRequestException('Invalid container reference'); return id; };

@Controller('docker/containers')
export class DockerController {
  constructor(@Inject(AGENT) private agent: AgentClient, private audit: AuditService) {}
  @Get() @RequirePermission('docker:view') list() { return viaAgent(() => this.agent.containers()); }
  @Get(':id') @RequirePermission('docker:view') one(@Param('id') id: string) { return viaAgent(() => this.agent.container(ref(id))); }
  @Get(':id/stats') @RequirePermission('docker:view') stats(@Param('id') id: string) { return viaAgent(() => this.agent.stats(ref(id))); }
  @Get(':id/logs') @RequirePermission('docker:view') @Header('Content-Type', 'text/plain; charset=utf-8')
  logs(@Param('id') id: string, @Query('tail') tail = '100') {
    const n = Number(tail);
    if (!Number.isInteger(n) || n < 0 || n > 5000) throw new BadRequestException('tail must be an integer between 0 and 5000');
    return viaAgent(() => this.agent.logs(ref(id), n));
  }
  @Post(':id/:action') @HttpCode(200) @RequirePermission('docker:manage')
  async act(@Param('id') id: string, @Param('action') action: string, @Req() req: any) {
    if (!ACTIONS.includes(action as ContainerAction)) throw new BadRequestException('Unsupported action');
    await viaAgent(() => this.agent.containerAction(ref(id), action as ContainerAction));
    await this.audit.record({ actorId: req.user.id, action: `docker.container.${action}`, target: id });
    return { ok: true };
  }
}
