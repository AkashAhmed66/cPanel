import { randomUUID } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { isPrivateAddress, publicOnlyLookup, UnsafeUrlError } from '../pipelines/notify';

export interface SmtpConfig { host: string; port: number; security: 'starttls' | 'tls' | 'none'; username?: string; password?: string; from: string; to: string[] }
export interface MailMessage { subject: string; text: string }
export interface SmtpOptions { timeoutMs?: number; /** tests only: allow connecting to a private address */ allowPrivate?: boolean; /** tests only: trust this CA */ ca?: string }

const NO_CRLF = /[\r\n\0]/;
const ADDRESS = /^[^\s<>@"]+@[^\s<>@"]+\.[^\s<>@"]+$/;
export class SmtpError extends Error {}

/** Header text: plain ASCII stays as is, anything else is encoded as RFC 2047 so it cannot break a header line. */
export const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);

export function buildMessage(cfg: Pick<SmtpConfig, 'from' | 'to'>, m: MailMessage, now = new Date()): string {
  const subject = m.subject.replace(/[\r\n]+/g, ' ').slice(0, 200);
  const body = Buffer.from(m.text.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  return [`From: ${cfg.from}`, `To: ${cfg.to.join(', ')}`, `Subject: ${encodeHeader(subject)}`, `Date: ${now.toUTCString()}`, `Message-ID: <${randomUUID()}@panel>`, 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', 'Auto-Submitted: auto-generated', '', body, ''].join('\r\n');
}

/** A minimal SMTP submission client: connect (TLS, or STARTTLS, or plain), authenticate if asked, send one message. Certificates are always verified. */
export async function sendMail(cfg: SmtpConfig, m: MailMessage, o: SmtpOptions = {}): Promise<void> {
  for (const a of [cfg.from, ...cfg.to]) if (NO_CRLF.test(a) || !ADDRESS.test(a)) throw new SmtpError(`Not an email address: ${a.slice(0, 60)}`);
  if (NO_CRLF.test(cfg.host) || (cfg.username && NO_CRLF.test(cfg.username)) || (cfg.password && NO_CRLF.test(cfg.password))) throw new SmtpError('Invalid characters in the connection settings');
  const lit = cfg.host.replace(/^\[|\]$/g, '');
  if (!o.allowPrivate && net.isIP(lit) && isPrivateAddress(lit)) throw new UnsafeUrlError('that address is on a private network, which notifications cannot reach');
  const timeoutMs = o.timeoutMs ?? 20_000; const lookup = o.allowPrivate ? undefined : (publicOnlyLookup as any);

  let sock: net.Socket = await new Promise((resolve, reject) => {
    const s = cfg.security === 'tls' ? tls.connect({ host: cfg.host, port: cfg.port, servername: net.isIP(lit) ? undefined : cfg.host, lookup, ca: o.ca }, () => resolve(s)) : net.connect({ host: cfg.host, port: cfg.port, lookup }, () => resolve(s));
    s.once('error', reject); s.setTimeout(timeoutMs, () => s.destroy(new Error('timed out')));
  });
  let buf = ''; let waiter: ((l: string) => void) | null = null; const lines: string[] = []; let closed: Error | null = null;
  const onData = (d: Buffer) => { buf += d.toString('utf8'); let i: number; while ((i = buf.indexOf('\r\n')) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 2); } waiter?.(''); };
  const attach = (s: net.Socket) => { s.on('data', onData); s.on('error', (e) => { closed = e; waiter?.(''); }); s.on('close', () => { closed ??= new Error('the server closed the connection'); waiter?.(''); }); };
  attach(sock);
  const nextLine = async (): Promise<string> => { while (!lines.length) { if (closed) throw new SmtpError(closed.message); await new Promise<void>((r) => { waiter = () => r(); }); waiter = null; } return lines.shift()!; };
  /** One reply: lines "250-..." continue, "250 ..." ends it. */
  const reply = async (): Promise<{ code: number; text: string[] }> => {
    const text: string[] = []; for (;;) { const l = await nextLine(); const mm = /^(\d{3})([ -])(.*)$/.exec(l); if (!mm) throw new SmtpError(`Unexpected reply: ${l.slice(0, 80)}`); text.push(mm[3]); if (mm[2] === ' ') return { code: Number(mm[1]), text }; }
  };
  const expect = async (codes: number[], what: string) => { const r = await reply(); if (!codes.includes(r.code)) throw new SmtpError(`${what}: ${r.code} ${r.text.join(' ').slice(0, 120)}`); return r; };
  const cmd = (line: string) => { sock.write(line + '\r\n'); };

  try {
    await expect([220], 'Greeting');
    cmd('EHLO panel.local'); let caps = (await expect([250], 'EHLO')).text.map((x) => x.toUpperCase());
    if (cfg.security === 'starttls') {
      if (!caps.some((c) => c.startsWith('STARTTLS'))) throw new SmtpError('The server does not offer STARTTLS; refusing to send the password or message in the clear');
      cmd('STARTTLS'); await expect([220], 'STARTTLS');
      sock.removeAllListeners('data'); sock.removeAllListeners('error'); sock.removeAllListeners('close'); buf = ''; lines.length = 0;
      sock = await new Promise((resolve, reject) => { const t = tls.connect({ socket: sock, servername: net.isIP(lit) ? undefined : cfg.host, ca: o.ca }, () => resolve(t)); t.once('error', reject); t.setTimeout(timeoutMs, () => t.destroy(new Error('timed out'))); });
      attach(sock);
      cmd('EHLO panel.local'); caps = (await expect([250], 'EHLO')).text.map((x) => x.toUpperCase());
    }
    if (cfg.username) {
      const auth = caps.find((c) => c.startsWith('AUTH')) ?? '';
      if (cfg.security === 'none') throw new SmtpError('Refusing to send a password without encryption');
      if (auth.includes('PLAIN')) { cmd('AUTH PLAIN ' + Buffer.from(`\0${cfg.username}\0${cfg.password ?? ''}`).toString('base64')); await expect([235], 'Login'); }
      else if (auth.includes('LOGIN')) { cmd('AUTH LOGIN'); await expect([334], 'Login'); cmd(Buffer.from(cfg.username).toString('base64')); await expect([334], 'Login'); cmd(Buffer.from(cfg.password ?? '').toString('base64')); await expect([235], 'Login'); }
      else throw new SmtpError('The server offers no login method this panel can use (PLAIN or LOGIN)');
    }
    cmd(`MAIL FROM:<${cfg.from}>`); await expect([250], 'Sender');
    for (const t of cfg.to) { cmd(`RCPT TO:<${t}>`); await expect([250, 251], `Recipient ${t}`); }
    cmd('DATA'); await expect([354], 'DATA');
    sock.write(buildMessage(cfg, m).replace(/^\./gm, '..') + '\r\n.\r\n'); await expect([250], 'Message');
    cmd('QUIT');
  } finally { sock.destroy(); }
}
