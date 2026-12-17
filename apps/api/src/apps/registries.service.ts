import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AgentRejectedError, type AgentClient, type RegistryAuth } from '@panel/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { viaAgent } from '../common/agent-errors';
import { AGENT, APP_REPO, SECRETS } from '../infra/tokens';
import type { SecretService } from '../secrets/secret.service';
import type { AppRepo, RegistryRecord } from './types';

/** "https://GHCR.io/" -> "ghcr.io"; Docker Hub aliases -> "docker.io". */
export function normalizeServer(raw: string): string {
  let s = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (['index.docker.io', 'registry-1.docker.io', 'registry.hub.docker.com'].includes(s)) s = 'docker.io';
  return s;
}
/** The registry an image reference lives on: "ghcr.io/o/app:1" -> ghcr.io, "nginx" -> docker.io. */
export function registryOfImage(image: string): string {
  const first = image.split('/')[0];
  if (image.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost')) return normalizeServer(first);
  return 'docker.io';
}

export const registrySchema = z.object({
  name: z.string().trim().min(1).max(60),
  server: z.string().trim().min(1).max(260).refine((v) => /^[a-zA-Z0-9]([a-zA-Z0-9.:/-]{0,258})$/.test(v) && !/\s/.test(v), 'invalid registry server'),
  username: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(2000),
  verify: z.boolean().default(true),
});

@Injectable()
export class RegistriesService {
  constructor(@Inject(APP_REPO) private repo: AppRepo, @Inject(SECRETS) private secrets: SecretService, @Inject(AGENT) private agent: AgentClient, private audit: AuditService) {}

  view(r: RegistryRecord) { return { id: r.id, name: r.name, server: r.server, username: r.username, createdAt: r.createdAt }; }
  async list() { return (await this.repo.listRegistries()).map((r) => this.view(r)); }

  /** Decrypted credentials, only ever sent to the host agent. */
  async auths(): Promise<RegistryAuth[]> { return (await this.repo.listRegistries()).map((r) => ({ server: r.server, username: r.username, password: this.secrets.decrypt(r.passwordEnc) })); }
  async authFor(image: string): Promise<RegistryAuth | undefined> {
    const r = await this.repo.findRegistryByServer(registryOfImage(image));
    return r ? { server: r.server, username: r.username, password: this.secrets.decrypt(r.passwordEnc) } : undefined;
  }

  private async verify(a: RegistryAuth) {
    try { await viaAgent(() => this.agent.checkRegistry(a)); }
    catch (e) { if (e instanceof AgentRejectedError) throw new BadRequestException(e.message.replaceAll(a.password, '***')); throw e; }
  }

  async create(actor: string, b: z.infer<typeof registrySchema>) {
    const server = normalizeServer(b.server);
    if (await this.repo.findRegistryByServer(server)) throw new ConflictException(`A registry for ${server} is already configured; edit or remove it first`);
    if (b.verify) await this.verify({ server, username: b.username, password: b.password });
    const r = await this.repo.createRegistry({ name: b.name, server, username: b.username, passwordEnc: this.secrets.encrypt(b.password) });
    await this.audit.record({ actorId: actor, action: 'registry.created', target: r.id, meta: { server, username: b.username, password: b.password } });
    return this.view(r);
  }
  async update(actor: string, id: string, b: { name?: string; username?: string; password?: string; verify?: boolean }) {
    const r = await this.repo.getRegistry(id); if (!r) throw new NotFoundException('Registry not found');
    const username = b.username ?? r.username; const password = b.password ?? this.secrets.decrypt(r.passwordEnc);
    if ((b.password || b.username) && b.verify !== false) await this.verify({ server: r.server, username, password });
    const u = await this.repo.updateRegistry(id, { ...(b.name ? { name: b.name } : {}), username, passwordEnc: b.password ? this.secrets.encrypt(b.password) : r.passwordEnc });
    await this.audit.record({ actorId: actor, action: 'registry.updated', target: id, meta: { server: r.server, password: b.password } });
    return this.view(u);
  }
  async remove(actor: string, id: string) {
    const r = await this.repo.getRegistry(id); if (!r) throw new NotFoundException('Registry not found');
    await this.repo.deleteRegistry(id);
    await this.audit.record({ actorId: actor, action: 'registry.deleted', target: id, meta: { server: r.server } });
  }
}
