import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgentClient, AgentNotFoundError, AgentRejectedError, AgentUnavailableError } from './agent-client';

let srv: Server; let base: string; const seen: { url?: string; auth?: string; method?: string }[] = [];
beforeAll(async () => {
  srv = createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization, method: req.method });
    if (req.url === '/v1/containers' && req.method === 'GET') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify([{ id: 'a', name: 'web', image: 'nginx', state: 'running', status: 'Up', created: 1, ports: [] }])); }
    if (req.url === '/v1/containers/ghost/stop') { res.statusCode = 404; return res.end('{"error":"not found"}'); }
    if (req.url === '/v1/containers/web/start') { res.statusCode = 204; return res.end(); }
    if (req.url === '/v1/containers/web/logs?tail=10') return res.end('l1\nl2\n');
    if (req.url === '/v1/nginx/sites' && req.method === 'PUT') { let b = ''; req.on('data', (c) => (b += c)); return req.on('end', () => { if (b.includes('INVALID')) { res.statusCode = 422; return res.end('{"error":"nginx rejected the configuration","output":"emerg: unknown directive"}'); } res.setHeader('content-type', 'application/json'); res.end('{"ok":true,"output":"syntax is ok"}'); }); }
    if (req.url === '/v1/nginx/logs?kind=access&tail=3&domain=a.example.com') return res.end('GET / 200\n');
    if (req.url === '/v1/acme/issue') { res.setHeader('content-type', 'application/json'); return res.end('{"fullchain":"F","privkey":"K","account":{"email":"a@b.co","keyPem":"P","registration":"{}"}}'); }
    if (req.url === '/v1/networks/attach') { res.statusCode = 204; return res.end(); }
    if (req.url === '/v1/db/db-blog/op') { let b = ''; req.on('data', (c) => (b += c)); return req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ items: [JSON.parse(b).op] })); }); }
    if (req.url === '/v1/db/db-blog/backup') { res.setHeader('content-type', 'application/json'); return res.end('{"file":"db-blog-1.dump.gz","kind":"logical","size":123}'); }
    if (req.url === '/v1/db/db-blog/restore') { res.statusCode = 204; return res.end(); }
    if (req.url === '/v1/backups/db-blog-1.dump.gz') { if (req.method === 'DELETE') { res.statusCode = 204; return res.end(); } return res.end('gzbytes'); }
    if (req.url === '/v1/volumes/panel-db-blog') { res.statusCode = 204; return res.end(); }
    if (req.url === '/v1/registries/check') { let b = ''; req.on('data', (c) => (b += c)); return req.on('end', () => { if (JSON.parse(b).password === 'bad') { res.statusCode = 400; return res.end('{"error":"registry login failed: unauthorized"}'); } res.end('{"ok":true}'); }); }
    if (req.url === '/v1/stacks/validate') { res.setHeader('content-type', 'application/json'); return res.end('{"ok":true,"errors":[],"services":[{"name":"web","image":"nginx","ports":[]}]}'); }
    if (req.url === '/v1/stacks/panel-blog/up') { res.write('Container started\n'); return res.end('\n@@RESULT {"ok":true}\n'); }
    if (req.url?.startsWith('/v1/stacks/panel-blog/logs')) return res.end('web | hi\n');
    if (req.url === '/v1/stacks/panel-blog?volumes=true') { res.statusCode = 204; return res.end(); }
    if (req.url === '/v1/images/pull') { res.write('pulling\n'); return res.end('\n@@RESULT {"ok":true,"image":"nginx"}\n'); }
    if (req.url === '/v1/images/pull-nores') return res.end('partial\n');
    if (req.url?.startsWith('/v1/builds/archive')) { let n = 0; req.on('data', (c) => (n += c.length)); return req.on('end', () => res.end(`built ${n} bytes\n@@RESULT {"ok":true,"detected":"static","port":80}\n`)); }
    if (req.url === '/v1/containers' && req.method === 'POST') { res.statusCode = 400; return res.end('{"error":"invalid port mapping"}'); }
    if (req.url === '/v1/boom') { res.statusCode = 502; return res.end('{"error":"backend error"}'); }
    res.statusCode = 500; res.end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => srv.close(r)));

