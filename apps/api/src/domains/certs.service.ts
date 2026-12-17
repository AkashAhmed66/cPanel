import { createPrivateKey, X509Certificate } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AgentRejectedError, type AcmeAccount, type AgentClient } from '@panel/shared';
import { AuditService } from '../audit/audit.service';
import { viaAgent } from '../common/agent-errors';
import type { Env } from '../config/env';
import { AGENT, DOMAIN_REPO, ENV, SECRETS } from '../infra/tokens';
import type { SecretService } from '../secrets/secret.service';
import { isLocalDomain } from './nginx.template';
import { NginxService } from './nginx.service';
import type { CertKind, CertRecord, DomainRecord, DomainRepo } from './types';

const LE_PROD = 'https://acme-v02.api.letsencrypt.org/directory';
const LE_STAGING = 'https://acme-staging-v02.api.letsencrypt.org/directory';

export interface ParsedCert { names: string[]; notBefore: Date; notAfter: Date; issuer: string }
/** Reads public metadata only; throws if the PEM is not a certificate. */
export function parseCert(pem: string): ParsedCert {
  const x = new X509Certificate(pem);
  const names = (x.subjectAltName ?? '').split(/,\s*/).filter((s) => s.startsWith('DNS:')).map((s) => s.slice(4).toLowerCase());
  const cn = /CN=([^\n,]+)/.exec(x.subject)?.[1]?.toLowerCase();
  return { names: names.length ? names : cn ? [cn] : [], notBefore: new Date(x.validFrom), notAfter: new Date(x.validTo), issuer: /(?:O|CN)=([^\n,]+)/.exec(x.issuer)?.[1] ?? x.issuer };
}
const covers = (names: string[], domain: string) => names.some((n) => n === domain || (n.startsWith('*.') && domain.endsWith(n.slice(1)) && !domain.slice(0, -n.length + 1).includes('.')));

@Injectable()
export class CertsService {
  private inflight = new Set<string>();
  constructor(
    @Inject(DOMAIN_REPO) private repo: DomainRepo, @Inject(AGENT) private agent: AgentClient, @Inject(SECRETS) private secrets: SecretService,
    @Inject(ENV) private env: Env, private nginx: NginxService, private audit: AuditService,
  ) {}

  directory() { return this.env.ACME_DIRECTORY_URL ?? (this.env.ACME_STAGING === 'true' ? LE_STAGING : LE_PROD); }
  private accountKey() { return `acme.account.${Buffer.from(this.directory()).toString('base64url').slice(0, 40)}`; }
  private async account(): Promise<AcmeAccount | undefined> { const e = await this.repo.getSetting(this.accountKey()); return e ? (JSON.parse(this.secrets.decrypt(e)) as AcmeAccount) : undefined; }
  private async saveAccount(a: AcmeAccount) { await this.repo.setSetting(this.accountKey(), this.secrets.encrypt(JSON.stringify(a))); }

  /** Never includes key material. */
  view(c: CertRecord, now = Date.now()) {
    return { id: c.id, domain: c.domain, names: c.names, kind: c.kind, issuer: c.issuer, notBefore: c.notBefore, notAfter: c.notAfter, daysLeft: Math.floor((c.notAfter.getTime() - now) / 86_400_000), autoRenew: c.autoRenew, status: c.status, lastRenewAt: c.lastRenewAt, lastRenewError: c.lastRenewError };
  }
  async list() { return (await this.repo.listCerts()).map((c) => this.view(c)); }
  private async get(id: string) { const c = await this.repo.getCert(id); if (!c) throw new NotFoundException('Certificate not found'); return c; }
  private async domain(id: string): Promise<DomainRecord> { const d = await this.repo.getDomain(id); if (!d) throw new NotFoundException('Domain not found'); return d; }

  private lock(name: string) { if (this.inflight.has(name)) throw new ConflictException('A certificate request for this domain is already running'); this.inflight.add(name); return () => this.inflight.delete(name); }

