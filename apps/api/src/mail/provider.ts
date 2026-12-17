/**
 * The mail server as the panel sees it. Everything mail-specific lives behind this interface, so the panel's services and
 * tests never touch the server's own API; `StalwartProvider` is the real implementation.
 */
export interface DnsRecordSpec { name: string; type: 'A' | 'AAAA' | 'MX' | 'TXT' | 'SRV' | 'CNAME'; ttl: number; content: string; purpose: 'mx' | 'host' | 'spf' | 'dkim' | 'dmarc' | 'autoconfig' | 'srv' }

export interface MailboxInfo { id: string; name: string; domainId: string; email: string; quotaBytes: number | null; usedBytes: number; suspended: boolean; aliases: string[] }
export interface ListInfo { id: string; name: string; domainId: string; email: string; recipients: string[] }
export interface QueueItem { id: string; from: string; recipients: { address: string; status: string }[]; size: number; nextRetry: string | null; createdAt: string | null }

export interface MailProvider {
  /** Makes the server write its log to the container's output, which is where the panel (and `docker logs`) reads it. Takes effect on the next start. */
  enableConsoleLogs(): Promise<void>;
  /** Resolves once the server answers its management API. */
  ping(): Promise<void>;
  addDomain(name: string): Promise<{ id: string }>;
  removeDomain(id: string): Promise<void>;
  /** DNS records the domain needs, derived from the server's *current* keys (never cached or guessed). */
  dnsRecords(domainId: string, domain: string, hostname: string): Promise<DnsRecordSpec[]>;
  getCatchAll(domainId: string): Promise<string | null>;
  setCatchAll(domainId: string, address: string | null): Promise<void>;

  listMailboxes(domainId?: string): Promise<MailboxInfo[]>;
  createMailbox(i: { name: string; domainId: string; password: string; quotaBytes: number | null }): Promise<MailboxInfo>;
  setPassword(id: string, password: string): Promise<void>;
  setQuota(id: string, quotaBytes: number | null): Promise<void>;
  setSuspended(id: string, suspended: boolean): Promise<void>;
  deleteMailbox(id: string): Promise<void>;
  addAlias(mailboxId: string, name: string, domainId: string): Promise<void>;
  removeAlias(mailboxId: string, name: string, domainId: string): Promise<void>;

  listLists(domainId?: string): Promise<ListInfo[]>;
  createList(i: { name: string; domainId: string; recipients: string[] }): Promise<ListInfo>;
  setListRecipients(id: string, recipients: string[]): Promise<void>;
  deleteList(id: string): Promise<void>;

  listQueue(): Promise<QueueItem[]>;
  retryQueued(id: string): Promise<void>;
  deleteQueued(id: string): Promise<void>;
}

/** First-run setup of a fresh server. Returns the permanent administrator credentials the server generated. */
export interface MailBootstrapper { bootstrap(i: { hostname: string; defaultDomain: string }): Promise<{ username: string; secret: string }> }

/** Used by the panel to create a provider once the server's credentials are known. */
export type ProviderFactory = (baseUrl: string, username: string, secret: string) => MailProvider & MailBootstrapper;
