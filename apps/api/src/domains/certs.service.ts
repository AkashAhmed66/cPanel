import { createPrivateKey, X509Certificate } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AgentRejectedError, type AcmeAccount, type AgentClient } from '@panel/shared';
import { AuditService } from '../audit/audit.service';
import { viaAgent } from '../common/agent-errors';
import type { Env } from '../config/env';
import { DnsService } from '../dns/dns.service';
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
/** A name is covered by an exact SAN, or by "*.parent" when it is exactly one label below it. */
export const covers = (names: string[], domain: string) => names.some((n) => n === domain || (n.startsWith('*.') && domain.endsWith(n.slice(1)) && !domain.slice(0, -(n.length - 1)).includes('.')));
export const coversAll = (names: string[], wanted: string[]) => wanted.every((w) => covers(names, w));

export interface IssueOptions { method?: 'http-01' | 'dns-01'; wildcard?: boolean }

@Injectable()
export class CertsService {
  private inflight = new Set<string>();
  constructor(
    @Inject(DOMAIN_REPO) private repo: DomainRepo, @Inject(AGENT) private agent: AgentClient, @Inject(SECRETS) private secrets: SecretService,
    @Inject(ENV) private env: Env, private nginx: NginxService, private dns: DnsService, private audit: AuditService,
  ) {}

  directory() { return this.env.ACME_DIRECTORY_URL ?? (this.env.ACME_STAGING === 'true' ? LE_STAGING : LE_PROD); }
  private accountKey() { return `acme.account.${Buffer.from(this.directory()).toString('base64url').slice(0, 40)}`; }
  private async account(): Promise<AcmeAccount | undefined> { const e = await this.repo.getSetting(this.accountKey()); return e ? (JSON.parse(this.secrets.decrypt(e)) as AcmeAccount) : undefined; }
  private async saveAccount(a: AcmeAccount) { await this.repo.setSetting(this.accountKey(), this.secrets.encrypt(JSON.stringify(a))); }

  /** Never includes key material. */
  view(c: CertRecord, now = Date.now(), usedBy: string[] = []) {
    return { id: c.id, domain: c.domain, names: c.names, kind: c.kind, method: c.method, issuer: c.issuer, notBefore: c.notBefore, notAfter: c.notAfter, daysLeft: Math.floor((c.notAfter.getTime() - now) / 86_400_000), autoRenew: c.autoRenew, status: c.status, lastRenewAt: c.lastRenewAt, lastRenewError: c.lastRenewError, wildcard: c.names.some((n) => n.startsWith('*.')), usedBy };
  }
  async list() {
    const domains = await this.repo.listDomains();
    return (await this.repo.listCerts()).map((c) => this.view(c, Date.now(), domains.filter((d) => d.certificateId === c.id).map((d) => d.name)));
  }
  private async get(id: string) { const c = await this.repo.getCert(id); if (!c) throw new NotFoundException('Certificate not found'); return c; }
  private async domain(id: string): Promise<DomainRecord> { const d = await this.repo.getDomain(id); if (!d) throw new NotFoundException('Domain not found'); return d; }
  private async usersOf(certId: string) { return (await this.repo.listDomains()).filter((d) => d.certificateId === certId); }

  private lock(name: string) { if (this.inflight.has(name)) throw new ConflictException('A certificate request for this domain is already running'); this.inflight.add(name); return () => this.inflight.delete(name); }

  /** Drops a certificate record nobody uses any more (a shared one stays until its last user is gone). */
  private async dropIfUnused(c: CertRecord) { if (!(await this.usersOf(c.id)).length) await this.repo.deleteCert(c.id); }

