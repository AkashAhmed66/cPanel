import { spawn } from 'node:child_process';
import path from 'node:path';
import { openPanelDump } from '../backups/offline';

/**
 * Restores the panel's own database from one backup folder, with the panel stopped:
 *   docker compose stop api worker web
 *   docker compose run --rm -v /path/to/backup/folder:/restore:ro api pnpm --filter @panel/api restore-panel /restore
 *   docker compose up -d
 * It replaces everything in the panel database with the backup (users, applications, secrets, certificates, settings).
 * The MASTER_KEY of the stack must be the one the backup was made with: the stored secrets are encrypted with it.
 */
async function main() {
  const dir = process.argv[2]; const url = process.env.DATABASE_URL; const key = process.env.MASTER_KEY;
  if (!dir || !url || !key) throw new Error('Usage: restore-panel <backup folder>   (needs DATABASE_URL and MASTER_KEY in the environment)');
  const { stream, size, createdAt } = await openPanelDump(path.resolve(dir), key);
  console.log(`Backup from ${createdAt}, ${(size / 1048576).toFixed(1)} MB. Replacing the panel database...`);
  const u = new URL(url);
  const child = spawn('pg_restore', ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--exit-on-error', '--single-transaction', '-d', u.pathname.replace(/^\//, '')], {
    env: { PATH: process.env.PATH ?? '', PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password) }, stdio: ['pipe', 'inherit', 'inherit'],
  });
  stream.pipe(child.stdin);
  const code: number = await new Promise((res) => child.on('close', (c) => res(c ?? 1)));
  if (code !== 0) throw new Error(`pg_restore failed (${code}); the database was left as it was (single transaction)`);
  console.log('Done. Start the panel again.');
}
main().catch((e) => { console.error(e.message); process.exit(1); });