describe('AgentClient', () => {
  it('sends the bearer token and parses JSON', async () => {
    const c = new AgentClient(base, 'tok-1234567890abcdef');
    const list = await c.containers(); expect(list[0].name).toBe('web');
    expect(seen.at(-1)?.auth).toBe('Bearer tok-1234567890abcdef');
  });
  it('POST action resolves on 204', async () => { await expect(new AgentClient(base, 't').containerAction('web', 'start')).resolves.toBeUndefined(); expect(seen.at(-1)?.method).toBe('POST'); });
  it('maps 404 to AgentNotFoundError', async () => { await expect(new AgentClient(base, 't').containerAction('ghost', 'stop')).rejects.toBeInstanceOf(AgentNotFoundError); });
  it('maps 502 from the agent to AgentUnavailableError', async () => { await expect(new AgentClient(base, 't').raw('/v1/boom')).rejects.toBeInstanceOf(AgentUnavailableError); });
  it('maps connection refused to AgentUnavailableError', async () => { await expect(new AgentClient('http://127.0.0.1:1', 't').health()).rejects.toBeInstanceOf(AgentUnavailableError); });
  it('returns logs as text', async () => { expect(await new AgentClient(base, 't').logs('web', 10)).toBe('l1\nl2\n'); });
  it('refuses unsafe container ids before any request', async () => {
    const n = seen.length;
    await expect(new AgentClient(base, 't').containerAction('a;rm -rf /', 'start')).rejects.toThrow(/invalid/i);
    expect(seen.length).toBe(n);
  });
  it('streams progress lines and returns the final result', async () => {
    const lines: string[] = [];
    const r = await new AgentClient(base, 't').pullImage('nginx', (l) => lines.push(l));
    expect(r).toEqual({ ok: true, image: 'nginx' }); expect(lines).toEqual(['pulling']);
  });
  it('uploads archive bytes and reads the build result', async () => {
    const lines: string[] = [];
    const r = await new AgentClient(base, 't').buildArchive(new Uint8Array(1234), { tag: 'panel/x:1' }, (l) => lines.push(l));
    expect(r).toMatchObject({ ok: true, detected: 'static', port: 80 }); expect(lines[0]).toBe('built 1234 bytes');
  });
  it('reports a missing result instead of pretending success', async () => {
    const c = new AgentClient(base, 't');
    const r = await (c as any).stream('/v1/images/pull-nores', { method: 'POST' }, () => {}, 5000);
    expect(r.ok).toBe(false);
  });
  it('surfaces agent validation errors as AgentRejectedError with the message', async () => {
    await expect(new AgentClient(base, 't').runContainer({ name: 'a', image: 'b' })).rejects.toThrow(new AgentRejectedError('invalid port mapping'));
  });
  it('checks registry credentials and surfaces the registry message', async () => {
    const c = new AgentClient(base, 't');
    await expect(c.checkRegistry({ server: 'ghcr.io', username: 'u', password: 'good' })).resolves.toBeUndefined();
    await expect(c.checkRegistry({ server: 'ghcr.io', username: 'u', password: 'bad' })).rejects.toThrow(/unauthorized/);
  });
  it('validates, deploys, reads logs and removes stacks; refuses foreign stack names client-side', async () => {
    const c = new AgentClient(base, 't'); const n = seen.length;
    expect((await c.validateStack('panel-blog', { compose: 'x' })).services[0].name).toBe('web');
    const lines: string[] = []; expect(await c.deployStack('panel-blog', { compose: 'x' }, (l) => lines.push(l))).toEqual({ ok: true }); expect(lines).toEqual(['Container started']);
    expect(await c.stackLogs('panel-blog', 'web', 5)).toContain('web | hi');
    await expect(c.removeStack('panel-blog', true)).resolves.toBeUndefined();
    const m = seen.length;
    await expect(c.stackStatus('cpanel')).rejects.toThrow(/invalid stack/i); await expect(c.removeStack('panel-a;b')).rejects.toThrow();
    expect(seen.length).toBe(m); expect(m).toBeGreaterThan(n);
  });
  it('applies nginx configs and surfaces nginx diagnostics on rejection', async () => {
    const c = new AgentClient(base, 't');
    await expect(c.applyNginx({ 'a.conf': 'server{}' })).resolves.toEqual({ ok: true, output: 'syntax is ok' });
    const e = await c.applyNginx({ 'a.conf': 'INVALID' }).catch((x) => x);
    expect(e).toBeInstanceOf(AgentRejectedError); expect(e.detail).toBe('emerg: unknown directive');
  });
  it('reads per-domain logs, issues certificates and attaches networks (refusing unsafe container ids)', async () => {
    const c = new AgentClient(base, 't');
    expect(await c.nginxLogs('access', 'a.example.com', 3)).toBe('GET / 200\n');
    expect((await c.issueCert({ domains: ['a.example.com'], email: 'a@b.co', directoryUrl: 'https://x/dir' })).account.email).toBe('a@b.co');
    await expect(c.attachNetwork('app-x-1', 'panel-apps', 'app-x')).resolves.toBeUndefined();
    const n = seen.length; await expect(c.attachNetwork('a;b', 'panel-apps', 'x')).rejects.toThrow(/invalid/i); expect(seen.length).toBe(n);
  });
  it('runs catalogue operations, backups and restores, and streams downloads', async () => {
    const c = new AgentClient(base, 't');
    expect(await c.dbOp('db-blog', 'list-users')).toEqual({ items: ['list-users'] });
    expect(await c.dbBackup('db-blog')).toEqual({ file: 'db-blog-1.dump.gz', kind: 'logical', size: 123 });
    await expect(c.dbRestore('db-blog', 'db-blog-1.dump.gz')).resolves.toBeUndefined();
    expect(await (await c.backupResponse('db-blog-1.dump.gz')).text()).toBe('gzbytes');
    await expect(c.deleteBackup('db-blog-1.dump.gz')).resolves.toBeUndefined(); await expect(c.removeVolume('panel-db-blog')).resolves.toBeUndefined();
  });
  it('refuses unsafe container ids and backup names before any request', async () => {
    const c = new AgentClient(base, 't'); const n = seen.length;
    await expect(c.dbOp('a;b', 'info')).rejects.toThrow(/invalid/i); await expect(c.dbBackup('../x')).rejects.toThrow();
    for (const f of ['../../etc/passwd', 'a/b', 'UPPER.gz', '', 'a..b.gz']) { await expect(c.backupResponse(f)).rejects.toThrow(/invalid/i); await expect(c.dbRestore('db-blog', f)).rejects.toThrow(/invalid/i); await expect(c.deleteBackup(f)).rejects.toThrow(/invalid/i); }
    expect(seen.length).toBe(n);
  });
});
