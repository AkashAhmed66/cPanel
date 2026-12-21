import { MIN_PASSWORD, generatePassword, hashPassword, verifyPassword } from '../src/auth/password';

describe('generated passwords (the reset-password command)', () => {
  it('are long, mixed and different every time', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const p = generatePassword(); seen.add(p);
      expect(p.length).toBeGreaterThanOrEqual(MIN_PASSWORD + 10);
      expect(p).toMatch(/[a-z]/); expect(p).toMatch(/[A-Z]/); expect(p).toMatch(/\d/); expect(p).toMatch(/[^A-Za-z0-9]/);
    }
    expect(seen.size).toBe(200);
  });
  it('can be hashed and verified', async () => { const p = generatePassword(); expect(await verifyPassword(await hashPassword(p), p)).toBe(true); });
});
