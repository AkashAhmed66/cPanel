import type { OpenAPIObject } from '@nestjs/swagger';
import { listRoutes } from './routes';

const TITLES: Record<string, string> = {
  auth: 'Authentication', users: 'Users & roles', roles: 'Users & roles', tokens: 'API tokens', apps: 'Applications', deployments: 'Applications', registries: 'Registries', databases: 'Databases', tools: 'Databases',
  domains: 'Domains', dns: 'DNS', ssl: 'Certificates', certificates: 'Certificates', nginx: 'NGINX', mail: 'Email', pipelines: 'CI/CD', 'pipeline-runs': 'CI/CD', hooks: 'CI/CD', docker: 'Docker', files: 'File manager',
  terminal: 'Terminal', backups: 'Backups', server: 'Server', audit: 'Audit log', health: 'Health',
};

/**
 * Adds what the framework cannot know to the generated OpenAPI document: who may call each operation, how to authenticate, and a tag per area.
 * Request bodies are JSON objects validated by the server; their fields are listed in docs/api.md.
 */
export function enrichOpenApi(doc: OpenAPIObject, app: { get: (t: any) => any }): OpenAPIObject {
  const routes = new Map(listRoutes(app).map((r) => [`${r.method.toLowerCase()} ${'/api' + r.path.replace(/:([A-Za-z]+)/g, '{$1}')}`, r]));
  doc.components = { ...(doc.components ?? {}), securitySchemes: {
    session: { type: 'apiKey', in: 'cookie', name: 'sid', description: 'The session cookie set by POST /api/auth/login (the panel\'s own pages use this).' },
    token: { type: 'http', scheme: 'bearer', description: 'An API token created under Settings → API tokens: `Authorization: Bearer pnl_…`. Limited to the permissions it was created with and rate limited per token (X-RateLimit-* headers, 429 with Retry-After).' },
  } };
  doc.info.description = 'Everything the panel does is available here. Authenticate with an API token (`Authorization: Bearer pnl_…`) or the session cookie. Each operation lists the permission it needs (`x-required-permission`); an API token must have been created with that permission. Operations marked `x-session-only` (sign-in, account, tokens, terminal) are never available to tokens. Errors are `{ "error": { "code", "message" } }`.';
  const tags = new Set<string>();
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(item as Record<string, any>)) {
      const r = routes.get(`${method} ${path}`); if (!r || !op || typeof op !== 'object') continue;
      const seg = r.path.split('/').filter(Boolean)[0] ?? 'other'; const tag = TITLES[seg] ?? seg; tags.add(tag);
      op.tags = [tag]; op.summary ??= `${r.method} ${r.path}`;
      if (r.isPublic) { op.security = []; op['x-public'] = true; }
      else { op.security = r.sessionOnly ? [{ session: [] }] : [{ session: [] }, { token: [] }]; if (r.perm) op['x-required-permission'] = r.perm; else op['x-required-permission'] = null; if (r.sessionOnly) op['x-session-only'] = true; }
      op.responses ??= {}; const add = (c: string, d: string) => { op.responses[c] ??= { description: d }; };
      if (!r.isPublic) { add('401', 'Not authenticated'); if (r.perm || r.sessionOnly) add('403', 'The caller lacks the required permission'); if (!r.sessionOnly) add('429', 'Rate limit exceeded (API tokens)'); }
      if (['post', 'put', 'patch'].includes(method) && !op.requestBody) op.requestBody = { required: false, content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } };
      add('400', 'The request was refused: the message says why');
    }
  }
  doc.tags = [...tags].sort().map((name) => ({ name }));
  return doc;
}
