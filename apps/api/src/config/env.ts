import { z } from 'zod';

const blank = <T extends z.ZodTypeAny>(t: T) => z.preprocess((v) => (v === '' ? undefined : v), t.optional());

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be >= 32 chars'),
  MASTER_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'MASTER_KEY must be 32 bytes base64'),
  AGENT_URL: z.string().url(),
  AGENT_TOKEN: z.string().min(16),
  PORT: z.coerce.number().default(4000),
  // Phase 3 (all optional; empty strings from compose count as unset)
  ACME_DIRECTORY_URL: blank(z.string().url()),
  ACME_STAGING: blank(z.enum(['true', 'false'])),
  ACME_EMAIL: blank(z.string().email()),
  PANEL_PUBLIC_IP: blank(z.string().max(64)),
  PDNS_API_URL: blank(z.string().url()),
  PDNS_API_KEY: blank(z.string().min(16)),
  // Phase 5 (mail). MAIL_PORT_OFFSET shifts the published mail ports (e.g. 10000 → 10025) for machines where 25/993 are taken.
  MAIL_SERVER_URL: z.string().url().default('http://mail-server:8080'),
  MAIL_PORT_OFFSET: z.coerce.number().int().min(0).max(60000).default(0),
  MAIL_IMAGE: z.string().default('stalwartlabs/stalwart:v1.3.1'),
  WEBMAIL_IMAGE: z.string().default('roundcube/roundcubemail:1.6.11-apache'),
  // Phase 8: where "local" backup targets keep their files (a volume of its own, not the agent's)
  BACKUP_LOCAL_DIR: z.string().default('/var/lib/panel/local-backups'),
  NGINX_INTERNAL_URL: z.string().url().default('http://nginx:80'),
});
export type Env = z.infer<typeof schema>;

export function parseEnv(raw: Record<string, string | undefined>): Env {
  const r = schema.safeParse(raw);
  if (!r.success) throw new Error('Invalid environment: ' + r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}
