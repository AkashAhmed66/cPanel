export type MailServerStatus = 'installing' | 'running' | 'stopped' | 'failed';
export interface MailServerRecord {
  id: string; status: MailServerStatus; version: string; hostname: string; containerName: string; volumeEtc: string; volumeData: string;
  adminUser: string | null; adminSecretEnc: string | null; bootstrapSecretEnc: string;
  webmailEnabled: boolean; webmailContainer: string | null; lastError: string | null; log: string; createdAt: Date; updatedAt: Date;
}
export interface MailDomainRecord { id: string; name: string; providerId: string; dnsPublished: boolean; createdAt: Date }
export const MAX_MAIL_LOG = 100_000;

export interface MailRepo {
  getServer(): Promise<MailServerRecord | null>;
  createServer(d: Pick<MailServerRecord, 'version' | 'hostname' | 'containerName' | 'volumeEtc' | 'volumeData' | 'bootstrapSecretEnc'>): Promise<MailServerRecord>;
  updateServer(patch: Partial<Omit<MailServerRecord, 'id'>>): Promise<MailServerRecord>;
  appendLog(text: string): Promise<void>;
  deleteServer(): Promise<void>;
  listDomains(): Promise<MailDomainRecord[]>;
  getDomain(name: string): Promise<MailDomainRecord | null>;
  createDomain(d: Pick<MailDomainRecord, 'name' | 'providerId'>): Promise<MailDomainRecord>;
  updateDomain(name: string, patch: Partial<Pick<MailDomainRecord, 'dnsPublished'>>): Promise<MailDomainRecord>;
  deleteDomain(name: string): Promise<void>;
}