  /** Stores a certificate, hands it to nginx, and makes the domain use it. Restores the previous state if nginx rejects it. */
  private async install(actor: string | null, d: DomainRecord, kind: CertKind, method: 'http-01' | 'dns-01', fullchain: string, privkey: string, note: string) {
    const meta = parseCert(fullchain);
    await viaAgent(() => this.agent.putCert(d.name, fullchain, privkey)); // the agent verifies that key and certificate belong together
    const prevId = d.certificateId; const prev = prevId ? await this.repo.getCert(prevId) : null;
    const c = await this.repo.createCert({ domain: d.name, names: meta.names, kind, method, fullchain, privkeyEnc: this.secrets.encrypt(privkey), notBefore: meta.notBefore, notAfter: meta.notAfter, issuer: meta.issuer, autoRenew: kind !== 'custom' });
    await this.repo.updateDomain(d.id, { certificateId: c.id });
    try { await this.nginx.apply(actor, note); }
    catch (e) {
      await this.repo.updateDomain(d.id, { certificateId: prevId }); await this.repo.deleteCert(c.id);
      if (prev) await viaAgent(() => this.agent.putCert(d.name, prev.fullchain, this.secrets.decrypt(prev.privkeyEnc))).catch(() => undefined); // put the previous files back
      else await viaAgent(() => this.agent.deleteCert(d.name)).catch(() => undefined);
      throw e;
    }
    if (prev) await this.dropIfUnused(prev);
    await this.audit.record({ actorId: actor, action: `cert.${kind}.installed`, target: c.id, meta: { domain: d.name, names: meta.names, method, notAfter: meta.notAfter } });
    return c;
  }

  /** Every name must live in a zone this panel hosts, otherwise the DNS challenge cannot be answered. */
  private async assertHostedZones(names: string[]) {
    for (const n of names) {
      const base = n.replace(/^\*\./, '');
      if (!(await this.dns.hostedZoneFor(base))) throw new BadRequestException(`The DNS challenge needs ${base} to be hosted by this panel's DNS server. Add the zone under DNS, or use the HTTP challenge for non-wildcard names.`);
    }
  }

