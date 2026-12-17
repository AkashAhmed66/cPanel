export type DomainStatus = 'pending' | 'verified';
export type CertKind = 'acme' | 'selfsigned' | 'custom';

export interface DomainOptions {
  websocket?: boolean; gzip?: boolean; hsts?: boolean; rateLimit?: boolean;
  clientMaxBodyMb?: number; // 1..1024
  cacheStatic?: boolean; // cache css/js/images from the app for 7 days
  headers?: { name: string; value: string }[]; // extra response headers
  redirectTo?: string; redirectCode?: 301 | 302; // answer with a redirect instead of proxying
}
export interface DomainRecord {
  id: string; name: string; status: DomainStatus; verifyToken: string; verifiedAt: Date | null;
  appId: string | null; forceHttps: boolean; options: DomainOptions;
  customSnippet: string | null; customApproved: boolean; certificateId: string | null; createdAt: Date;
  aliases: string[]; isPanel: boolean; isWebmail: boolean;
}
export interface CertRecord {
  id: string; domain: string; names: string[]; kind: CertKind; method: 'http-01' | 'dns-01'; fullchain: string; privkeyEnc: string;
  notBefore: Date; notAfter: Date; issuer: string; autoRenew: boolean; status: 'active' | 'revoked';
  lastRenewAt: Date | null; lastRenewError: string | null; createdAt: Date;
}
export interface NginxVersionRecord {
  id: string; number: number; files: Record<string, string>; status: 'applied' | 'failed';
  note: string; error: string | null; actorId: string | null; createdAt: Date;
}

export interface DomainRepo {
  listDomains(): Promise<DomainRecord[]>;
  getDomain(id: string): Promise<DomainRecord | null>;
  findDomainByName(name: string): Promise<DomainRecord | null>;
  createDomain(d: { name: string; verifyToken: string; status: DomainStatus }): Promise<DomainRecord>;
  updateDomain(id: string, patch: Partial<Omit<DomainRecord, 'id'>>): Promise<DomainRecord>;
  deleteDomain(id: string): Promise<void>;
  clearAppDomains(appId: string): Promise<void>;

  listCerts(): Promise<CertRecord[]>;
  getCert(id: string): Promise<CertRecord | null>;
  createCert(c: Omit<CertRecord, 'id' | 'createdAt' | 'lastRenewAt' | 'lastRenewError' | 'status'> & { status?: 'active' | 'revoked' }): Promise<CertRecord>;
  updateCert(id: string, patch: Partial<Omit<CertRecord, 'id'>>): Promise<CertRecord>;
  deleteCert(id: string): Promise<void>;

  listVersions(): Promise<NginxVersionRecord[]>;
  getVersion(id: string): Promise<NginxVersionRecord | null>;
  createVersion(v: Omit<NginxVersionRecord, 'id' | 'number' | 'createdAt'>): Promise<NginxVersionRecord>;
  updateVersion(id: string, patch: Partial<Omit<NginxVersionRecord, 'id'>>): Promise<NginxVersionRecord>;

  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, valueEnc: string): Promise<void>;
}
