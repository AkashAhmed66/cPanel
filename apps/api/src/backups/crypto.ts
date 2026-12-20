import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';

/**
 * Backup file format (v1): "PBK1" + 16-byte salt, then chunks of [4-byte length][ciphertext + 16-byte tag].
 * Each file gets its own key (HKDF over the panel's master key and the file's salt). A chunk's nonce is its counter, and its
 * additional data says whether it is the last one, so a file that is cut short, reordered or altered fails to decrypt instead of
 * restoring partial data silently. The master key is needed to read any backup: keep a copy of it somewhere safe.
 */
export const MAGIC = Buffer.from('PBK1');
export const CHUNK = 1 << 20;
const TAG = 16;
const HEADER = MAGIC.length + 16;

export class BackupCryptoError extends Error {}

const key = (master: string, salt: Buffer) => Buffer.from(hkdfSync('sha256', Buffer.from(master, 'base64'), salt, 'panel-backup-v1', 32));
const nonce = (n: number) => { const b = Buffer.alloc(12); b.writeBigUInt64BE(BigInt(n), 4); return b; };

export function encryptStream(masterKey: string): Transform {
  const salt = randomBytes(16); const k = key(masterKey, salt); let counter = 0; let buf: Buffer = Buffer.alloc(0); let started = false;
  const seal = (plain: Buffer, last: boolean) => {
    const c = createCipheriv('aes-256-gcm', k, nonce(counter++)); c.setAAD(Buffer.from([last ? 1 : 0]));
    const ct = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]); const len = Buffer.alloc(4); len.writeUInt32BE(ct.length); return Buffer.concat([len, ct]);
  };
  return new Transform({
    transform(chunk: Buffer, _enc, cb: TransformCallback) {
      if (!started) { started = true; this.push(Buffer.concat([MAGIC, salt])); }
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length > CHUNK) { this.push(seal(buf.subarray(0, CHUNK), false)); buf = buf.subarray(CHUNK); } // keep the last bytes back: the final chunk is marked
      cb();
    },
    flush(cb) { if (!started) this.push(Buffer.concat([MAGIC, salt])); this.push(seal(buf, true)); cb(); },
  });
}

export function decryptStream(masterKey: string): Transform {
  let buf: Buffer = Buffer.alloc(0); let k: Buffer | null = null; let counter = 0; let finished = false;
  const open = (ct: Buffer): { plain: Buffer; last: boolean } => {
    for (const last of [false, true]) {
      try { const d = createDecipheriv('aes-256-gcm', k!, nonce(counter)); d.setAAD(Buffer.from([last ? 1 : 0])); d.setAuthTag(ct.subarray(ct.length - TAG)); const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - TAG)), d.final()]); counter++; return { plain, last }; } catch { /* try the other flag */ }
    }
    throw new BackupCryptoError('The backup is damaged or was encrypted with a different master key');
  };
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      try {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        if (!k) {
          if (buf.length < HEADER) return cb();
          if (!buf.subarray(0, 4).equals(MAGIC)) throw new BackupCryptoError('This is not a panel backup file');
          k = key(masterKey, buf.subarray(4, HEADER)); buf = buf.subarray(HEADER);
        }
        while (buf.length >= 4) {
          const len = buf.readUInt32BE(0); if (len < TAG || len > CHUNK + TAG + 64) throw new BackupCryptoError('The backup is damaged');
          if (buf.length < 4 + len) break;
          if (finished) throw new BackupCryptoError('The backup has data after its end');
          const { plain, last } = open(buf.subarray(4, 4 + len)); buf = buf.subarray(4 + len); finished = last; if (plain.length) this.push(plain);
        }
        cb();
      } catch (e) { cb(e as Error); }
    },
    flush(cb) { cb(!finished || buf.length ? new BackupCryptoError('The backup is incomplete (it ends early)') : null); },
  });
}

/** Counts bytes and hashes them as they pass, without holding them. */
export class Tap extends Transform {
  bytes = 0; private h = createHash('sha256');
  _transform(chunk: Buffer, _e: BufferEncoding, cb: TransformCallback) { this.bytes += chunk.length; this.h.update(chunk); cb(null, chunk); }
  get sha256() { return this.h.copy().digest('hex'); }
}
