import { lookup as dnsLookup, promises as dns, type LookupOptions } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export class UnsafeUrlError extends Error {}

/** True for loopback, private, link-local, carrier-grade NAT, multicast and cloud-metadata addresses (IPv4 and IPv6). */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const h = expandV6(ip);
  if (!h) return true; // not an address we understand: refuse
  const v4 = (a: number, b: number) => `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  if (h.slice(0, 5).every((x) => x === 0) && (h[5] === 0xffff || h[5] === 0)) return isPrivateAddress(v4(h[6], h[7])); // IPv4-mapped (::ffff:a.b.c.d, however written) and the old IPv4-compatible form
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) return isPrivateAddress(v4(h[6], h[7])); // NAT64
  if (h[0] === 0x2002) return isPrivateAddress(v4(h[1], h[2])); // 6to4 embeds an IPv4 address
  return h.every((x) => x === 0) || (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) || (h[0] & 0xfe00) === 0xfc00 || (h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xff00) === 0xff00;
}

/** Eight 16-bit groups of an IPv6 address, handling `::` and a trailing dotted IPv4; null when it is not valid. */
function expandV6(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/%.*$/, '');
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) { const o = dotted[1].split('.').map(Number); if (o.some((x) => x > 255)) return null; s = s.slice(0, -dotted[1].length) + ((o[0] << 8) | o[1]).toString(16) + ':' + ((o[2] << 8) | o[3]).toString(16); }
  const parts = s.split('::'); if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':') : [], tail = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const fill = parts.length === 2 ? 8 - head.length - tail.length : 0; if (fill < 0 || (parts.length === 1 && head.length !== 8)) return null;
  const all = [...head, ...Array(fill).fill('0'), ...tail]; if (all.length !== 8 || all.some((x) => !/^[0-9a-f]{1,4}$/.test(x))) return null;
  return all.map((x) => parseInt(x, 16));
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

/** A DNS lookup that refuses private addresses at connection time, so a name cannot pass the earlier check and then resolve somewhere else (DNS rebinding). */
export function publicOnlyLookup(host: string, opts: LookupOptions, cb: (err: Error | null, address?: any, family?: number) => void) {
  dnsLookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return cb(err);
    const list = addrs as { address: string; family: number }[];
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) return cb(new UnsafeUrlError('that address is on a private network, which notifications cannot reach'));
    if ((opts as { all?: boolean }).all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}

/** POSTs JSON. Redirects are never followed, and the connection itself refuses private addresses. */
export function postRaw(url: string, raw: string, headers: Record<string, string>, timeoutMs = 10_000): Promise<{ status: number; ms: number }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lit = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(lit) && isPrivateAddress(lit)) return reject(new UnsafeUrlError('that address is on a private network, which notifications cannot reach')); // literals skip DNS, so check them here
    const payload = Buffer.from(raw);
    const t0 = Date.now();
    const req = (u.protocol === 'https:' ? https : http).request(u, {
      method: 'POST', timeout: timeoutMs, lookup: publicOnlyLookup as any,
      headers: { ...headers, 'content-length': String(payload.length) },
    }, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode ?? 0, ms: Date.now() - t0 })); });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end(payload);
  });
}

/** Notifications from pipelines: JSON, no redirects, public addresses only (checked again when the connection is made). */
export function postJson(url: string, body: unknown): Promise<number> {
  return postRaw(url, JSON.stringify(body), { 'content-type': 'application/json', 'user-agent': 'panel-pipelines' }).then((r) => r.status);
}
