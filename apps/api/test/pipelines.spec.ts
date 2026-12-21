import { createHmac } from 'node:crypto';
import request from 'supertest';
import { cronMatches, firedBetween, parseCron } from '../src/pipelines/cron';
import { DefinitionError, branchMatches, parseDefinition, plan } from '../src/pipelines/definition';
import { Masker } from '../src/pipelines/mask';
import { guardPublicUrl, isPrivateAddress } from '../src/pipelines/notify';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';
const GOOD = `
steps:
  - id: test
    image: node:20-alpine
    run: npm test
`;

describe('pipeline definitions', () => {
  const bad = (y: string) => { try { parseDefinition(y); } catch (e) { if (e instanceof DefinitionError) return e.problems.join(' | '); throw e; } throw new Error('expected a DefinitionError'); };
  it('accepts a minimal pipeline and adds the automatic checkout step', () => {
    const d = parseDefinition(GOOD);
    expect(d.on).toEqual({ manual: true }); expect(d.checkout).toBe(true);
    expect(plan(d).map((s) => [s.stepId, s.kind])).toEqual([['checkout', 'checkout'], ['test', 'run']]);
    expect(plan(parseDefinition(GOOD + 'checkout: false\n')).map((s) => s.stepId)).toEqual(['test']);
  });
  it('parses every step type and applies defaults', () => {
    const d = parseDefinition(`
on: { push: { branches: [main, 'release/*'] }, schedule: '0 3 * * *' }
env: { A: 1, B: true }
steps:
  - { id: t, image: 'node:20', run: 'x', cache: [{ name: npm, path: node_modules }], secrets: [TOKEN], timeout: 60 }
  - { id: img, uses: build-image, with: { context: app, dockerfile: Dockerfile.prod, args: { V: 2 } } }
  - { id: ok, uses: approval, with: { message: Ship it? } }
  - { id: ship, uses: deploy }
  - { id: tell, uses: notify, if: failure, with: { webhook: 'https://hooks.example.com/x' } }
`);
    expect(d.env).toEqual({ A: '1', B: 'true' });
    const t = d.steps[0] as any; expect(t).toMatchObject({ timeout: 60, memory: 2048, network: true, if: 'success', 'continue-on-error': false });
    expect(plan(d).map((s) => s.kind)).toEqual(['checkout', 'run', 'build-image', 'approval', 'deploy', 'notify']);
  });
  it('reports precise problems, not "invalid input"', () => {
    expect(bad('')).toMatch(/mapping/); expect(bad('steps: [')).toMatch(/not valid YAML/); expect(bad('steps: []')).toMatch(/steps/);
    expect(bad('steps:\n  - { id: a, run: x }')).toMatch(/image/);
    expect(bad('steps:\n  - { id: a, uses: launch }')).toMatch(/unknown step type "launch"/);
    expect(bad('steps:\n  - { id: a }')).toMatch(/needs either "run"/);
    expect(bad('steps:\n  - { id: A, image: n, run: x }')).toMatch(/step id/);
    expect(bad('steps:\n  - { id: a, image: n, run: x }\n  - { id: a, image: n, run: x }')).toMatch(/duplicate step id/);
    expect(bad('steps:\n  - { id: checkout, image: n, run: x }')).toMatch(/automatic first step/);
    expect(bad('steps:\n  - { id: a, image: n, run: x, timeout_seconds: 5 }')).toMatch(/Unrecognized key/);
    expect(bad('colour: red\nsteps:\n  - { id: a, image: n, run: x }')).toMatch(/Unrecognized key/);
    expect(bad('steps:\n  - { id: a, image: n, run: x, timeout: 999999 }')).toMatch(/timeout/);
    expect(bad('steps:\n  - { id: a, image: "n; rm -rf /", run: x }')).toMatch(/invalid image/);
    expect(bad('steps:\n  - { id: a, image: n, run: x, cache: [{ name: c, path: ../x }] }')).toMatch(/\.\./);
    expect(bad('steps:\n  - { id: a, image: n, run: x, workdir: /etc }')).toMatch(/relative path/);
    expect(bad('steps:\n  - { id: a, uses: deploy }')).toMatch(/build-image step before/);
    expect(bad('steps:\n  - { id: a, uses: deploy }\n  - { id: b, uses: build-image }')).toMatch(/build-image step before/);
    expect(bad('on: { schedule: "* * *" }\nsteps:\n  - { id: a, image: n, run: x }')).toMatch(/five fields/);
    expect(bad('steps:\n  - { id: a, uses: notify, with: { webhook: "ftp://x.test" } }')).toMatch(/webhook/);
  });
  it('does not let a pipeline set the variables the runner owns', () => {
    for (const k of ['CI', 'PANEL_COMMIT', 'PANEL_ANYTHING']) {
      expect(bad(`env: { ${k}: x }\nsteps:\n  - { id: a, image: n, run: x }`)).toMatch(/set by the runner/);
      expect(bad(`steps:\n  - { id: a, image: n, run: x, env: { ${k}: x } }`)).toMatch(/set by the runner/);
    }
  });
  it('limits size and alias bombs', () => {
    expect(bad('# ' + 'x'.repeat(70_000))).toMatch(/larger than/);
    const bomb = 'a: &a [x,x,x,x,x,x,x,x,x]\n' + Array.from({ length: 30 }, (_, i) => `b${i}: &b${i} [*a,*a,*a,*a]`).join('\n') + '\nsteps:\n  - { id: a, image: n, run: x }';
    expect(() => parseDefinition(bomb)).toThrow();
  });
  it('matches branch filters', () => {
    expect(branchMatches(['main'], 'main')).toBe(true); expect(branchMatches(['main'], 'main2')).toBe(false); expect(branchMatches(['release/*'], 'release/1.2')).toBe(true);
    expect(branchMatches(['*'], 'feat/x')).toBe(true); expect(branchMatches(['a.b'], 'axb')).toBe(false);
  });
});

