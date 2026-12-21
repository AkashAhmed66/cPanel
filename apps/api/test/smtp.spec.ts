import net from 'node:net';
import tls from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { buildMessage, encodeHeader, sendMail, type SmtpConfig } from '../src/alerts/smtp';
import { makeCert } from './certs';

interface Captured { commands: string[]; mail?: { from: string; to: string[]; data: string }; authOverTls?: boolean; authUser?: string; authPass?: string }

/** A small real SMTP server: plain, STARTTLS or implicit TLS; PLAIN or LOGIN; can refuse a recipient. */
async function server(o: { mode: 'plain' | 'starttls' | 'tls'; auth?: 'PLAIN' | 'LOGIN'; offerStartTls?: boolean; rejectRcpt?: boolean; cert?: { fullchain: string; privkey: string } }) {
  const cap: Captured = { commands: [] };
  const handle = (sock: net.Socket) => {
    let secure = o.mode === 'tls'; let buf = ''; let data = false; let dataBuf = ''; let loginStep = 0; const w = (l: string) => sock.write(l + '\r\n');
    sock.on('error', () => undefined);
    w('220 test ESMTP');
    const onData = (d: Buffer) => {
      buf += d.toString(); let i: number;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) { if (line === '.') { data = false; cap.mail!.data = dataBuf; w('250 queued'); } else dataBuf += line + '\r\n'; continue; }
        if (loginStep === 1) { cap.authUser = Buffer.from(line, 'base64').toString(); loginStep = 2; w('334 UGFzc3dvcmQ6'); continue; }
        if (loginStep === 2) { cap.authPass = Buffer.from(line, 'base64').toString(); cap.authOverTls = secure; loginStep = 0; w('235 ok'); continue; }
        cap.commands.push(line.split(' ')[0].toUpperCase()); const up = line.toUpperCase();
        if (up.startsWith('EHLO')) { const caps = ['250-test', ...(o.mode === 'starttls' && !secure && o.offerStartTls !== false ? ['250-STARTTLS'] : []), ...(o.auth ? [`250-AUTH ${o.auth}`] : []), '250 8BITMIME']; caps.forEach(w); }
        else if (up === 'STARTTLS') { w('220 go'); sock.removeListener('data', onData); const t = new tls.TLSSocket(sock, { isServer: true, cert: o.cert!.fullchain, key: o.cert!.privkey }); secure = true; t.on('data', onData); t.on('error', () => undefined); (sock as any).write = t.write.bind(t); }
        else if (up.startsWith('AUTH PLAIN')) { const [, u, p] = Buffer.from(line.slice(11), 'base64').toString().split('\0'); cap.authUser = u; cap.authPass = p; cap.authOverTls = secure; w('235 ok'); }
        else if (up === 'AUTH LOGIN') { loginStep = 1; w('334 VXNlcm5hbWU6'); }
        else if (up.startsWith('MAIL FROM:')) { cap.mail = { from: line.slice(10).replace(/[<>]/g, ''), to: [], data: '' }; w('250 ok'); }
        else if (up.startsWith('RCPT TO:')) { if (o.rejectRcpt) w('550 no such user'); else { cap.mail!.to.push(line.slice(8).replace(/[<>]/g, '')); w('250 ok'); } }
        else if (up === 'DATA') { data = true; dataBuf = ''; w('354 go'); }
        else if (up === 'QUIT') { w('221 bye'); sock.end(); }
        else w('502 what');
      }
    };
    sock.on('data', onData);
  };
  const srv = o.mode === 'tls' ? tls.createServer({ cert: o.cert!.fullchain, key: o.cert!.privkey }, handle) : net.createServer(handle);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { port: (srv.address() as net.AddressInfo).port, cap, close: () => srv.close() };
}

