import { promises as dns } from 'node:dns';
import net from 'node:net';

export class UnsafeUrlError extends Error {}

/** True for loopback, private, link-local, carrier-grade NAT, multicast and cloud-metadata addresses (IPv4 and IPv6). */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v === '::1' || v === '::') return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapped) return isPrivateAddress(mapped[1]);
  return v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff');
}

/**
 * Notifications are sent by the panel, from inside its network. Refuse targets that would let a pipeline author reach services only the
 * panel can see (the API itself, databases, the host's metadata endpoint). The name is resolved and every address checked.
 */
export async function guardPublicUrl(raw: string): Promise<void> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new UnsafeUrlError('not a valid URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new UnsafeUrlError('only http and https are allowed');
  if (u.username || u.password) throw new UnsafeUrlError('credentials in the URL are not allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => { throw new UnsafeUrlError(`${host} does not resolve`); })).map((a) => a.address);
  if (!addrs.length) throw new UnsafeUrlError(`${host} does not resolve`);
  for (const a of addrs) if (isPrivateAddress(a)) throw new UnsafeUrlError('that address is on a private network, which notifications cannot reach');
}

/** POSTs JSON without following redirects (a redirect could point at an address the guard would have refused). */
export async function postJson(url: string, body: unknown): Promise<number> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'panel-pipelines' }, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  return res.status;
}