describe('cron', () => {
  const at = (s: string) => new Date(s + 'Z');
  it('matches fields, lists, ranges and steps', () => {
    expect(cronMatches(parseCron('0 3 * * *'), at('2026-01-05T03:00:00'))).toBe(true);
    expect(cronMatches(parseCron('0 3 * * *'), at('2026-01-05T03:01:00'))).toBe(false);
    expect(cronMatches(parseCron('*/15 * * * *'), at('2026-01-05T10:45:00'))).toBe(true);
    expect(cronMatches(parseCron('*/15 * * * *'), at('2026-01-05T10:50:00'))).toBe(false);
    expect(cronMatches(parseCron('0 9-17 * * 1-5'), at('2026-01-05T12:00:00'))).toBe(true); // a Monday
    expect(cronMatches(parseCron('0 9-17 * * 1-5'), at('2026-01-04T12:00:00'))).toBe(false); // a Sunday
    expect(cronMatches(parseCron('0 0 1,15 * *'), at('2026-02-15T00:00:00'))).toBe(true);
    expect(cronMatches(parseCron('0 0 * * 7'), at('2026-01-04T00:00:00'))).toBe(true); // 7 = Sunday
    expect(cronMatches(parseCron('0 0 13 * 5'), at('2026-02-13T00:00:00'))).toBe(true); // either day-of-month or day-of-week
  });
  it('rejects malformed schedules', () => { for (const x of ['', '* * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '*/0 * * * *', 'a * * * *', '5-1 * * * *']) expect(() => parseCron(x)).toThrow(); });
  it('fires exactly once for a late tick', () => {
    const s = parseCron('30 * * * *');
    expect(firedBetween(s, at('2026-01-05T10:29:00'), at('2026-01-05T10:31:20'))).toBe(true);
    expect(firedBetween(s, at('2026-01-05T10:30:30'), at('2026-01-05T10:31:20'))).toBe(false);
  });
});

describe('Masker', () => {
  it('hides secrets, longest first, line by line', () => {
    const m = new Masker(['hunter2hunter2', 'hunter2', 'ab', 'line-one\nline-two']);
    expect(m.mask('pw=hunter2hunter2 and hunter2')).toBe('pw=*** and ***');
    expect(m.mask('about')).toBe('about'); // too short to mask safely
    expect(m.mask('x line-two y line-one')).toBe('x *** y ***');
  });
});

describe('notification URL guard', () => {
  it('recognises private and special addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) expect(isPrivateAddress(ip)).toBe(true);
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700::1111']) expect(isPrivateAddress(ip)).toBe(false);
  });
  it('refuses private targets, credentials and other schemes without any DNS lookup for literals', async () => {
    for (const u of ['http://127.0.0.1/x', 'http://169.254.169.254/latest', 'http://[::1]/x', 'http://10.0.0.5:8080/', 'ftp://example.com/x', 'file:///etc/passwd', 'http://user:pw@8.8.8.8/', 'nonsense']) await expect(guardPublicUrl(u)).rejects.toThrow();
    await expect(guardPublicUrl('https://8.8.8.8/hook')).resolves.toBeUndefined();
  });
});

describe('pipelines', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let dev: string; let viewer: string; let other: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const call = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, c = dev, body?: any) => (request(http) as any)[m]('/api/' + path).set('Cookie', c).send(body);
  const mk = async (yaml = GOOD, over: any = {}) => (await call('post', 'pipelines', dev, { name: 'Shop CI', gitUrl: 'https://git.example.com/acme/shop.git', yaml, ...over }).expect(201)).body;
  const settle = () => t.runner.whenIdle();
  const start = async (id: string, ref?: string) => { const r = (await call('post', `pipelines/${id}/runs`, dev, ref ? { ref } : {}).expect(202)).body; await settle(); return r; };
  const detail = async (runId: string) => (await call('get', `pipeline-runs/${runId}`).expect(200)).body;
  const log = async (runId: string, pos: number) => (await call('get', `pipeline-runs/${runId}/steps/${pos}/log`).expect(200)).body.log as string;
  const statuses = (d: any) => d.steps.map((s: any) => `${s.id}:${s.status}`);

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('dev@x.io', PW, 'developer'); await t.seed('v@x.io', PW, 'viewer'); await t.seed('o@x.io', PW, 'email_admin');
    dev = await login('dev@x.io'); viewer = await login('v@x.io'); other = await login('o@x.io');
  });
  afterEach(() => t.app.close());

  describe('access control', () => {
    it('viewers read; developers manage and run; others see nothing', async () => {
      const p = await mk(); await start(p.id);
      await call('get', 'pipelines', viewer).expect(200); await call('get', `pipelines/${p.id}`, viewer).expect(200); await call('get', 'pipeline-runs', viewer).expect(200);
      for (const [m, path, b] of [['post', 'pipelines', { name: 'x', gitUrl: 'https://a.test/b.git' }], ['patch', `pipelines/${p.id}`, { enabled: false }], ['delete', `pipelines/${p.id}`], ['put', `pipelines/${p.id}/secrets/X`, { value: 'v' }], ['post', `pipelines/${p.id}/webhook/rotate`], ['post', `pipelines/${p.id}/runs`, {}], ['delete', `pipelines/${p.id}/cache`]] as any[]) await call(m, path, viewer, b).expect(403);
      for (const path of ['pipelines', 'pipeline-runs']) await call('get', path, other).expect(403);
      await request(http).get('/api/pipelines').expect(401);
    });
    it('the webhook endpoint needs no session but proves itself', async () => {
      const p = await mk(); await request(http).post(`/api/hooks/pipelines/${p.id}`).send({}).expect(401);
    });
  });

  describe('creating and editing', () => {
    it('validates the definition, repository and application', async () => {
      const bad = async (over: any, re: RegExp) => expect((await call('post', 'pipelines', dev, { name: 'X', gitUrl: 'https://a.test/b.git', ...over }).expect(400)).body.error.message).toMatch(re);
      await bad({ yaml: 'steps: []' }, /not valid/); await bad({ gitUrl: 'git@github.com:a/b.git' }, /https/); await bad({ gitUrl: 'https://user:pw@a.test/b.git' }, /without credentials/);
      await bad({ gitUrl: 'https://a.test/b.git; rm' }, /https/); await bad({ gitBranch: '../x' }, /branch/); await bad({ name: '!!!' }, /letters or digits/);
      await bad({ appId: '11111111-1111-4111-8111-111111111111' }, /does not exist/);
      const p = await mk(); await call('post', 'pipelines', dev, { name: 'shop ci', gitUrl: 'https://a.test/b.git' }).expect(409);
      expect(p).toMatchObject({ slug: 'shop-ci', provider: 'generic', hasToken: false, valid: true });
    });
    it('shows the webhook secret once, encrypted at rest, and the git token never', async () => {
      const p = await mk(GOOD, { gitToken: 'ghp_supersecrettoken' });
      expect(p.webhookSecret).toMatch(/^[0-9a-f]{48}$/); expect(p.hasToken).toBe(true);
      const rec = [...t.pipelineRepo.pipelines.values()][0]; expect(rec.webhookSecretEnc).not.toContain(p.webhookSecret); expect(rec.gitTokenEnc).not.toContain('ghp_');
      const g = (await call('get', `pipelines/${p.id}`).expect(200)).body; expect(JSON.stringify(g)).not.toContain(p.webhookSecret); expect(JSON.stringify(g)).not.toContain('ghp_'); expect(g.webhookSecret).toBeUndefined();
      expect(JSON.stringify(t.audit.rows)).not.toContain('ghp_'); expect(JSON.stringify(t.audit.rows)).not.toContain(p.webhookSecret);
      const r = (await call('post', `pipelines/${p.id}/webhook/rotate`).expect(200)).body; expect(r.webhookSecret).not.toBe(p.webhookSecret);
    });
    it('updates settings and the definition, and can remove the token', async () => {
      const p = await mk(GOOD, { gitToken: 'tok-123456' });
      const u = (await call('patch', `pipelines/${p.id}`, dev, { gitBranch: 'develop', enabled: false, gitToken: null, name: 'Renamed' }).expect(200)).body;
      expect(u).toMatchObject({ gitBranch: 'develop', enabled: false, hasToken: false, name: 'Renamed', slug: 'shop-ci' });
      await call('patch', `pipelines/${p.id}`, dev, { yaml: 'steps: []' }).expect(400); await call('patch', `pipelines/${p.id}`, dev, { slug: 'x' }).expect(400);
      expect((await call('patch', `pipelines/${p.id}`, dev, { yaml: GOOD.replace('npm test', 'npm run lint') }).expect(200)).body.yaml).toMatch(/lint/);
    });
    it('offers a starter template and a validator with a step summary', async () => {
      const tpl = (await call('get', 'pipelines/template').expect(200)).body.yaml; expect((await call('post', 'pipelines/validate', dev, { yaml: tpl }).expect(200)).body).toMatchObject({ ok: true, triggers: { push: ['main'], manual: true } });
      const v = (await call('post', 'pipelines/validate', dev, { yaml: 'steps:\n  - { id: a }' }).expect(200)).body; expect(v.ok).toBe(false); expect(v.problems[0]).toMatch(/needs either/);
    });
    it('warns about undefined secrets and a missing application instead of refusing', async () => {
      const p = await mk(`steps:\n  - { id: a, image: n, run: x, secrets: [NPM_TOKEN] }\n  - { id: b, uses: build-image }\n  - { id: c, uses: deploy }`);
      expect(p.warnings.join(' ')).toMatch(/NPM_TOKEN/); expect(p.warnings.join(' ')).toMatch(/application/);
      await call('put', `pipelines/${p.id}/secrets/NPM_TOKEN`, dev, { value: 'v' }).expect(200);
      expect((await call('get', `pipelines/${p.id}`).expect(200)).body.warnings.join(' ')).not.toMatch(/NPM_TOKEN/);
    });
    it('deleting needs no run in progress and removes caches', async () => {
      const p = await mk(`steps:\n  - { id: a, image: n, run: x, cache: [{ name: npm, path: node_modules }] }`);
      await call('delete', `pipelines/${p.id}`).expect(200); expect(t.agent.ciCachesRemoved[0]).toMatch(/\/npm$/);
      await call('get', `pipelines/${p.id}`).expect(404);
    });
  });

  describe('secrets', () => {
    it('are stored encrypted, listed by name only, and validated', async () => {
      const p = await mk();
      await call('put', `pipelines/${p.id}/secrets/DEPLOY_KEY`, dev, { value: 'super-secret-value' }).expect(200);
      const g = (await call('get', `pipelines/${p.id}`).expect(200)).body; expect(g.secrets.map((s: any) => s.name)).toEqual(['DEPLOY_KEY']); expect(JSON.stringify(g)).not.toContain('super-secret-value');
      expect(t.pipelineRepo.secrets[0].valueEnc).not.toContain('super-secret'); expect(JSON.stringify(t.audit.rows)).not.toContain('super-secret');
      for (const n of ['bad-name', '1X', 'PANEL_X', 'CI']) await call('put', `pipelines/${p.id}/secrets/${n}`, dev, { value: 'v' }).expect(400);
      await call('put', `pipelines/${p.id}/secrets/OK`, dev, { value: '' }).expect(400);
      await call('delete', `pipelines/${p.id}/secrets/DEPLOY_KEY`).expect(200); expect((await call('get', `pipelines/${p.id}`).expect(200)).body.secrets).toEqual([]);
    });
  });

  describe('running', () => {
    it('checks out, runs each step in order with the right sandbox settings, and records logs', async () => {
      const p = await mk(`
env: { GREETING: hello }
steps:
  - { id: install, image: 'node:20-alpine', run: 'npm ci', workdir: app, timeout: 120, memory: 512, cpus: 1.5, cache: [{ name: npm, path: node_modules }] }
  - { id: test, image: 'node:20-alpine', run: 'npm test', network: false, env: { LEVEL: 3 } }
`, { gitToken: 'tok-abcdef' });
      t.agent.ciHandler = (s) => ({ lines: [`ran ${s.script.split('\n')[0].slice(0, 30)}`] });
      const r = await start(p.id); const d = await detail(r.id);
      expect(d).toMatchObject({ status: 'succeeded', number: 1, trigger: 'manual', ref: 'main' }); expect(statuses(d)).toEqual(['checkout:succeeded', 'install:succeeded', 'test:succeeded']);
      const [co, inst, tst] = t.agent.ciSteps;
      expect(co).toMatchObject({ image: expect.stringMatching(/^alpine\/git/), env: expect.objectContaining({ PANEL_GIT_URL: 'https://git.example.com/acme/shop.git', PANEL_FETCH: 'refs/heads/main', PANEL_GIT_TOKEN: 'tok-abcdef' }) });
      expect(inst).toMatchObject({ run: expect.stringMatching(/^[0-9a-f]{20}$/), image: 'node:20-alpine', workdir: 'app', timeoutSec: 120, memoryMb: 512, cpus: 1.5, caches: [{ name: 'npm', path: 'node_modules' }], cachePrefix: expect.stringMatching(/^[0-9a-f]{24}$/) });
      expect(inst.env).toMatchObject({ GREETING: 'hello', PANEL_PIPELINE: 'shop-ci', PANEL_RUN_NUMBER: '1', PANEL_BRANCH: 'main' }); expect(inst.noNetwork).toBeUndefined();
      expect(tst).toMatchObject({ noNetwork: true, env: expect.objectContaining({ LEVEL: '3', GREETING: 'hello' }) }); expect(tst.caches).toBeUndefined();
      expect(new Set(t.agent.ciSteps.map((s: any) => s.run)).size).toBe(1); // one workspace for the whole run
      expect(await log(r.id, 1)).toContain('ran npm ci'); expect(t.agent.ciRemoved).toEqual([inst.run]); // workspace cleaned up at the end
      expect(inst.env.PANEL_GIT_TOKEN).toBeUndefined(); expect(tst.env.PANEL_GIT_TOKEN).toBeUndefined(); // the token only reaches the checkout step
    });
    it('learns the commit during checkout, shows it on the run and gives it to later steps (and to a retry)', async () => {
      const p = await mk(); t.agent.ciHandler = (s) => (s.script.includes('panel-commit') ? { lines: ['Checked out eeeeeee: x', 'panel-commit ' + 'e'.repeat(40), 'panel-subject Add the shop page'] } : {});
      const r = await start(p.id); const d = await detail(r.id);
      expect(d).toMatchObject({ commitSha: 'e'.repeat(40), commitMessage: 'Add the shop page' }); expect(t.agent.ciSteps[1].env.PANEL_COMMIT).toBe('e'.repeat(40));
      expect(await log(r.id, 0)).not.toContain('panel-commit'); // the markers are not shown as log noise
      await call('post', `pipeline-runs/${r.id}/retry`, dev).expect(202); await settle();
      expect(t.agent.ciSteps[2].env.PANEL_FETCH).toBe('e'.repeat(40)); // a retry builds exactly the same commit
    });
    it('passes only the secrets a step names, and masks them in the log', async () => {
      const p = await mk(`steps:\n  - { id: a, image: n, run: 'deploy', secrets: [API_KEY] }\n  - { id: b, image: n, run: 'other' }`, { gitToken: 'git-token-9999' });
      await call('put', `pipelines/${p.id}/secrets/API_KEY`, dev, { value: 'sk-live-123456' }).expect(200); await call('put', `pipelines/${p.id}/secrets/UNUSED`, dev, { value: 'never-sent-secret' }).expect(200);
      t.agent.ciHandler = (s) => ({ lines: [`key is ${s.env.API_KEY ?? 'absent'}`, `again sk-live-123456`, `git ${s.env.PANEL_GIT_TOKEN ?? ''}`] });
      const r = await start(p.id); const all = (await Promise.all([0, 1, 2].map((i) => log(r.id, i)))).join('\n');
      expect(t.agent.ciSteps[1].env.API_KEY).toBe('sk-live-123456'); expect(t.agent.ciSteps[2].env.API_KEY).toBeUndefined(); expect(JSON.stringify(t.agent.ciSteps)).not.toContain('never-sent-secret');
      expect(all).toContain('key is ***'); expect(all).not.toContain('sk-live-123456'); expect(all).not.toContain('git-token-9999');
    });
    it('fails clearly when a step needs a secret that is not defined', async () => {
      const p = await mk(`steps:\n  - { id: a, image: n, run: x, secrets: [MISSING] }`); const d = await detail((await start(p.id)).id);
      expect(d.status).toBe('failed'); expect(d.steps[1].error).toMatch(/secret MISSING is not defined/);
    });
    it('a failing step stops the run; later steps are skipped except `if: failure` and `if: always`', async () => {
      const p = await mk(`steps:
  - { id: lint, image: n, run: lint }
  - { id: test, image: n, run: test }
  - { id: after, image: n, run: after }
  - { id: cleanup, image: n, run: cleanup, if: always }
  - { id: alert, image: n, run: alert, if: failure }`);
      t.agent.ciHandler = (s) => (s.script === 'test' ? { exitCode: 3, lines: ['boom'] } : {});
      const r = await start(p.id); const d = await detail(r.id);
      expect(d.status).toBe('failed'); expect(d.error).toBe('test: Exited with code 3'); expect(statuses(d)).toEqual(['checkout:succeeded', 'lint:succeeded', 'test:failed', 'after:skipped', 'cleanup:succeeded', 'alert:succeeded']);
      expect(d.steps[2]).toMatchObject({ exitCode: 3, error: 'Exited with code 3' }); expect(await log(r.id, 2)).toContain('boom');
    });
    it('`if: failure` steps are skipped when everything passed, and continue-on-error does not fail the run', async () => {
      const p = await mk(`steps:\n  - { id: flaky, image: n, run: flaky, continue-on-error: true }\n  - { id: next, image: n, run: next }\n  - { id: alert, image: n, run: alert, if: failure }`);
      t.agent.ciHandler = (s) => (s.script === 'flaky' ? { exitCode: 1 } : {});
      const d = await detail((await start(p.id)).id); expect(d.status).toBe('succeeded'); expect(statuses(d)).toEqual(['checkout:succeeded', 'flaky:failed', 'next:succeeded', 'alert:skipped']);
    });
    it('reports timeouts, runaway output and agent-side failures', async () => {
      const p = await mk(`steps:\n  - { id: slow, image: n, run: slow, timeout: 5, continue-on-error: true }\n  - { id: loud, image: n, run: loud, continue-on-error: true }\n  - { id: pull, image: nope, run: pull }`);
      t.agent.ciHandler = (s) => (s.script === 'slow' ? { timedOut: true, exitCode: 137 } : s.script === 'loud' ? { truncated: true, exitCode: 137 } : s.script === 'pull' ? { error: 'could not pull nope' } : {});
      const d = await detail((await start(p.id)).id);
      expect(d.steps[1].error).toBe('Timed out after 5 seconds'); expect(d.steps[2].error).toMatch(/more output than the limit/); expect(d.steps[3].error).toBe('could not pull nope'); expect(d.status).toBe('failed');
    });
    it('stores at most about 1 MB of log per step, however much a step prints', async () => {
      const p = await mk(`steps:\n  - { id: loud, image: n, run: loud }`); const line = 'x'.repeat(999);
      t.agent.ciHandler = (s) => (s.script === 'loud' ? { lines: Array.from({ length: 4000 }, () => line) } : {});
      const r = await start(p.id); const l = await log(r.id, 1);
      expect(l.length).toBeLessThan(1_050_000); expect(l.length).toBeGreaterThan(900_000); expect(l).toMatch(/log limit was reached/);
    });
    it('survives the agent being unreachable', async () => {
      const p = await mk(); t.agent.down = true; const d = await detail((await start(p.id)).id); expect(d.status).toBe('failed'); expect(d.steps[0].status).toBe('failed'); expect(d.error).toMatch(/Check out source/);
    });
    it('manual runs can use another branch, and can be disabled', async () => {
      const p = await mk(); const r = await start(p.id, 'feature/x'); await detail(r.id);
      expect(t.agent.ciSteps[0].env.PANEL_FETCH).toBe('refs/heads/feature/x'); expect(t.agent.ciSteps[1].env.PANEL_BRANCH).toBe('feature/x');
      await call('post', `pipelines/${p.id}/runs`, dev, { ref: 'a b' }).expect(400);
      const q = await mk(GOOD + 'on: { manual: false }\n', { name: 'No manual' }); await call('post', `pipelines/${q.id}/runs`, dev, {}).expect(400);
      await call('patch', `pipelines/${p.id}`, dev, { enabled: false }).expect(200); await call('post', `pipelines/${p.id}/runs`, dev, {}).expect(409);
    });
    it('runs one run per pipeline at a time and queues the rest in order', async () => {
      const p = await mk(); let release!: () => void; t.agent.ciGate = new Promise<void>((r) => { release = r; });
      const a = (await call('post', `pipelines/${p.id}/runs`, dev, {}).expect(202)).body; const b = (await call('post', `pipelines/${p.id}/runs`, dev, {}).expect(202)).body;
      await new Promise((r) => setTimeout(r, 40));
      expect((await detail(a.id)).status).toBe('running'); expect((await detail(b.id)).status).toBe('queued');
      release(); await settle();
      expect((await detail(a.id)).status).toBe('succeeded'); expect((await detail(b.id)).status).toBe('succeeded');
      const order = t.agent.ciSteps.map((s: any) => s.run); expect(order[0]).toBe(order[1]); expect(order[2]).toBe(order[3]); expect(order[0]).not.toBe(order[2]);
    });
    it('retrying makes a new run of the same commit', async () => {
      const p = await mk(); t.agent.ciHandler = () => ({ exitCode: 2 }); const r = await start(p.id); await call('post', `pipeline-runs/${r.id}/retry`, dev).expect(202); await settle();
      const list = (await call('get', `pipelines/${p.id}/runs`).expect(200)).body; expect(list.map((x: any) => [x.number, x.trigger])).toEqual([[2, 'retry'], [1, 'manual']]);
      const ok = await start(p.id); await call('post', `pipeline-runs/${ok.id}/retry`, dev).expect(202); await settle();
      let release!: () => void; t.agent.ciGate = new Promise<void>((x) => { release = x; });
      const live = (await call('post', `pipelines/${p.id}/runs`, dev, {}).expect(202)).body; await call('post', `pipeline-runs/${live.id}/retry`, dev).expect(409); release(); await settle();
    });
    it('keeps only the most recent runs', async () => {
      const p = await mk(); t.runner.opts.keepRuns = 3; for (let i = 0; i < 5; i++) await start(p.id);
      expect((await call('get', `pipelines/${p.id}/runs`).expect(200)).body.map((x: any) => x.number)).toEqual([5, 4, 3]); expect(t.agent.ciRemoved.length).toBeGreaterThanOrEqual(5);
    });
  });

  describe('images and deployments', () => {
    const app = async (over: any = {}) => (await call('post', 'apps', dev, { name: 'Shop', sourceType: 'image', image: 'nginx:1.27', port: 3000, ...over }).expect(201)).body;
    it('builds an image from the workspace and deploys it to the linked application', async () => {
      const a = await app(); const p = await mk(`steps:\n  - { id: test, image: n, run: x }\n  - { id: img, uses: build-image, with: { context: app, dockerfile: Dockerfile.prod, args: { V: 7 } } }\n  - { id: ship, uses: deploy }`, { appId: a.id });
      const r = await start(p.id); const d = await detail(r.id); await t.deploy.whenIdle();
      expect(d.status).toBe('succeeded'); expect(d.imageRef).toBe('panel/ci-shop-ci:1'); expect(statuses(d)).toEqual(['checkout:succeeded', 'test:succeeded', 'img:succeeded', 'ship:succeeded']);
      expect(t.agent.ciBuilds[0]).toMatchObject({ tag: 'panel/ci-shop-ci:1', context: 'app', dockerfile: 'Dockerfile.prod', buildArgs: { V: '7' }, run: t.agent.ciSteps[0].run });
      const run = t.agent.runs.find((x) => x.image === 'panel/ci-shop-ci:1'); expect(run).toBeTruthy(); expect(t.agent.pulls).not.toContain('panel/ci-shop-ci:1'); // a local image is never pulled
      const deps = (await call('get', `apps/${a.id}`).expect(200)).body; expect(deps.status).toBe('running');
      expect(d.deploymentId).toBeTruthy(); expect(await log(r.id, 3)).toMatch(/Deployment #1/);
    });
    it('the deployment it makes says which commit was built', async () => {
      const a = await app(); const p = await mk(`steps:\n  - { id: img, uses: build-image }\n  - { id: ship, uses: deploy }`, { appId: a.id });
      t.agent.ciHandler = (s) => (s.script.includes('panel-commit') ? { lines: ['panel-commit ' + 'c'.repeat(40), 'panel-subject Ship the checkout'] } : {});
      const r = await start(p.id); const d = await detail(r.id); await t.deploy.whenIdle();
      const dep = (await call('get', `deployments/${d.deploymentId}`, dev).expect(200)).body; expect(dep).toMatchObject({ trigger: 'pipeline', commit: 'c'.repeat(40), commitSubject: 'Ship the checkout' });
    });
    it('a failed deployment fails the run and leaves the previous version running', async () => {
      const a = await app(); const p = await mk(`steps:\n  - { id: img, uses: build-image }\n  - { id: ship, uses: deploy }`, { appId: a.id });
      await start(p.id); await t.deploy.whenIdle(); const before = (await call('get', `apps/${a.id}`).expect(200)).body.currentDeploymentId;
      t.agent.nextState = { state: 'exited', restartCount: 0 }; const r = await start(p.id); await t.deploy.whenIdle(); const d = await detail(r.id);
      expect(d.status).toBe('failed'); expect(d.steps.find((s: any) => s.id === 'ship').status).toBe('failed'); expect((await call('get', `apps/${a.id}`).expect(200)).body.currentDeploymentId).toBe(before);
    });
    it('fails clearly when there is nothing to build, no application, or the build breaks', async () => {
      const noApp = await mk(`steps:\n  - { id: img, uses: build-image }\n  - { id: ship, uses: deploy }`, { name: 'No app' });
      expect((await detail((await start(noApp.id)).id)).steps[2].error).toMatch(/not linked to an application/);
      t.agent.ciBuildResult = { ok: false, error: 'failed to solve: dockerfile parse error' };
      const a = await app({ name: 'Other' }); const p = await mk(`steps:\n  - { id: img, uses: build-image }\n  - { id: ship, uses: deploy }`, { name: 'Broken', appId: a.id });
      const d = await detail((await start(p.id)).id); expect(d.status).toBe('failed'); expect(d.steps[1].error).toMatch(/dockerfile parse error/); expect(d.steps[2].status).toBe('skipped');
      const c = await app({ name: 'Compose', sourceType: 'compose', image: undefined, port: undefined, compose: 'services:\n  web:\n    image: nginx\n' });
      await call('patch', `pipelines/${p.id}`, dev, { appId: c.id }).expect(400);
    });
  });

  describe('approvals', () => {
    const YAML = `steps:\n  - { id: test, image: n, run: test }\n  - { id: gate, uses: approval, with: { message: Ship to production? } }\n  - { id: ship, image: n, run: ship }\n  - { id: alert, image: n, run: alert, if: failure }`;
    it('waits at the gate, keeps the workspace, and resumes after approval', async () => {
      const p = await mk(YAML); const r = await start(p.id); let d = await detail(r.id);
      expect(d.status).toBe('waiting_approval'); expect(statuses(d)).toEqual(['checkout:succeeded', 'test:succeeded', 'gate:waiting', 'ship:pending', 'alert:pending']); expect(await log(r.id, 2)).toContain('Ship to production?');
      expect(t.agent.ciRemoved).toEqual([]); // the workspace is still there for the later steps
      await call('post', `pipeline-runs/${r.id}/approve`, viewer).expect(403);
      await call('post', `pipeline-runs/${r.id}/approve`, dev).expect(200); await settle(); d = await detail(r.id);
      expect(d.status).toBe('succeeded'); expect(statuses(d)).toEqual(['checkout:succeeded', 'test:succeeded', 'gate:succeeded', 'ship:succeeded', 'alert:skipped']); expect(d.steps[2].decidedBy).toBeTruthy();
      expect(new Set(t.agent.ciSteps.map((s: any) => s.run)).size).toBe(1); expect(t.agent.ciRemoved).toHaveLength(1);
      await call('post', `pipeline-runs/${r.id}/approve`, dev).expect(409);
    });
    it('a rejection fails the run and still runs `if: failure` steps', async () => {
      const p = await mk(YAML); const r = await start(p.id); await call('post', `pipeline-runs/${r.id}/reject`, dev).expect(200); await settle(); const d = await detail(r.id);
      expect(d.status).toBe('failed'); expect(d.error).toMatch(/gate: Rejected/); expect(statuses(d)).toEqual(['checkout:succeeded', 'test:succeeded', 'gate:failed', 'ship:skipped', 'alert:succeeded']);
    });
    it('a run waiting for approval does not block its pipeline from other work and can be canceled', async () => {
      const p = await mk(YAML); const r = await start(p.id); const r2 = await start(p.id);
      expect((await detail(r2.id)).status).toBe('waiting_approval');
      await call('post', `pipeline-runs/${r.id}/cancel`, dev).expect(200); const d = await detail(r.id);
      expect(d.status).toBe('canceled'); expect(d.steps.filter((s: any) => ['pending', 'waiting'].includes(s.status))).toEqual([]); expect(t.agent.ciRemoved).toContain([...t.pipelineRepo.runs.values()].find((x) => x.id === r.id)!.key);
    });
  });

  describe('cancel', () => {
    it('stops a running run: asks the agent to kill the step and skips the rest', async () => {
      const p = await mk(`steps:\n  - { id: a, image: n, run: a }\n  - { id: b, image: n, run: b }`); let release!: () => void; t.agent.ciGate = new Promise<void>((r) => { release = r; });
      const r = (await call('post', `pipelines/${p.id}/runs`, dev, {}).expect(202)).body; await new Promise((x) => setTimeout(x, 30));
      await call('post', `pipeline-runs/${r.id}/cancel`, dev).expect(200); expect(t.agent.ciCanceled).toHaveLength(1);
      release(); await settle(); const d = await detail(r.id); expect(d.status).toBe('canceled'); expect(d.steps.every((s: any) => ['canceled', 'skipped'].includes(s.status))).toBe(true);
      expect(t.agent.ciSteps).toHaveLength(1); // nothing after the cancel ran
    });
    it('cancels a queued run without ever starting it, and ignores finished runs', async () => {
      const p = await mk(); let release!: () => void; t.agent.ciGate = new Promise<void>((r) => { release = r; });
      const a = (await call('post', `pipelines/${p.id}/runs`, dev, {}).expect(202)).body; const b = (await call('post', `pipelines/${p.id}/runs`, dev, {}).expect(202)).body; await new Promise((x) => setTimeout(x, 30));
      await call('post', `pipeline-runs/${b.id}/cancel`, dev).expect(200); release(); await settle();
      expect((await detail(b.id)).status).toBe('canceled'); expect((await detail(a.id)).status).toBe('succeeded');
      expect((await call('post', `pipeline-runs/${a.id}/cancel`, dev).expect(200)).body.status).toBe('succeeded');
    });
  });

  describe('notifications', () => {
    it('posts to a webhook with the outcome, masks secrets in the message, and a failing webhook does not fail the run', async () => {
      const p = await mk(`steps:\n  - { id: t, image: n, run: t }\n  - { id: tell, uses: notify, if: always, with: { webhook: 'https://hooks.example.com/x', message: 'done with sk-live-123456' } }`);
      await call('put', `pipelines/${p.id}/secrets/KEY`, dev, { value: 'sk-live-123456' }).expect(200);
      t.agent.ciHandler = (s) => (s.script === 't' ? { exitCode: 1 } : {});
      let d = await detail((await start(p.id)).id);
      expect(d.status).toBe('failed'); expect(t.hooks.posts[0]).toMatchObject({ url: 'https://hooks.example.com/x', body: { event: 'pipeline.run', run: { number: 1, status: 'failed' }, pipeline: { slug: 'shop-ci' } } }); expect(JSON.stringify(t.hooks.posts)).not.toContain('sk-live');
      t.hooks.status = 500; t.agent.ciHandler = () => ({ }); d = await detail((await start(p.id)).id);
      expect(d.status).toBe('succeeded'); expect(d.steps[2]).toMatchObject({ status: 'failed', error: 'the webhook answered 500' });
    });
    it('refuses private webhook targets', async () => {
      const p = await mk(`steps:\n  - { id: tell, uses: notify, with: { webhook: 'http://169.254.169.254/latest' } }`); t.hooks.guardError = 'that address is on a private network';
      const d = await detail((await start(p.id)).id); expect(d.steps[1].error).toMatch(/webhook refused: that address is on a private network/); expect(t.hooks.posts).toEqual([]);
    });
  });

  describe('webhooks', () => {
    const PUSH = (over: any = {}) => ({ ref: 'refs/heads/main', after: 'a'.repeat(40), head_commit: { message: 'fix: the thing\n\nlong body' }, ...over });
    const sign = (secret: string, body: string) => 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
    const gh = (id: string, secret: string, payload: any, ev = 'push', sig?: string) => { const body = JSON.stringify(payload); return request(http).post(`/api/hooks/pipelines/${id}`).set('content-type', 'application/json').set('x-github-event', ev).set('x-hub-signature-256', sig ?? sign(secret, body)).send(body); };
    const PUSHY = `on: { push: { branches: [main, 'release/*'] } }\n` + GOOD;

    it('GitHub: verifies the HMAC over the exact bytes, answers ping, and starts a run for a matching push', async () => {
      const p = await mk(PUSHY, { provider: 'github' });
      await gh(p.id, p.webhookSecret, {}, 'ping').expect(202).expect((r) => expect(r.body.reason).toBe('pong'));
      await gh(p.id, 'wrong-secret', PUSH()).expect(401); await gh(p.id, p.webhookSecret, PUSH(), 'push', 'sha256=00').expect(401); await gh(p.id, p.webhookSecret, PUSH(), 'push', 'nonsense').expect(401);
      await request(http).post(`/api/hooks/pipelines/${p.id}`).set('x-github-event', 'push').send(PUSH()).expect(401); // no signature
      expect(t.pipelineRepo.runs.size).toBe(0);
      const ok = await gh(p.id, p.webhookSecret, PUSH()).expect(202); expect(ok.body).toEqual({ triggered: true, run: 1 }); await settle();
      const run = [...t.pipelineRepo.runs.values()][0]; expect(run).toMatchObject({ trigger: 'webhook', ref: 'refs/heads/main', commitSha: 'a'.repeat(40), commitMessage: 'fix: the thing', actorId: null, status: 'succeeded' });
      expect(t.agent.ciSteps[0].env.PANEL_FETCH).toBe('a'.repeat(40)); expect(t.agent.ciSteps[1].env.PANEL_COMMIT).toBe('a'.repeat(40));
    });
    it('ignores other events, other branches, deletions, tags and a repeated delivery', async () => {
      const p = await mk(PUSHY, { provider: 'github' }); const why = async (payload: any, ev = 'push') => (await gh(p.id, p.webhookSecret, payload, ev).expect(202)).body.reason;
      expect(await why({}, 'issues')).toMatch(/ignored issues/); expect(await why(PUSH({ ref: 'refs/heads/feature/x' }))).toMatch(/not in the push filter/);
      expect(await why(PUSH({ ref: 'refs/tags/v1' }))).toMatch(/not a branch/); expect(await why(PUSH({ deleted: true }))).toMatch(/deleted/); expect(await why(PUSH({ after: '0'.repeat(40) }))).toMatch(/deleted/);
      expect(t.pipelineRepo.runs.size).toBe(0);
      expect((await gh(p.id, p.webhookSecret, PUSH({ ref: 'refs/heads/release/1.0' })).expect(202)).body.triggered).toBe(true); await settle();
      expect(await why(PUSH({ ref: 'refs/heads/release/1.0' }))).toMatch(/already received/); expect(t.pipelineRepo.runs.size).toBe(1);
      await gh(p.id, p.webhookSecret, PUSH({ after: 'not-a-sha' })).expect(400);
    });
    it('a pipeline without a push trigger, or a disabled one, never runs from a webhook', async () => {
      const a = await mk(GOOD, { provider: 'github', name: 'No push' }); expect((await gh(a.id, a.webhookSecret, PUSH()).expect(202)).body.reason).toMatch(/does not run on pushes/);
      const b = await mk(PUSHY, { provider: 'github', name: 'Off' }); await call('patch', `pipelines/${b.id}`, dev, { enabled: false }).expect(200); expect((await gh(b.id, b.webhookSecret, PUSH()).expect(202)).body.reason).toMatch(/turned off/);
      expect(t.pipelineRepo.runs.size).toBe(0);
    });
    it('GitLab: compares the token and only accepts push hooks', async () => {
      const p = await mk(PUSHY, { provider: 'gitlab' }); const gl = (token: string, ev: string, body: any) => request(http).post(`/api/hooks/pipelines/${p.id}`).set('x-gitlab-token', token).set('x-gitlab-event', ev).send(body);
      await gl('wrong', 'Push Hook', {}).expect(401); expect((await gl(p.webhookSecret, 'Merge Request Hook', {}).expect(202)).body.triggered).toBe(false);
      const r = await gl(p.webhookSecret, 'Push Hook', { ref: 'refs/heads/main', checkout_sha: 'b'.repeat(40), commits: [{ message: 'first' }, { message: 'last one' }] }).expect(202); expect(r.body.triggered).toBe(true); await settle();
      expect([...t.pipelineRepo.runs.values()][0]).toMatchObject({ commitSha: 'b'.repeat(40), commitMessage: 'last one' });
    });
    it('generic: a shared token, a body with ref and sha', async () => {
      const p = await mk(PUSHY); const g = (token: string, body: any) => request(http).post(`/api/hooks/pipelines/${p.id}`).set('x-panel-token', token).send(body);
      await g('nope', {}).expect(401); await g(p.webhookSecret.slice(0, -1) + (p.webhookSecret.endsWith('0') ? '1' : '0'), {}).expect(401); // one character off (never the real secret)
      expect((await g(p.webhookSecret, { ref: 'refs/heads/main', sha: 'c'.repeat(40) }).expect(202)).body.triggered).toBe(true);
    });
    it('the scheme is fixed by the pipeline, so a sender cannot downgrade to a weaker one', async () => {
      const p = await mk(PUSHY, { provider: 'github' });
      await request(http).post(`/api/hooks/pipelines/${p.id}`).set('x-panel-token', p.webhookSecret).set('x-gitlab-token', p.webhookSecret).set('x-github-event', 'push').send(PUSH()).expect(401);
    });
    it('rotating the secret invalidates the old one; unknown pipelines are 404', async () => {
      const p = await mk(PUSHY, { provider: 'gitlab' }); const r = (await call('post', `pipelines/${p.id}/webhook/rotate`).expect(200)).body;
      await request(http).post(`/api/hooks/pipelines/${p.id}`).set('x-gitlab-token', p.webhookSecret).set('x-gitlab-event', 'Push Hook').send({}).expect(401);
      await request(http).post(`/api/hooks/pipelines/${p.id}`).set('x-gitlab-token', r.webhookSecret).set('x-gitlab-event', 'Push Hook').send({ ref: 'refs/heads/main', checkout_sha: 'd'.repeat(40) }).expect(202);
      await request(http).post('/api/hooks/pipelines/00000000-0000-4000-8000-000000000000').send({}).expect(404);
    });
    it('refuses to queue without limit', async () => {
      const p = await mk(PUSHY, { provider: 'gitlab' }); let release!: () => void; t.agent.ciGate = new Promise<void>((r) => { release = r; });
      for (let i = 0; i < 21; i++) await request(http).post(`/api/hooks/pipelines/${p.id}`).set('x-gitlab-token', p.webhookSecret).set('x-gitlab-event', 'Push Hook').send({ ref: 'refs/heads/main', checkout_sha: i.toString(16).padStart(40, '1') }).expect(202);
      await request(http).post(`/api/hooks/pipelines/${p.id}`).set('x-gitlab-token', p.webhookSecret).set('x-gitlab-event', 'Push Hook').send({ ref: 'refs/heads/main', checkout_sha: 'f'.repeat(40) }).expect(409);
      release(); await settle();
    });
  });

  describe('schedules', () => {
    it('starts one run when the schedule fires and not again for the same minute', async () => {
      const p = await mk(`on: { schedule: '30 3 * * *' }\n` + GOOD);
      expect(await t.pipelines.tick(new Date('2026-03-01T03:29:30Z'))).toEqual({ started: 0 });
      expect(await t.pipelines.tick(new Date('2026-03-01T03:30:10Z'))).toEqual({ started: 1 }); await settle();
      expect(await t.pipelines.tick(new Date('2026-03-01T03:30:50Z'))).toEqual({ started: 0 });
      expect(await t.pipelines.tick(new Date('2026-03-02T03:31:20Z'))).toEqual({ started: 1 }); await settle(); // a late tick still fires
      expect((await call('get', `pipelines/${p.id}/runs`).expect(200)).body.map((r: any) => r.trigger)).toEqual(['schedule', 'schedule']);
    });
    it('skips disabled pipelines and pipelines without a schedule', async () => {
      const a = await mk(`on: { schedule: '* * * * *' }\n` + GOOD, { name: 'Off' }); await call('patch', `pipelines/${a.id}`, dev, { enabled: false }).expect(200); await mk(GOOD, { name: 'None' });
      expect(await t.pipelines.tick(new Date('2026-03-01T03:30:10Z'))).toEqual({ started: 0 });
    });
  });

  describe('restart recovery', () => {
    it('fails a run that was running when the panel stopped, and keeps queued and waiting runs', async () => {
      const p = await mk(`steps:\n  - { id: a, image: n, run: a }\n  - { id: g, uses: approval }`);
      const waiting = await start(p.id); expect((await detail(waiting.id)).status).toBe('waiting_approval');
      const run = await t.pipelineRepo.createRun({ pipelineId: p.id, number: 99, key: 'deadbeef00', trigger: 'manual', ref: 'main', commitSha: null, commitMessage: null, actorId: null, yaml: p.yaml }, [{ stepId: 'a', name: 'a', kind: 'run' }]);
      await t.pipelineRepo.updateRun(run.id, { status: 'running' }); const [st] = await t.pipelineRepo.listSteps(run.id); await t.pipelineRepo.updateStep(st.id, { status: 'running' });
      await t.runner.onModuleInit(); await settle();
      expect((await detail(run.id))).toMatchObject({ status: 'failed', error: 'Interrupted by a panel restart' }); expect((await detail(run.id)).steps[0].status).toBe('failed'); expect(t.agent.ciRemoved).toContain('deadbeef00');
      expect((await detail(waiting.id)).status).toBe('waiting_approval');
    });
  });
});
