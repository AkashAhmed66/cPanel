import YAML from 'yaml';
import { z } from 'zod';
import { parseCron } from './cron';
import type { StepKind } from './types';

/**
 * A pipeline is a YAML document. It is validated strictly (unknown keys are errors, not silently ignored), because a typo such as
 * `timeout_seconds` that does nothing is worse than a refusal.
 */
export const MAX_YAML_BYTES = 64 * 1024;
const ID_RE = /^[a-z][a-z0-9-]{0,30}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const IMAGE_RE = /^[a-z0-9][a-z0-9._/:@-]{0,200}$/;
const PATH_RE = /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,120}$/;
/** Variables the runner sets; a pipeline cannot override them, so a script can trust them. */
export const RESERVED_ENV = new Set(['CI', 'PANEL_CI', 'PANEL_PIPELINE', 'PANEL_RUN_NUMBER', 'PANEL_COMMIT', 'PANEL_BRANCH', 'PANEL_REF']);

const relPath = z.string().regex(PATH_RE, 'use a relative path made of letters, digits and . _ - /').refine((p) => !p.split('/').includes('..'), 'a path cannot contain ..');
const envMap = z.record(z.string().regex(ENV_KEY, 'invalid variable name'), z.union([z.string(), z.number(), z.boolean()]).transform(String).pipe(z.string().max(8192)))
  .superRefine((m, ctx) => { for (const k of Object.keys(m)) if (RESERVED_ENV.has(k) || k.startsWith('PANEL_')) ctx.addIssue({ code: 'custom', message: `${k} is set by the runner and cannot be overridden` }); });

const common = {
  id: z.string().regex(ID_RE, 'a step id is lowercase letters, digits and dashes, starting with a letter'),
  name: z.string().max(80).optional(),
  if: z.enum(['success', 'failure', 'always']).default('success'),
  'continue-on-error': z.boolean().default(false),
};