  private async issueAcme(names: string[], method: 'http-01' | 'dns-01', contact: string) {
    let account = await this.account();
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await viaAgent(() => this.agent.issueCert({ domains: names, email: this.env.ACME_EMAIL ?? contact, directoryUrl: this.directory(), account, challenge: method }));
        await this.saveAccount(res.account);
        return res;
      } catch (e) {
        // The CA no longer knows our saved account (deactivated, or a test CA that was reset): register a fresh one once.
        if (e instanceof AgentRejectedError && /accountDoesNotExist/i.test(e.message) && account && attempt === 0) { account = undefined; continue; }
        if (e instanceof AgentRejectedError) throw new BadRequestException(`The certificate authority refused the request: ${e.message}`);
        throw e;
      }
    }
  }

  async issue(actor: string, actorEmail: string, domainId: string, type: 'acme' | 'selfsigned', opts: IssueOptions = {}) {
    const d = await this.domain(domainId);
    if (d.status !== 'verified') throw new BadRequestException('Verify ownership of the domain first');
    const names = [d.name, ...d.aliases];
    const release = this.lock(d.name);
    try {
      if (type === 'selfsigned') {
        const ss = await viaAgent(() => this.agent.selfSignedCert(names, 365));
        return this.view(await this.install(actor, d, 'selfsigned', 'http-01', ss.fullchain, ss.privkey, `self-signed certificate for ${d.name}`));
      }
      if (names.some(isLocalDomain)) throw new BadRequestException('Let\'s Encrypt cannot issue certificates for local domains. Use a self-signed certificate for local testing.');
      const wildcard = !!opts.wildcard; const method = wildcard ? 'dns-01' : opts.method ?? 'http-01';
      const all = wildcard ? [...names, `*.${d.name}`] : names;
      if (method === 'dns-01') await this.assertHostedZones(all);
      const r = await this.issueAcme(all, method, actorEmail);
      return this.view(await this.install(actor, d, 'acme', method, r.fullchain, r.privkey, `Let's Encrypt certificate for ${all.join(', ')}`));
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
    return this.view(await this.install(actor, d, 'custom', 'http-01', fullchain, privkey, `custom certificate for ${d.name}`));
  }

  /** Serves an existing certificate (typically a wildcard) on another domain that it covers. */
  async use(actor: string, domainId: string, certId: string) {
    const d = await this.domain(domainId); const c = await this.get(certId);
    if (d.status !== 'verified') throw new BadRequestException('Verify ownership of the domain first');
    if (c.status !== 'active') throw new BadRequestException('That certificate was revoked');
    if (!coversAll(c.names, [d.name, ...d.aliases])) throw new BadRequestException(`That certificate does not cover ${d.name}${d.aliases.length ? ' and its alternative names' : ''} (it is valid for: ${c.names.join(', ')})`);
    if (d.certificateId === c.id) return this.view(c);
    const prevId = d.certificateId; const prev = prevId ? await this.repo.getCert(prevId) : null;
    await viaAgent(() => this.agent.putCert(d.name, c.fullchain, this.secrets.decrypt(c.privkeyEnc)));
    await this.repo.updateDomain(d.id, { certificateId: c.id });
    try { await this.nginx.apply(actor, `${d.name} now uses the certificate for ${c.names.join(', ')}`); }
    catch (e) {
      await this.repo.updateDomain(d.id, { certificateId: prevId });
      if (prev) await viaAgent(() => this.agent.putCert(d.name, prev.fullchain, this.secrets.decrypt(prev.privkeyEnc))).catch(() => undefined);
      else await viaAgent(() => this.agent.deleteCert(d.name)).catch(() => undefined);
      throw e;
    }
    if (prev) await this.dropIfUnused(prev);
    await this.audit.record({ actorId: actor, action: 'cert.shared', target: c.id, meta: { domain: d.name } });
    return this.view(c);
  }

  /** Renews in place, for every domain that serves it. Used by the scheduler (actor = null) and the "Renew now" button. */
  async renew(actor: string | null, actorEmail: string, certId: string) {
    const c = await this.get(certId);
    if (c.status !== 'active') throw new BadRequestException('This certificate was revoked');
    if (c.kind === 'custom') throw new BadRequestException('Imported certificates cannot be renewed automatically; import a new one');
    const users = await this.usersOf(c.id);
    if (!users.length) throw new BadRequestException('This certificate is not used by any domain');
    const release = this.lock(c.domain);
    try {
      let fullchain: string; let privkey: string;
      if (c.kind === 'selfsigned') { const ss = await viaAgent(() => this.agent.selfSignedCert(c.names, 365)); fullchain = ss.fullchain; privkey = ss.privkey; }
      else {
        if (c.method === 'dns-01') await this.assertHostedZones(c.names);
        const r = await this.issueAcme(c.names, c.method, actorEmail); fullchain = r.fullchain; privkey = r.privkey;
      }
      const meta = parseCert(fullchain);
      for (const u of users) await viaAgent(() => this.agent.putCert(u.name, fullchain, privkey));
      const upd = await this.repo.updateCert(c.id, { fullchain, privkeyEnc: this.secrets.encrypt(privkey), notBefore: meta.notBefore, notAfter: meta.notAfter, issuer: meta.issuer, names: meta.names, lastRenewAt: new Date(), lastRenewError: null });
      await this.nginx.apply(actor, `renewed certificate for ${c.domain}`); // reloads nginx so it serves the new certificate
      await this.audit.record({ actorId: actor, action: 'cert.renewed', target: c.id, meta: { domain: c.domain, domains: users.map((u) => u.name), notAfter: meta.notAfter } });
      return this.view(upd);
    } catch (e) {
      await this.repo.updateCert(c.id, { lastRenewAt: new Date(), lastRenewError: (e as Error).message.slice(0, 500) });
      await this.audit.record({ actorId: actor, action: 'cert.renew.failed', target: c.id, meta: { domain: c.domain, error: (e as Error).message } });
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
    const users = await this.usersOf(c.id);
    for (const d of users) await this.repo.updateDomain(d.id, { certificateId: null });
    await this.nginx.apply(actor, note); // stop serving it first, then remove the files
    for (const d of users) await viaAgent(() => this.agent.deleteCert(d.name)).catch(() => undefined);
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
