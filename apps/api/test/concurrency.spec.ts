import request from 'supertest';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';

describe('requests that arrive at the same moment', () => {
  it('creating applications in a project that does not exist yet does not fail for the loser of the race', async () => {
    const t = await makeApp(); const http = t.app.getHttpServer();
    try {
      await t.seed('dev@x.io', PW, 'developer');
      const cookie = (await request(http).post('/api/auth/login').send({ email: 'dev@x.io', password: PW }).expect(201)).headers['set-cookie'][0];
      // what the database does: the second creation of the same project name is refused, and the lookup just before it found nothing
      const repo: any = t.appRepo; const realFind = repo.findProjectByName.bind(repo); const realCreate = repo.createProject.bind(repo);
      let lookups = 0;
      repo.findProjectByName = async (n: string) => { lookups++; return lookups <= 2 ? null : realFind(n); };
      repo.createProject = async (n: string, d: string) => { if (await realFind(n)) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }); return realCreate(n, d); };
      const make = (name: string) => request(http).post('/api/apps').set('Cookie', cookie).send({ name, projectName: 'Shared', sourceType: 'image', image: 'nginx:alpine', port: 80 });
      const [a, b] = await Promise.all([make('race-a'), make('race-b')]);
      expect([a.status, b.status]).toEqual([201, 201]);
      expect(a.body.projectId).toBe(b.body.projectId);
      expect((await t.appRepo.listProjects()).filter((p: any) => p.name === 'Shared')).toHaveLength(1);
    } finally { await t.app.close(); }
  });
});
