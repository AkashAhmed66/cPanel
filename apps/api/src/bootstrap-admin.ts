import { PrismaClient } from '@prisma/client';
import { hashPassword, MIN_PASSWORD } from './auth/password';
import { PrismaUserRepo, seedRoles } from './infra/prisma.repos';

/** Usage: ADMIN_EMAIL=.. ADMIN_PASSWORD=.. pnpm --filter @panel/api bootstrap-admin */
async function main() {
  const email = process.env.ADMIN_EMAIL, password = process.env.ADMIN_PASSWORD;
  if (!email || !password || password.length < MIN_PASSWORD) throw new Error(`ADMIN_EMAIL and ADMIN_PASSWORD (>= ${MIN_PASSWORD} chars) are required`);
  const db = new PrismaClient(); await seedRoles(db);
  const users = new PrismaUserRepo(db);
  if (await users.countByRole('super_admin')) { console.log('A super admin already exists; nothing to do.'); return db.$disconnect(); }
  await users.create({ email, passwordHash: await hashPassword(password), role: 'super_admin', disabled: false, totpEnabled: false, totpSecretEnc: null, recoveryHashes: [] });
  console.log(`Created super admin ${email}`); await db.$disconnect();
}
main().catch((e) => { console.error(e.message); process.exit(1); });
