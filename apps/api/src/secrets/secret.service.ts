import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export class SecretService {
  private readonly key: Buffer;
  constructor(masterKeyB64: string) {
    this.key = Buffer.from(masterKeyB64, 'base64');
    if (this.key.length !== 32) throw new Error('MASTER_KEY must be 32 bytes');
  }
  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
  }
  decrypt(blob: string): string {
    const [v, iv, tag, ct] = blob.split('.');
    if (v !== 'v1' || !iv || !tag || ct === undefined) throw new Error('Unsupported secret format');
    const d = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  }
}
