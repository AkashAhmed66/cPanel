import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { generatePassword, hashPassword } from '../auth/password';
import { RedisKv } from '../infra/kv';
import { SessionStore } from '../auth/session.store';

/**
 * For the person locked out of the panel (forgotten password, lost authenticator), run on the server:
 *   docker compose exec api pnpm --filter @panel/api reset-password admin@example.com [--clear-2fa] [--enable]
 * It sets a new random password (printed once), signs the account out everywhere, and with the flags also turns off two-factor sign-in
 * (recovery codes included) and re-enables a disabled account. Having a shell on the server is the proof of identity here, so it is
 * recorded in the audit log as a system action.
 */
async function main() {
  const email = process.argv[2]; const flags = new Set(process.argv.slice(3));
  const unknown = [...flags].filter((f) => f !== '--clear-2fa' && f !== '--enable');
  if (!email || email.startsWith('-') || unknown.length) throw new Error('Usage: reset-password <email> [--clear-2fa] [--enable]');
  const db = new PrismaClient();
  const user = await db.user.findUnique({ where: { email } });
  if (!user) { await db.$disconnect(); throw new Error(`No account with the email ${email}`); }
  const password = generatePassword();
  await db.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(password), ...(flags.has('--clear-2fa') ? { totpEnabled: false, totpSecretEnc: null, recoveryHashes: [] } : {}), ...(flags.has('--enable') ? { disabled: false } : {}) } });
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379', { maxRetriesPerRequest: 2 });
  await new SessionStore(new RedisKv(redis)).revokeAll(user.id);
  // an account that was locked out by failed attempts can try again straight away
  const glob = email.toLowerCase().replace(/[\\*?[\]]/g, '\\$&');
  for (const k of await redis.keys(`rl:login:*${glob}|*`)) await redis.del(k);
  redis.disconnect();
  await db.auditLog.create({ data: { actorId: null, action: 'auth.password.reset.cli', target: user.id, meta: { email, clear2fa: flags.has('--clear-2fa'), enabled: flags.has('--enable') } } });
  await db.$disconnect();
  console.log(`New password for ${email}: ${password}`);
  console.log('Shown once. Sign in, then change it' + (flags.has('--clear-2fa') ? ' and set up two-factor sign-in again.' : '.'));
}
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
