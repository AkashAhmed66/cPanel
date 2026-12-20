import { Readable } from 'node:stream';
import type { BackupStore } from '../src/backups/stores';
import { Tap } from '../src/backups/crypto';

/** In-memory backup target. `failPut` makes uploads fail; `objects` can be read and tampered with by tests. */
export class MemoryStore implements BackupStore {
  objects = new Map<string, Buffer>(); failPut: ((key: string) => Error | undefined) | undefined; deletedPrefixes: string[] = []; puts: string[] = []; down = false;
  async put(key: string, body: Readable) {
    const f = this.failPut?.(key); if (f) { body.destroy(); throw f; }
    if (this.down) throw new Error('connection refused');
    const parts: Buffer[] = []; const tap = new Tap(); body.on('error', (e) => tap.destroy(e)); body.pipe(tap);
    for await (const c of tap) parts.push(Buffer.from(c)); const b = Buffer.concat(parts); this.objects.set(key, b); this.puts.push(key); return b.length;
  }
  async get(key: string) { const b = this.objects.get(key); if (!b) throw new Error(`NoSuchKey: ${key}`); return Readable.from([Buffer.from(b)]); }
  async delete(key: string) { this.objects.delete(key); }
  async deletePrefix(prefix: string) { this.deletedPrefixes.push(prefix); for (const k of [...this.objects.keys()]) if (k.startsWith(prefix + '/')) this.objects.delete(k); }
  async test() { if (this.down) throw new Error('connection refused'); return 'memory target is writable'; }
}
