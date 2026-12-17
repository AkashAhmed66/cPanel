import { promises as dns } from 'node:dns';
import * as net from 'node:net';

/** Network checks behind the deliverability report. Injectable so tests never touch the internet. */
export interface MailProbes {
  /** Connects to host:port, greets with `ehlo` (it must be a name the server accepts: it silently ignores clients that greet with an invalid one) and reports whether STARTTLS is offered. */
  smtp(host: string, port: number, ehlo: string): Promise<{ ok: boolean; banner: string; starttls: boolean; error?: string }>;
  /** Can this machine open outbound connections on port 25? Many hosting providers block it. */
  egress25(): Promise<{ ok: boolean; error?: string }>;
  ptr(ip: string): Promise<string[]>;
  /** DNS block lists that list the address. */
  dnsbl(ip: string): Promise<string[]>;
}

export const DNSBLS = ['zen.spamhaus.org', 'bl.spamcop.net', 'b.barracudacentral.org'];

function smtpDialog(host: string, port: number, ehlo: string, timeoutMs: number): Promise<{ ok: boolean; banner: string; starttls: boolean; error?: string }> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port }); let buf = ''; let sentEhlo = false; let banner = '';
    const done = (r: { ok: boolean; banner: string; starttls: boolean; error?: string }) => { s.destroy(); resolve(r); };
    s.setTimeout(timeoutMs, () => done({ ok: false, banner, starttls: false, error: 'timed out' }));
    s.on('error', (e) => done({ ok: false, banner, starttls: false, error: e.message }));
    s.on('data', (d) => {
      buf += d.toString('utf8');
      if (!sentEhlo && /^220[ -].*\r?\n/m.test(buf) && /^220 .*\r?\n/m.test(buf)) { banner = buf.split(/\r?\n/)[0]; sentEhlo = true; buf = ''; s.write(`EHLO ${ehlo}\r\n`); return; }
      if (sentEhlo && /^250 .*\r?\n/m.test(buf)) { s.write('QUIT\r\n'); done({ ok: true, banner, starttls: /^250[- ]STARTTLS/im.test(buf) }); }
    });
  });
}

export function makeMailProbes(): MailProbes {
  return {
    smtp: (h, p, e) => smtpDialog(h, p, e, 8000),
    async egress25() {
      const r = await smtpDialog('gmail-smtp-in.l.google.com', 25, 'example.com', 8000);
      return r.ok || r.banner ? { ok: true } : { ok: false, error: r.error ?? 'no greeting' };
    },
    async ptr(ip) { try { return await dns.reverse(ip); } catch { return []; } },
    async dnsbl(ip) {
      if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return [];
      const rev = ip.split('.').reverse().join('.'); const hits: string[] = [];
      await Promise.all(DNSBLS.map(async (z) => { try { const a = await dns.resolve4(`${rev}.${z}`); if (a.some((x) => x.startsWith('127.0.0.'))) hits.push(z); } catch { /* not listed */ } }));
      return hits;
    },
  };
}
