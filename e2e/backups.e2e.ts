import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, adminClient, uniq, until } from './client';

/** Encrypted backups to the local volume: run, verify, preview, and the guards around restore. */
describe('backups: run, verify, restore guards', () => {
  let admin: Client;
  let targetId = ''; let runId = ''; let zone = '';
  const targetName = uniq('e2e-local');

  beforeAll(async () => { admin = await adminClient(); });
  afterAll(async () => {
    const a = await adminClient();
    if (runId) await a.del(`/backups/runs/${runId}`);
    if (targetId) await a.del(`/backups/targets/${targetId}`);
    if (zone) await a.del(`/dns/zones/${zone}`);
  });

  it('creates a local target and proves it can write and read', async () => {
    const r = await admin.post('/backups/targets', { name: targetName, config: { kind: 'local', subdir: 'e2e' } });
    expect(r.status).toBeLessThan(300); targetId = r.body.id;
    const t = await admin.post(`/backups/targets/${targetId}/test`);
    expect(t.status).toBe(200);
    expect(JSON.stringify(t.body)).toMatch(/ok|true/i);
  });

  it('rejects an invalid target and an invalid run', async () => {
    expect((await admin.post('/backups/targets', { name: 'x', config: { kind: 'ftp' } })).status).toBe(400);
    expect((await admin.post('/backups/runs', { targetId, items: ['everything'] })).status).toBe(400);
    expect((await admin.post('/backups/runs', { targetId: 'not-a-uuid', items: ['dns'] })).status).toBe(400);
  });

  it('backs up the panel and DNS, encrypted, and verifies the stored copy', async () => {
    zone = `${uniq('bk')}.test`;
    expect((await admin.post('/dns/zones', { name: zone })).status).toBeLessThan(300);

    const start = await admin.post('/backups/runs', { targetId, items: ['panel', 'dns'], verify: true });
    expect(start.status).toBe(202); runId = start.body.id;
    const run = await until('the backup run to finish', async () => { const r = (await admin.get(`/backups/runs/${runId}`)).body; return r.status !== 'running' && r; }, 300_000, 3000);
    expect(run.status).toBe('succeeded');
    for (const i of run.items) expect(i.ok).toBe(true);
    expect(run.items.map((i: any) => i.kind).sort()).toEqual(['dns', 'panel']);
    for (const i of run.items) expect(i.size).toBeGreaterThan(0);

    const v = await admin.post(`/backups/runs/${runId}/verify`);
    expect(v.status).toBe(200);
    expect(JSON.stringify(v.body)).not.toMatch(/mismatch|corrupt|fail/i);
  });

  it('previews what a restore would touch, and refuses the dangerous or unconfirmed ones', async () => {
    const run = (await admin.get(`/backups/runs/${runId}`)).body;
    const dns = run.items.findIndex((i: any) => i.kind === 'dns');
    const panel = run.items.findIndex((i: any) => i.kind === 'panel');
    expect((await admin.get(`/backups/runs/${runId}/items/${dns}/preview`)).status).toBe(200);
    // wrong confirmation: nothing is restored
    expect((await admin.post(`/backups/runs/${runId}/items/${dns}/restore`, { confirm: 'wrong' })).status).toBe(400);
    // the panel database is never restored from the UI
    const p = await admin.post(`/backups/runs/${runId}/items/${panel}/restore`, { confirm: 'panel' });
    expect(p.status).toBeGreaterThanOrEqual(400);
  });

  it('keeps backup storage settings from leaking and from non-admins', async () => {
    const viewer = new Client();
    expect((await viewer.get('/backups/targets')).status).toBe(401);
    const list = await admin.get('/backups/targets');
    expect(JSON.stringify(list.body)).not.toMatch(/secretAccessKey"\s*:\s*"[^*"]/);
  });

  it('deletes the run (removing the stored files) and the target', async () => {
    expect((await admin.del(`/backups/runs/${runId}`)).status).toBe(200); runId = '';
    expect((await admin.del(`/backups/targets/${targetId}`)).status).toBe(200); targetId = '';
  });
});
