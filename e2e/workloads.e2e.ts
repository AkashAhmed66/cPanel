import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, adminClient, uniq, until } from './client';

/** Deploy and operate a real application and a real database on the host's Docker. */
describe('workloads: an application and a database', () => {
  let admin: Client;
  let appId = ''; let dbId = '';
  const appName = uniq('e2e-app'); const dbName = uniq('e2e-db');

  beforeAll(async () => { admin = await adminClient(); });
  afterAll(async () => {
    // only what this file created
    const a = await adminClient();
    if (appId) await a.del(`/apps/${appId}?volumes=true`);
    if (dbId) await a.del(`/databases/${dbId}?deleteData=true`);
  });

  it('validates a compose file before anything is deployed', async () => {
    const bad = await admin.post('/apps/validate-compose', { compose: 'services:\n  x:\n    image: nginx:alpine\n    privileged: true\n' });
    expect(JSON.stringify(bad.body).toLowerCase()).toMatch(/privileged|not allowed|refus|reject/);
    const ok = await admin.post('/apps/validate-compose', { compose: 'services:\n  web:\n    image: nginx:alpine\n' });
    expect(ok.status).toBe(200);
  });

  it('creates, deploys and reaches a running application', async () => {
    const created = await admin.post('/apps', { name: appName, projectName: 'E2E', sourceType: 'image', image: 'nginx:alpine', port: 80 });
    expect(created.status).toBeLessThan(300); appId = created.body.id;
    expect((await admin.put(`/apps/${appId}/env`, { key: 'E2E_SECRET', value: 'super-secret-value-123', secret: true })).status).toBe(200);

    const dep = await admin.post(`/apps/${appId}/deploy`);
    expect(dep.status).toBe(202);
    const app = await until('the app to finish deploying', async () => { const a = (await admin.get(`/apps/${appId}`)).body; return a.status !== 'deploying' && a; }, 240_000);
    expect(app.status).toBe('running');

    const envs = await admin.get(`/apps/${appId}/env`);
    expect(JSON.stringify(envs.body)).not.toContain('super-secret-value-123'); // secret values are never returned
    const logs = await admin.get(`/apps/${appId}/logs?tail=50`);
    expect(logs.status).toBe(200);
  });

  it('stops, starts and restarts it, and keeps a deployment history', async () => {
    expect((await admin.post(`/apps/${appId}/stop`)).status).toBe(200);
    expect((await admin.get(`/apps/${appId}`)).body.status).toBe('stopped');
    expect((await admin.post(`/apps/${appId}/start`)).status).toBe(200);
    expect((await admin.get(`/apps/${appId}`)).body.status).toBe('running');
    expect((await admin.post(`/apps/${appId}/restart`)).status).toBe(200);
    const hist = await admin.get(`/apps/${appId}/deployments`);
    expect(hist.body.length).toBeGreaterThanOrEqual(1);
    expect(hist.body[0].status).toBe('live');
  });

  it('removes the application and its containers', async () => {
    expect((await admin.del(`/apps/${appId}?volumes=true`)).status).toBe(200);
    expect((await admin.get(`/apps/${appId}`)).status).toBe(404);
    appId = '';
  });

  it('creates a database, takes a backup of it and deletes both', async () => {
    // Provisioning pulls the image from the registry, so a network blip fails it; that is the environment, not the panel: try again.
    let db: any;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const created = await admin.post('/databases', { name: dbName + (attempt > 1 ? `-${attempt}` : ''), engine: 'redis' });
      expect(created.status).toBe(202); dbId = created.body.id;
      db = await until('the database to start', async () => { const d = (await admin.get(`/databases/${dbId}`)).body; return !['creating', 'updating', 'restoring'].includes(d.status) && d; }, 300_000, 3000);
      if (db.status === 'running') break;
      if (!/registry|resolve|dial|timeout|network|pull/i.test(db.lastError ?? '') || attempt === 3) break;
      await admin.del(`/databases/${dbId}?deleteData=true`); dbId = '';
    }
    expect(db.status).toBe('running');

    const conn = await admin.get(`/databases/${dbId}/connection`);
    expect(conn.status).toBe(200);
    expect(JSON.stringify(conn.body)).toContain('password');

    const bk = await admin.post(`/databases/${dbId}/backups`, { note: 'e2e' });
    expect(bk.status).toBe(202);
    const done = await until('the backup to finish', async () => { const l = (await admin.get(`/databases/${dbId}/backups`)).body; const b = l.find((x: any) => x.id === bk.body.id); return b && b.status !== 'running' && b; }, 300_000, 3000);
    expect(done.status).toBe('ready');
    expect(done.sizeBytes).toBeGreaterThan(0);

    expect((await admin.del(`/databases/${dbId}?deleteData=true`)).status).toBeLessThan(300);
    dbId = '';
  });
});
