import { BadRequestException, Controller, Get, Inject, Query } from '@nestjs/common';
import { rangeToMs, type AgentClient, type MetricsStore } from '@panel/shared';
import { viaAgent } from '../common/agent-errors';
import { AGENT, METRICS_STORE } from '../infra/tokens';
import { RequirePermission } from '../rbac/decorators';

@Controller('server')
export class ServerController {
  constructor(@Inject(AGENT) private agent: AgentClient, @Inject(METRICS_STORE) private store: MetricsStore) {}
  @Get('metrics') @RequirePermission('server:view') metrics() { return viaAgent(() => this.agent.metrics()); }
  @Get('metrics/history') @RequirePermission('server:view')
  history(@Query('range') range = '1h') {
    const ms = rangeToMs(range);
    if (ms === null) throw new BadRequestException('range must be one of 1h, 24h, 7d');
    return this.store.since(Date.now() - ms);
  }
}
