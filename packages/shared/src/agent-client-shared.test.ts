import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { AgentClient } from './agent-client';

describe('AgentClient shares requests that are already in flight', () => {
  it('answers concurrent metrics/container reads with one agent call each, and never serves an old answer later', async () => {
    let hits = 0; let n = 0;
    const srv = createServer((req, res) => { hits++; const v = ++n; setTimeout(() => { res.setHeader('content-type', 'application/json'); res.end(req.url === '/v1/metrics' ? JSON.stringify({ cpuPercent: v }) : JSON.stringify([{ id: String(v) }])); }, 40); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const c = new AgentClient(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`, 'tok');
    try {
      const burst = await Promise.all(Array.from({ length: 25 }, () => c.metrics()));
      expect(hits).toBe(1); expect(new Set(burst.map((m) => m.cpuPercent))).toEqual(new Set([1]));
      const after = await c.metrics(); // a read after the first one finished is a new call
      expect(hits).toBe(2); expect(after.cpuPercent).toBe(2);
      const lists = await Promise.all([c.containers(), c.containers(), c.containers()]);
      expect(hits).toBe(3); expect(lists.every((l) => l === lists[0])).toBe(true);
      const fresh = await c.containers(); expect(hits).toBe(4); expect(fresh[0].id).toBe('4');
    } finally { srv.close(); }
  });
  it('a failed request is not remembered', async () => {
    let calls = 0;
    const srv = createServer((_q, res) => { calls++; if (calls === 1) { res.statusCode = 500; return res.end('x'); } res.setHeader('content-type', 'application/json'); res.end('{"cpuPercent":7}'); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const c = new AgentClient(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`, 'tok');
    try { await expect(c.metrics()).rejects.toThrow(); expect((await c.metrics()).cpuPercent).toBe(7); } finally { srv.close(); }
  });
});
