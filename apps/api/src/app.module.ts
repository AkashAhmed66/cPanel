import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuditService } from './audit/audit.service';
import { AuthController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { OriginGuard } from './auth/origin.guard';
import { AuthService } from './auth/auth.service';
import { RateLimiter } from './auth/rate-limit.service';
import { SessionStore } from './auth/session.store';
import { TotpService } from './auth/totp.service';
import { HealthController } from './health.controller';
import { InfraModule } from './infra/infra.module';
import { PermissionsGuard } from './rbac/permissions.guard';
import { ServerController } from './server/server.controller';
import { DockerController } from './docker/docker.controller';
import { UsersController } from './users/users.controller';
import { UsersService } from './users/users.service';
import { AppsController } from './apps/apps.controller';
import { AppsService } from './apps/apps.service';
import { RegistriesController } from './apps/registries.controller';
import { RegistriesService } from './apps/registries.service';
import { DeployService } from './apps/deploy.service';
import { DatabasesController } from './databases/databases.controller';
import { DatabasesService } from './databases/databases.service';
import { MailController } from './mail/mail.controller';
import { MailService } from './mail/mail.service';
import { PipelinesController } from './pipelines/pipelines.controller';
import { PipelinesService } from './pipelines/pipelines.service';
import { RunnerService } from './pipelines/runner.service';
import { DockerAdminController } from './docker/admin.controller';
import { FilesController } from './files/files.controller';
import { TerminalController } from './terminal/terminal.controller';
import { TerminalService } from './terminal/terminal.service';
import { TokensController } from './tokens/tokens.controller';
import { TokensService } from './tokens/tokens.service';
import { BackupsController } from './backups/backups.controller';
import { BackupService } from './backups/backups.service';
import { AuditController } from './audit/audit.controller';
import { AlertsController } from './alerts/alerts.controller';
import { AlertsService } from './alerts/alerts.service';
import { FactsCollector } from './alerts/facts';
import { WebhooksController } from './webhooks/webhooks.controller';
import { WebhooksService } from './webhooks/webhooks.service';
import { UpdatesController } from './updates/updates.controller';
import { UpdatesService } from './updates/updates.service';
import { DefinitionRegistry } from './services/registry';
import { DnsController } from './dns/dns.controller';
import { DnsService } from './dns/dns.service';
import { DomainsController } from './domains/domains.controller';
import { DomainsService } from './domains/domains.service';
import { CertsService } from './domains/certs.service';
import { NginxService } from './domains/nginx.service';
import { RenewalService } from './domains/renewal.service';
import { Public } from './rbac/decorators';

@Module({
  imports: [InfraModule],
  controllers: [HealthController, AuthController, UsersController, ServerController, DockerController, AppsController, RegistriesController, DomainsController, DnsController, DatabasesController, MailController, PipelinesController, DockerAdminController, FilesController, TerminalController, TokensController, BackupsController, UpdatesController, AuditController, WebhooksController, AlertsController],
  providers: [AuditService, SessionStore, RateLimiter, TotpService, AuthService, UsersService, AppsService, DeployService, RegistriesService, DomainsService, DnsService, DatabasesService, MailService, PipelinesService, RunnerService, TerminalService, TokensService, BackupService, UpdatesService, WebhooksService, AlertsService, FactsCollector, DefinitionRegistry, CertsService, NginxService, RenewalService,
    { provide: APP_GUARD, useClass: OriginGuard }, { provide: APP_GUARD, useClass: AuthGuard }, { provide: APP_GUARD, useClass: PermissionsGuard }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // API responses are data for the panel's own pages: never sniffed into another type, never cached by a browser or a shared proxy
    consumer.apply((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'no-store'); next(); }).forRoutes('*');
  }
}
void Public;