const runStep = z.object({
  ...common,
  image: z.string().regex(IMAGE_RE, 'invalid image'), run: z.string().min(1).max(100_000),
  env: envMap.default({}), secrets: z.array(z.string().regex(SECRET_NAME)).max(50).default([]),
  workdir: relPath.optional(), timeout: z.number().int().min(1).max(14_400).default(3600),
  memory: z.number().int().min(64).max(16_384).default(2048), cpus: z.number().min(0.1).max(16).optional(),
  network: z.boolean().default(true),
  cache: z.array(z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/), path: relPath }).strict()).max(8).default([]),
}).strict();
const buildStep = z.object({
  ...common, uses: z.literal('build-image'),
  with: z.object({ context: relPath.optional(), dockerfile: z.string().regex(PATH_RE).optional(), args: envMap.optional() }).strict().default({}),
}).strict();
const deployStep = z.object({ ...common, uses: z.literal('deploy'), with: z.object({}).strict().default({}) }).strict();
const approvalStep = z.object({ ...common, uses: z.literal('approval'), with: z.object({ message: z.string().max(300).optional() }).strict().default({}) }).strict();
const notifyStep = z.object({
  ...common, uses: z.literal('notify'),
  with: z.object({ webhook: z.string().url().max(500).refine((u) => /^https?:\/\//.test(u), 'a webhook must be http or https'), message: z.string().max(500).optional() }).strict(),
}).strict();

const BY_USES = { 'build-image': buildStep, deploy: deployStep, approval: approvalStep, notify: notifyStep } as const;
type Step = z.infer<typeof runStep> | z.infer<typeof buildStep> | z.infer<typeof deployStep> | z.infer<typeof approvalStep> | z.infer<typeof notifyStep>;
/** Picks the schema from `uses` (or a plain run step), so a mistake is reported against the right step type instead of "invalid input". */
const step = z.unknown().transform((v, ctx): Step => {
  const obj = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  let schema: z.ZodTypeAny = runStep;
  if ('uses' in obj) {
    const found = (BY_USES as Record<string, z.ZodTypeAny>)[String(obj.uses)];
    if (!found) { ctx.addIssue({ code: 'custom', path: ['uses'], message: `unknown step type "${String(obj.uses)}" (use build-image, deploy, approval or notify)` }); return z.NEVER; }
    schema = found;
  } else if (!('run' in obj)) { ctx.addIssue({ code: 'custom', message: 'a step needs either "run" (with an "image") or "uses"' }); return z.NEVER; }
  const r = schema.safeParse(v);
  if (!r.success) { for (const i of r.error.issues) ctx.addIssue({ code: 'custom', path: i.path, message: i.message }); return z.NEVER; }
  return r.data as Step;
});

export const definitionSchema = z.object({
  version: z.literal(1).default(1),
  name: z.string().max(80).optional(),
  on: z.object({
    push: z.object({ branches: z.array(z.string().regex(/^[A-Za-z0-9._\/*-]{1,100}$/)).min(1).max(20) }).strict().optional(),
    manual: z.boolean().default(true),
    schedule: z.string().max(100).optional(),
  }).strict().default({}),
  env: envMap.default({}),
  checkout: z.boolean().default(true),
  steps: z.array(step).min(1).max(50),
}).strict().superRefine((d, ctx) => {
  const seen = new Set<string>();
  d.steps.forEach((s, i) => {
    if (seen.has(s.id)) ctx.addIssue({ code: 'custom', path: ['steps', i, 'id'], message: `duplicate step id "${s.id}"` });
    if (s.id === 'checkout' && d.checkout) ctx.addIssue({ code: 'custom', path: ['steps', i, 'id'], message: '"checkout" is the automatic first step; pick another id (or set checkout: false)' });
    seen.add(s.id);
  });
  if (d.on.schedule) { try { parseCron(d.on.schedule); } catch (e) { ctx.addIssue({ code: 'custom', path: ['on', 'schedule'], message: (e as Error).message }); } }
  const kinds = d.steps.map((s) => ('uses' in s ? s.uses : 'run'));
  const b = kinds.indexOf('build-image'), dep = kinds.indexOf('deploy');
  if (dep >= 0 && (b < 0 || b > dep)) ctx.addIssue({ code: 'custom', path: ['steps', dep], message: 'a deploy step needs a build-image step before it' });
});
export type PipelineDefinition = z.infer<typeof definitionSchema>;
export type StepDefinition = PipelineDefinition['steps'][number];

export class DefinitionError extends Error { constructor(public problems: string[]) { super(problems.join('; ')); } }

export function parseDefinition(text: string): PipelineDefinition {
  if (Buffer.byteLength(text) > MAX_YAML_BYTES) throw new DefinitionError([`the pipeline is larger than ${MAX_YAML_BYTES / 1024} KB`]);
  let raw: unknown;
  try { raw = YAML.parse(text, { maxAliasCount: 20, uniqueKeys: true }); }
  catch (e) { throw new DefinitionError([`not valid YAML: ${(e as Error).message.split('\n')[0]}`]); }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new DefinitionError(['the pipeline must be a YAML mapping with a "steps" list']);
  const r = definitionSchema.safeParse(raw);
  if (!r.success) throw new DefinitionError(r.error.issues.map((i) => `${i.path.length ? i.path.join('.') + ': ' : ''}${i.message}`).slice(0, 12));
  return r.data;
}

export const kindOf = (s: StepDefinition): StepKind => ('uses' in s ? s.uses : 'run');

/** Steps as they will run, including the automatic checkout. */
export function plan(d: PipelineDefinition): { stepId: string; name: string; kind: StepKind; def: StepDefinition | null }[] {
  const out: { stepId: string; name: string; kind: StepKind; def: StepDefinition | null }[] = [];
  if (d.checkout) out.push({ stepId: 'checkout', name: 'Check out source', kind: 'checkout', def: null });
  for (const s of d.steps) out.push({ stepId: s.id, name: s.name ?? s.id, kind: kindOf(s), def: s });
  return out;
}

/** Does `branch` match one of the push filters (`main`, `release/*`, `*`)? */
export function branchMatches(patterns: string[], branch: string): boolean {
  return patterns.some((p) => new RegExp('^' + p.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(branch));
}

export const STARTER_YAML = `version: 1
on:
  push:
    branches: [main]
  manual: true
steps:
  - id: test
    image: node:20-alpine
    run: |
      npm ci
      npm test
    cache:
      - { name: npm, path: node_modules }
  - id: image
    uses: build-image
  - id: ship
    uses: deploy
`;
