import { redact } from '../src/common/redact';

describe('redact', () => {
  it('masks secret-looking keys at any depth and keeps the rest', () => {
    const out = redact({ password: 'x', nested: { apiToken: 'y', ok: 1 }, list: [{ secret: 's', n: 2 }] }) as any;
    expect(out.password).toBe('[REDACTED]');
    expect(out.nested.apiToken).toBe('[REDACTED]');
    expect(out.nested.ok).toBe(1);
    expect(out.list[0].secret).toBe('[REDACTED]');
    expect(out.list[0].n).toBe(2);
  });
  it('masks authorization and cookie headers', () => {
    const out = redact({ headers: { authorization: 'Bearer abc', cookie: 'sid=1', host: 'a' } }) as any;
    expect(out.headers.authorization).toBe('[REDACTED]');
    expect(out.headers.cookie).toBe('[REDACTED]');
    expect(out.headers.host).toBe('a');
  });
  it('does not mutate input and survives cycles/primitives', () => {
    const a: any = { password: 'p' }; a.self = a;
    expect(() => redact(a)).not.toThrow();
    expect(a.password).toBe('p');
    expect(redact('str')).toBe('str');
    expect(redact(null)).toBeNull();
  });
});
