import { SecretService } from '../src/secrets/secret.service';
const key = Buffer.alloc(32, 7).toString('base64');
describe('SecretService', () => {
  const s = new SecretService(key);
  it('round-trips', () => { expect(s.decrypt(s.encrypt('hunter2'))).toBe('hunter2'); });
  it('uses v1.<iv>.<tag>.<ct> format', () => { expect(s.encrypt('a').split('.')).toHaveLength(4); expect(s.encrypt('a').startsWith('v1.')).toBe(true); });
  it('two encryptions of the same plaintext differ', () => { expect(s.encrypt('same')).not.toBe(s.encrypt('same')); });
  it('tampered ciphertext throws', () => {
    const parts = s.encrypt('secret').split('.'); parts[3] = Buffer.from('AAAAAAAA').toString('base64url');
    expect(() => s.decrypt(parts.join('.'))).toThrow();
  });
  it('wrong key cannot decrypt', () => { expect(() => new SecretService(Buffer.alloc(32, 9).toString('base64')).decrypt(s.encrypt('x'))).toThrow(); });
  it('rejects a key that is not 32 bytes', () => { expect(() => new SecretService(Buffer.alloc(5).toString('base64'))).toThrow(/32/); });
});
