export interface DomainView {
  id: string; name: string; status: 'pending' | 'verified'; appId: string | null; appName: string | null; appPort: number | null;
  aliases: string[]; isPanel: boolean; isWebmail?: boolean; hostedZone: string | null;
  forceHttps: boolean; options: { websocket?: boolean; gzip?: boolean; hsts?: boolean; rateLimit?: boolean; clientMaxBodyMb?: number; cacheStatic?: boolean; headers?: { name: string; value: string }[]; redirectTo?: string; redirectCode?: 301 | 302 };
  hasSnippet: boolean; snippetApproved: boolean; createdAt: string; local: boolean;
  certificate: { id: string; kind: 'acme' | 'selfsigned' | 'custom'; method: 'http-01' | 'dns-01'; names: string[]; issuer: string; notAfter: string; daysLeft: number; status: string; autoRenew: boolean } | null;
  verification: { type: 'TXT'; name: string; value: string } | null;
  dns: { type: 'A'; name: string; value: string | null };
}
export interface CertView {
  id: string; domain: string; names: string[]; kind: 'acme' | 'selfsigned' | 'custom'; issuer: string; notBefore: string; notAfter: string;
  daysLeft: number; autoRenew: boolean; status: 'active' | 'revoked'; lastRenewAt: string | null; lastRenewError: string | null;
  method: 'http-01' | 'dns-01'; wildcard: boolean; usedBy: string[];
}
export interface NginxVersion { id: string; number: number; status: 'applied' | 'failed'; note: string; error: string | null; createdAt: string; fileCount: number }
export interface DomainHealth { reachable: boolean; status: number; ms: number; ok: boolean }

export const CERT_LABEL = { acme: "Let's Encrypt", selfsigned: 'Self-signed', custom: 'Custom' } as const;
/** green > 30 days, amber 8-30, red 7 or less / expired. */
export const expiryTone = (days: number) => (days > 30 ? 'text-ok' : days > 7 ? 'text-warn' : 'text-bad');
export const expiryText = (days: number) => (days < 0 ? `expired ${-days} day${days === -1 ? '' : 's'} ago` : days === 0 ? 'expires today' : `${days} day${days === 1 ? '' : 's'} left`);
export const domainTone = (d: Pick<DomainView, 'status' | 'appId' | 'certificate'>) => (d.status === 'pending' ? 'bg-warn' : !d.appId ? 'bg-mute' : d.certificate ? 'bg-ok' : 'bg-warn');
