import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { ErrorFilter } from '../src/common/error.filter';

describe('health + error filter', () => {
  let app: any;
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication(); app.useGlobalFilters(new ErrorFilter()); app.setGlobalPrefix('api'); await app.init();
  });
  afterAll(() => app.close());
  it('GET /api/health returns ok', async () => {
    const r = await request(app.getHttpServer()).get('/api/health').expect(200);
    expect(r.body).toEqual({ status: 'ok' });
  });
  it('unknown route returns {error:{code,message}} without stack', async () => {
    const r = await request(app.getHttpServer()).get('/api/nope').expect(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
    expect(JSON.stringify(r.body)).not.toMatch(/stack|at /);
  });
});