  /** Stores a certificate, hands it to nginx, and makes the domain use it. Restores the previous state if nginx rejects it. */
  private async install(actor: string | null, d: DomainRecord, kind: CertKind, fullchain: string, privkey: string, note: string) {
    const meta = parseCert(fullchain);
    await viaAgent(() => this.agent.putCert(d.name, fullchain, privkey)); // the agent verifies that key and certificate belong together
    const prevId = d.certificateId; const prev = prevId ? await this.repo.getCert(prevId) : null;
    const c = await this.repo.createCert({ domain: d.name, names: meta.names, kind, fullchain, privkeyEnc: this.secrets.encrypt(privkey), notBefore: meta.notBefore, notAfter: meta.notAfter, issuer: meta.issuer, autoRenew: kind !== 'custom' });
    await this.repo.updateDomain(d.id, { certificateId: c.id });
    try { await this.nginx.apply(actor, note); }
    catch (e) {
      await this.repo.updateDomain(d.id, { certificateId: prevId }); await this.repo.deleteCert(c.id);
      if (prev) { // put the previous files back so nginx and the database agree
        await viaAgent(() => this.agent.putCert(d.name, prev.fullchain, this.secrets.decrypt(prev.privkeyEnc))).catch(() => undefined);
      } else await viaAgent(() => this.agent.deleteCert(d.name)).catch(() => undefined);
      throw e;
    }
    if (prev) await this.repo.deleteCert(prev.id);
    await this.audit.record({ actorId: actor, action: `cert.${kind}.installed`, target: c.id, meta: { domain: d.name, notAfter: meta.notAfter } });
    return c;
  }

  private async issueAcme(d: DomainRecord, contact: string) {
    const account = await this.account();
    let res;
    try { res = await viaAgent(() => this.agent.issueCert({ domains: [d.name], email: this.env.ACME_EMAIL ?? contact, directoryUrl: this.directory(), account })); }
    catch (e) { if (e instanceof AgentRejectedError) throw new BadRequestException(`The certificate authority refused the request: ${e.message}`); throw e; }
    await this.saveAccount(res.account);
    return res;
  }

  async issue(actor: string, actorEmail: string, domainId: string, type: 'acme' | 'selfsigned') {
    const d = await this.domain(domainId);
    if (d.status !== 'verified') throw new BadRequestException('Verify ownership of the domain first');
    const release = this.lock(d.name);
    try {
      if (type === 'selfsigned') {
        const ss = await viaAgent(() => this.agent.selfSignedCert([d.name], 365));
        return this.view(await this.install(actor, d, 'selfsigned', ss.fullchain, ss.privkey, `self-signed certificate for ${d.name}`));
      }
      if (isLocalDomain(d.name)) throw new BadRequestException('Let\'s Encrypt cannot issue certificates for local domains. Use a self-signed certificate for local testing.');
      const r = await this.issueAcme(d, actorEmail);
      return this.view(await this.install(actor, d, 'acme', r.fullchain, r.privkey, `Let's Encrypt certificate for ${d.name}`));
    } finally { release(); }
  }

  async importCustom(actor: string, domainId: string, fullchain: string, privkey: string) {
    const d = await this.domain(domainId);
    if (d.status !== 'verified') throw new BadRequestException('Verify ownership of the domain first');
    let meta: ParsedCert;
    try {
      meta = parseCert(fullchain);
      if (!new X509Certificate(fullchain).checkPrivateKey(createPrivateKey(privkey))) throw new Error('mismatch');
    } catch { throw new BadRequestException('The certificate and private key are not valid PEM, or the key does not belong to the certificate'); }
    if (!covers(meta.names, d.name)) throw new BadRequestException(`The certificate does not cover ${d.name} (it is valid for: ${meta.names.join(', ') || 'no names'})`);
    if (meta.notAfter.getTime() < Date.now()) throw new BadRequestException('The certificate has already expired');
    return this.view(await this.install(actor, d, 'custom', fullchain, privkey, `custom certificate for ${d.name}`));
  }

