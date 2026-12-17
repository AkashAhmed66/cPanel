import request from 'supertest';
import { makeApp } from './helpers';

describe('health + error filter', () => {
  let t: Awaited<ReturnType<typeof makeApp>>;
  beforeAll(async () => { t = await makeApp(); });
  afterAll(() => t.app.close());
  it('GET /api/health is public and returns ok', async () => {
    const r = await request(t.app.getHttpServer()).get('/api/health').expect(200);
    expect(r.body).toEqual({ status: 'ok' });
  });
  it('unknown route (unauthenticated) never leaks a stack', async () => {
    const r = await request(t.app.getHttpServer()).get('/api/nope');
    expect([401, 404]).toContain(r.status);
    expect(r.body.error.code).toMatch(/UNAUTHORIZED|NOT_FOUND/);
    expect(JSON.stringify(r.body)).not.toMatch(/stack|\sat\s/);
  });
});
