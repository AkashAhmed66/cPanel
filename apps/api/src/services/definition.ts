import { z } from 'zod';

/**
 * Service definitions describe a containerised service (a database engine today, mail components later) as data:
 * image, versions, ports, environment, health check, connection string and capabilities. They are loaded from YAML,
 * validated strictly, and rendered with a tiny `${var}` substitution (no expressions, no evaluation), so adding an engine
 * never needs new provisioning code.
 */

/** Variables a definition may reference. Anything else is rejected at load time. */
export const TEMPLATE_VARS = ['rootPassword', 'rootUser', 'database', 'name', 'user', 'password', 'host', 'port'] as const;
export type TemplateVar = (typeof TEMPLATE_VARS)[number];

const ID_RE = /^[a-z][a-z0-9-]{1,30}$/;
const IMAGE_RE = /^[a-z0-9][a-z0-9._/-]{0,200}$/; // repository only; the tag comes from `versions`
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_.]{0,127}$/;
const VAR_RE = /\$\{([A-Za-z]+)\}/g;

function varsIn(s: string): string[] { return [...s.matchAll(VAR_RE)].map((m) => m[1]); }
const templated = (what: string) => z.string().max(2000).superRefine((s, ctx) => {
  for (const v of varsIn(s)) if (!(TEMPLATE_VARS as readonly string[]).includes(v)) ctx.addIssue({ code: 'custom', message: `${what} uses unknown variable \${${v}}` });
  if (/\$\{(?![A-Za-z]+\})/.test(s)) ctx.addIssue({ code: 'custom', message: `${what} contains a malformed \${...}` });
});

export const definitionSchema = z.object({
  id: z.string().regex(ID_RE),
  name: z.string().min(1).max(60),
  kind: z.enum(['database', 'service']).default('database'),
  category: z.enum(['relational', 'document', 'keyvalue', 'analytics', 'search']),
  description: z.string().max(300).default(''),
  image: z.string().regex(IMAGE_RE),
  versions: z.array(z.string().regex(VERSION_RE)).min(1).max(12),
  defaultVersion: z.string().regex(VERSION_RE),
  port: z.number().int().min(1).max(65535),
  rootUser: z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/),
  /** Does the engine take an initial database name at creation? */
  database: z.boolean().default(false),
  dataPath: z.string().regex(/^\/[A-Za-z0-9_./-]{1,200}$/),
  env: z.record(z.string().regex(ENV_KEY_RE), templated('env')).default({}),
  /** Optional command (argv). Use ["sh","-c","..."] when an environment variable must be expanded. */
  command: z.array(templated('command')).max(10).default([]),
  healthcheck: z.object({
    test: z.array(templated('healthcheck')).min(2).max(8).refine((t) => t[0] === 'CMD' || t[0] === 'CMD-SHELL', 'test must start with CMD or CMD-SHELL'),
    interval: z.number().int().min(2).max(120).default(10), timeout: z.number().int().min(1).max(60).default(5),
    retries: z.number().int().min(1).max(30).default(6), startPeriod: z.number().int().min(0).max(300).default(20),
  }),
  resources: z.object({ memoryMb: z.number().int().min(64).max(65536), minMemoryMb: z.number().int().min(32).max(65536), nofile: z.number().int().min(0).max(1048576).default(0) }),
  connection: z.object({ template: templated('connection template'), envName: z.string().regex(ENV_KEY_RE) }),
  capabilities: z.object({
    /** sql = the panel can create/drop users and databases with the engine's own SQL; none = a single admin credential. */
    users: z.enum(['none', 'sql']),
    /** logical = online dump/restore through the engine's tools; volume = cold copy of the data volume. */
    backup: z.enum(['logical', 'volume']),
  }),
}).strict().superRefine((d, ctx) => {
  if (!d.versions.includes(d.defaultVersion)) ctx.addIssue({ code: 'custom', path: ['defaultVersion'], message: 'defaultVersion must be one of versions' });
  if (d.resources.minMemoryMb > d.resources.memoryMb) ctx.addIssue({ code: 'custom', path: ['resources'], message: 'minMemoryMb cannot exceed the default memoryMb' });
  if (new Set(d.versions).size !== d.versions.length) ctx.addIssue({ code: 'custom', path: ['versions'], message: 'duplicate versions' });
  // the root credentials must actually reach the engine
  if (!Object.values(d.env).some((v) => v.includes('${rootPassword}')) && !d.command.some((c) => c.includes('rootPassword'))) ctx.addIssue({ code: 'custom', path: ['env'], message: 'no env entry uses ${rootPassword}' });
  if (d.database && !JSON.stringify(d.env).includes('${database}')) ctx.addIssue({ code: 'custom', path: ['env'], message: 'database: true but no env entry uses ${database}' });
});
export type ServiceDefinition = z.infer<typeof definitionSchema>;

/** Substitutes ${var}. Unknown or missing variables are an error, never an empty string. */
export function render(template: string, vars: Partial<Record<TemplateVar, string | number>>, opts: { encode?: TemplateVar[] } = {}): string {
  return template.replace(VAR_RE, (_m, name: string) => {
    const v = vars[name as TemplateVar];
    if (v === undefined || v === null) throw new Error(`Missing value for \${${name}}`);
    return opts.encode?.includes(name as TemplateVar) ? encodeURIComponent(String(v)) : String(v);
  });
}

export interface RenderedService {
  image: string; env: Record<string, string>; command: string[];
  healthcheck: { test: string[]; intervalSec: number; timeoutSec: number; retries: number; startPeriodSec: number };
}

/** Everything needed to start a container for this definition. */
export function renderService(d: ServiceDefinition, version: string, vars: { rootPassword: string; database?: string; name: string }): RenderedService {
  if (!d.versions.includes(version)) throw new Error(`${d.name} version ${version} is not available`);
  const v = { rootPassword: vars.rootPassword, rootUser: d.rootUser, database: vars.database ?? '', name: vars.name, port: d.port };
  return {
    image: `${d.image}:${version}`,
    env: Object.fromEntries(Object.entries(d.env).map(([k, t]) => [k, render(t, v)])),
    command: d.command.map((c) => render(c, v)),
    healthcheck: { test: d.healthcheck.test.map((t) => render(t, v)), intervalSec: d.healthcheck.interval, timeoutSec: d.healthcheck.timeout, retries: d.healthcheck.retries, startPeriodSec: d.healthcheck.startPeriod },
  };
}

/** Connection string for a user. User and password are URL-encoded so any character is safe. */
export function connectionString(d: ServiceDefinition, c: { user: string; password: string; host: string; port: number; database?: string }): string {
  return render(d.connection.template, { user: c.user, password: c.password, host: c.host, port: c.port, database: c.database ?? '' }, { encode: ['user', 'password'] });
}