const cfg = (port: number, over: Partial<SmtpConfig> = {}): SmtpConfig => ({ host: 'localhost', port, security: 'none', from: 'panel@example.com', to: ['ops@example.com'], ...over });
const decode = (data: string) => Buffer.from(data.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
const open: { close(): void }[] = []; afterEach(() => { for (const s of open.splice(0)) s.close(); });

describe('SMTP client', () => {
  it('sends a message to every recipient, with the text intact and non-ASCII subjects encoded', async () => {
    const s = await server({ mode: 'plain' }); open.push(s);
    await sendMail(cfg(s.port, { to: ['a@example.com', 'b@example.com'] }), { subject: 'Alert: ünïcode ✓', text: 'line one\n.dot line\nlast ✓' }, { allowPrivate: true });
    expect(s.cap.mail).toMatchObject({ from: 'panel@example.com', to: ['a@example.com', 'b@example.com'] });
    const data = s.cap.mail!.data; expect(data).toMatch(/^Subject: =\?UTF-8\?B\?/m); expect(data).toMatch(/^To: a@example.com, b@example.com$/m); expect(data).toMatch(/^Content-Type: text\/plain; charset=utf-8$/m);
    expect(decode(data)).toBe('line one\r\n.dot line\r\nlast ✓');
    expect(s.cap.commands.slice(0, 5)).toEqual(['EHLO', 'MAIL', 'RCPT', 'RCPT', 'DATA']);
  });

  it('upgrades with STARTTLS before it logs in, and checks the certificate', async () => {
    const cert = await makeCert(['localhost']); const s = await server({ mode: 'starttls', auth: 'PLAIN', cert }); open.push(s);
    await sendMail(cfg(s.port, { security: 'starttls', username: 'bot', password: 'p@ss word' }), { subject: 'x', text: 'y' }, { allowPrivate: true, ca: cert.fullchain });
    expect(s.cap).toMatchObject({ authUser: 'bot', authPass: 'p@ss word', authOverTls: true });
    expect(s.cap.commands.indexOf('STARTTLS')).toBeLessThan(s.cap.commands.indexOf('MAIL'));
    const s2 = await server({ mode: 'starttls', auth: 'PLAIN', cert }); open.push(s2);
    await expect(sendMail(cfg(s2.port, { security: 'starttls', username: 'bot', password: 'secret' }), { subject: 'x', text: 'y' }, { allowPrivate: true })).rejects.toThrow(); // self-signed and not trusted
    expect(s2.cap.authPass).toBeUndefined(); expect(s2.cap.mail).toBeUndefined();
  });

  it('works over implicit TLS with LOGIN authentication', async () => {
    const cert = await makeCert(['localhost']); const s = await server({ mode: 'tls', auth: 'LOGIN', cert }); open.push(s);
    await sendMail(cfg(s.port, { security: 'tls', username: 'bot', password: 'pw' }), { subject: 'x', text: 'hello' }, { allowPrivate: true, ca: cert.fullchain });
    expect(s.cap).toMatchObject({ authUser: 'bot', authPass: 'pw', authOverTls: true }); expect(decode(s.cap.mail!.data)).toBe('hello');
  });

  it('never sends a password or message in the clear', async () => {
    const cert = await makeCert(['localhost']); const s = await server({ mode: 'starttls', auth: 'PLAIN', offerStartTls: false, cert }); open.push(s);
    await expect(sendMail(cfg(s.port, { security: 'starttls', username: 'bot', password: 'pw' }), { subject: 'x', text: 'y' }, { allowPrivate: true })).rejects.toThrow(/does not offer STARTTLS/);
    expect(s.cap.authPass).toBeUndefined();
    await expect(sendMail(cfg(s.port, { security: 'none', username: 'bot', password: 'pw' }), { subject: 'x', text: 'y' }, { allowPrivate: true })).rejects.toThrow(/without encryption/);
  });

  it('says what the server refused', async () => {
    const s = await server({ mode: 'plain', rejectRcpt: true }); open.push(s);
    await expect(sendMail(cfg(s.port), { subject: 'x', text: 'y' }, { allowPrivate: true })).rejects.toThrow(/Recipient ops@example.com: 550 no such user/);
  });

  it('refuses addresses that could inject headers or commands, before connecting', async () => {
    for (const bad of ['a@example.com\r\nBcc: evil@example.net', 'a@example.com>\r\nRCPT TO:<x@y.zz', 'no-at-sign', 'a b@example.com', '']) {
      await expect(sendMail(cfg(1, { to: [bad] }), { subject: 'x', text: 'y' }, { allowPrivate: true })).rejects.toThrow(/Not an email address/);
      await expect(sendMail(cfg(1, { from: bad }), { subject: 'x', text: 'y' }, { allowPrivate: true })).rejects.toThrow(/Not an email address/);
    }
    await expect(sendMail(cfg(1, { host: 'a\r\nb' }), { subject: 'x', text: 'y' }, { allowPrivate: true })).rejects.toThrow(/Invalid characters/);
    const msg = buildMessage({ from: 'a@b.co', to: ['c@d.co'] }, { subject: 'one\r\nBcc: evil@x.yy', text: 't' });
    expect(msg.split('\r\n').filter((l) => /^Bcc:/i.test(l))).toEqual([]); expect(encodeHeader('plain')).toBe('plain');
  });

  it('does not connect to private addresses', async () => {
    const s = await server({ mode: 'plain' }); open.push(s);
    await expect(sendMail(cfg(s.port, { host: '127.0.0.1' }), { subject: 'x', text: 'y' })).rejects.toThrow(/private network/);
    await expect(sendMail(cfg(s.port, { host: 'localhost' }), { subject: 'x', text: 'y' })).rejects.toThrow(/private network/); // a name that resolves to loopback
    expect(s.cap.commands).toEqual([]);
  });
});
