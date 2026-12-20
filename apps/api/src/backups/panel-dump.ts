import { spawn } from 'node:child_process';
import { PassThrough, type Readable } from 'node:stream';

/** A function that produces the panel database as a custom-format PostgreSQL dump. Replaced in tests. */
export type PanelDump = () => Readable;

/** Real implementation: `pg_dump`, with the connection given by environment variables so the password never appears in a process list. */
export function spawnPanelDump(databaseUrl: string): PanelDump {
  return () => {
    const u = new URL(databaseUrl); const out = new PassThrough(); let err = '';
    const child = spawn('pg_dump', ['--format=custom', '--no-owner', '--no-privileges'], {
      env: { PATH: process.env.PATH ?? '', PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: u.pathname.replace(/^\//, '') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.on('data', (d) => { if (err.length < 2000) err += d.toString(); });
    child.on('error', (e) => out.destroy(new Error(`pg_dump could not start: ${e.message}`)));
    child.stdout.pipe(out, { end: false });
    child.on('close', (code) => { if (code === 0) out.end(); else out.destroy(new Error(`pg_dump failed (${code}): ${err.trim().slice(0, 300)}`)); });
    return out;
  };
}
