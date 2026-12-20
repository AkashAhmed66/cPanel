import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { duration, emptyStep, isActive, moveStep, nextStepId, parseModel, shortSha, toYaml, webhookUrl, type BuilderModel } from './pipelines';

const STARTER = `version: 1
on:
  push:
    branches: [main, 'release/*']
  manual: true
  schedule: '0 3 * * *'
env:
  NODE_ENV: test
steps:
  - id: test
    name: Unit tests
    image: node:20-alpine
    run: |
      npm ci
      npm test
    workdir: app
    env: { LEVEL: 3 }
    secrets: [NPM_TOKEN]
    cache:
      - { name: npm, path: node_modules }
    timeout: 600
    memory: 1024
    network: false
  - id: image
    uses: build-image
    with: { context: app, dockerfile: Dockerfile.prod }
  - id: approve
    uses: approval
    with: { message: Ship it? }
  - id: ship
    uses: deploy
    continue-on-error: true
  - id: tell
    uses: notify
    if: failure
    with: { webhook: 'https://hooks.example.com/x', message: Failed }
`;

describe('builder model', () => {
  const parsed = (t: string) => { const r = parseModel(t); if (!r.ok) throw new Error(r.error); return r.model; };

  it('reads every step type and trigger', () => {
    const m = parsed(STARTER);
    expect(m.pushBranches).toEqual(['main', 'release/*']); expect(m.schedule).toBe('0 3 * * *'); expect(m.manual).toBe(true); expect(m.env).toEqual({ NODE_ENV: 'test' });
    expect(m.steps.map((s) => s.kind)).toEqual(['run', 'build-image', 'approval', 'deploy', 'notify']);
    expect(m.steps[0]).toMatchObject({ id: 'test', name: 'Unit tests', workdir: 'app', secrets: ['NPM_TOKEN'], timeout: 600, memory: 1024, network: false, cache: [{ name: 'npm', path: 'node_modules' }], env: { LEVEL: '3' } });
    expect(m.steps[0].run).toBe('npm ci\nnpm test\n');
    expect(m.steps[1]).toMatchObject({ context: 'app', dockerfile: 'Dockerfile.prod' }); expect(m.steps[2].message).toBe('Ship it?'); expect(m.steps[3].continueOnError).toBe(true);
    expect(m.steps[4]).toMatchObject({ condition: 'failure', webhook: 'https://hooks.example.com/x', message: 'Failed' });
  });
  it('round-trips: text → model → text → model gives the same model', () => {
    const m1 = parsed(STARTER); const t2 = toYaml(m1); const m2 = parsed(t2);
    expect(m2).toEqual(m1); expect(toYaml(m2)).toBe(t2); // and the second text is stable
  });
  it('writes only what differs from the defaults and keeps multi-line scripts readable', () => {
    const m: BuilderModel = { pushBranches: ['main'], manual: true, schedule: '', env: {}, checkout: true, steps: [{ ...emptyStep('run', 'build'), image: 'alpine:3.20', run: 'echo one\necho two\n' }] };
    const y = toYaml(m); const doc = YAML.parse(y);
    expect(doc).toEqual({ version: 1, on: { push: { branches: ['main'] }, manual: true }, steps: [{ id: 'build', image: 'alpine:3.20', run: 'echo one\necho two\n' }] });
    expect(y).toContain('run: |'); expect(y).not.toMatch(/timeout|memory|network|cache|secrets|if:|continue-on-error/);
  });
  it('keeps manual: false and checkout: false when set', () => {
    const doc = YAML.parse(toYaml({ pushBranches: [], manual: false, schedule: ' 5 4 * * * ', env: { A: '1' }, checkout: false, steps: [emptyStep('approval', 'approval')] }));
    expect(doc).toMatchObject({ on: { manual: false, schedule: '5 4 * * *' }, checkout: false, env: { A: '1' } }); expect(doc.on.push).toBeUndefined();
  });
  it('reports text it cannot turn into a form instead of throwing', () => {
    for (const bad of ['steps: [', '- a\n- b', '', 'steps:\n  - 5', 'steps:\n  - { id: a, uses: launch }']) { const r = parseModel(bad); expect(r.ok).toBe(false); }
  });
  it('treats a missing steps list as an empty form', () => { expect(parsed('version: 1\non: { manual: true }\n').steps).toEqual([]); });
});

describe('helpers', () => {
  it('picks unused step ids', () => {
    expect(nextStepId([], 'run')).toBe('step-1'); expect(nextStepId([{ id: 'step-1' }], 'run')).toBe('step-2');
    expect(nextStepId([], 'deploy')).toBe('deploy'); expect(nextStepId([{ id: 'deploy' }], 'deploy')).toBe('deploy-2'); expect(nextStepId([], 'build-image')).toBe('image');
  });
  it('moves steps within bounds only', () => {
    expect(moveStep([1, 2, 3], 0, 1)).toEqual([2, 1, 3]); expect(moveStep([1, 2, 3], 2, 0)).toEqual([3, 1, 2]); expect(moveStep([1, 2, 3], 0, -1)).toEqual([1, 2, 3]); expect(moveStep([1, 2, 3], 2, 3)).toEqual([1, 2, 3]);
  });
  it('formats durations and commits', () => {
    const now = new Date('2026-01-01T00:10:00Z').getTime();
    expect(duration('2026-01-01T00:09:55Z', '2026-01-01T00:10:00Z')).toBe('5s'); expect(duration('2026-01-01T00:00:00Z', null, now)).toBe('10m 0s'); expect(duration('2026-01-01T00:00:00Z', '2026-01-01T02:05:00Z')).toBe('2h 5m'); expect(duration(null, null)).toBe('—');
    expect(shortSha('0123456789abcdef')).toBe('0123456'); expect(shortSha(null)).toBe('');
  });
  it('knows which runs are still going', () => {
    for (const s of ['queued', 'running', 'waiting_approval'] as const) expect(isActive(s)).toBe(true);
    for (const s of ['succeeded', 'failed', 'canceled'] as const) expect(isActive(s)).toBe(false);
  });
  it('builds the webhook address', () => { expect(webhookUrl('https://panel.example.com/', '/api/hooks/pipelines/x')).toBe('https://panel.example.com/api/hooks/pipelines/x'); });
});
