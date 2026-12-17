import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgentClient, AgentNotFoundError, AgentUnavailableError } from './agent-client';

let srv: Server; let base: string; const seen: { url?: string; auth?: string; method?: string }[] = [];
beforeAll(async () => {
  srv = createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization, method: req.method });
    if (req.url === '/v1/containers') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify([{ id: 'a', name: 'web', image: 'nginx', state: 'running', status: 'Up', created: 1, ports: [] }])); }
    if (req.url === '/v1/containers/ghost/stop') { res.statusCode = 404; return res.end('{"error":"not found"}'); }
    if (req.url === '/v1/containers/web/start') { res.statusCode = 204; return res.end(); }
    if (req.url === '/v1/containers/web/logs?tail=10') return res.end('l1\nl2\n');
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
});