  /** Renews in place. Used by the scheduler (actor = null) and the "Renew now" button. */
  async renew(actor: string | null, actorEmail: string, certId: string) {
    const c = await this.get(certId);
    if (c.status !== 'active') throw new BadRequestException('This certificate was revoked');
    if (c.kind === 'custom') throw new BadRequestException('Imported certificates cannot be renewed automatically; import a new one');
    const d = (await this.repo.listDomains()).find((x) => x.certificateId === c.id);
    if (!d) throw new BadRequestException('This certificate is not used by any domain');
    const release = this.lock(d.name);
    try {
      let fullchain: string; let privkey: string;
      if (c.kind === 'selfsigned') { const ss = await viaAgent(() => this.agent.selfSignedCert([d.name], 365)); fullchain = ss.fullchain; privkey = ss.privkey; }
      else { const r = await this.issueAcme(d, actorEmail); fullchain = r.fullchain; privkey = r.privkey; }
      const meta = parseCert(fullchain);
      await viaAgent(() => this.agent.putCert(d.name, fullchain, privkey));
      const u = await this.repo.updateCert(c.id, { fullchain, privkeyEnc: this.secrets.encrypt(privkey), notBefore: meta.notBefore, notAfter: meta.notAfter, issuer: meta.issuer, names: meta.names, lastRenewAt: new Date(), lastRenewError: null });
      await this.nginx.apply(actor, `renewed certificate for ${d.name}`); // reloads nginx so it serves the new certificate
      await this.audit.record({ actorId: actor, action: 'cert.renewed', target: c.id, meta: { domain: d.name, notAfter: meta.notAfter } });
      return this.view(u);
    } catch (e) {
      await this.repo.updateCert(c.id, { lastRenewAt: new Date(), lastRenewError: (e as Error).message.slice(0, 500) });
      await this.audit.record({ actorId: actor, action: 'cert.renew.failed', target: c.id, meta: { domain: d.name, error: (e as Error).message } });
      throw e;
    } finally { release(); }
  }

  async setAutoRenew(actor: string, id: string, autoRenew: boolean) {
    const c = await this.get(id);
    if (c.kind === 'custom') throw new BadRequestException('Imported certificates are not renewed automatically');
    const u = await this.repo.updateCert(id, { autoRenew });
    await this.audit.record({ actorId: actor, action: 'cert.autorenew', target: id, meta: { autoRenew } });
    return this.view(u);
  }

  private async detach(c: CertRecord, actor: string, note: string) {
    for (const d of await this.repo.listDomains()) if (d.certificateId === c.id) await this.repo.updateDomain(d.id, { certificateId: null });
    await this.nginx.apply(actor, note); // stop serving it first, then remove the files
    await viaAgent(() => this.agent.deleteCert(c.domain)).catch(() => undefined);
  }

  async revoke(actor: string, id: string) {
    const c = await this.get(id);
    if (c.kind !== 'acme') throw new BadRequestException('Only Let\'s Encrypt certificates can be revoked');
    const account = await this.account(); if (!account) throw new BadRequestException('The ACME account for this certificate is not available');
    try { await viaAgent(() => this.agent.revokeCert({ fullchain: c.fullchain, directoryUrl: this.directory(), account })); }
    catch (e) { if (e instanceof AgentRejectedError) throw new BadRequestException(`The certificate authority refused: ${e.message}`); throw e; }
    await this.repo.updateCert(id, { status: 'revoked', autoRenew: false });
    await this.detach(c, actor, `revoked certificate for ${c.domain}`);
    await this.audit.record({ actorId: actor, action: 'cert.revoked', target: id, meta: { domain: c.domain } });
  }

  async remove(actor: string, id: string) {
    const c = await this.get(id);
    await this.detach(c, actor, `removed certificate for ${c.domain}`);
    await this.repo.deleteCert(id);
    await this.audit.record({ actorId: actor, action: 'cert.deleted', target: id, meta: { domain: c.domain } });
  }
}
