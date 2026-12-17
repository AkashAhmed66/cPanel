import { parseEnv } from '../src/config/env';
const base = { DATABASE_URL: 'postgres://x', REDIS_URL: 'redis://x', SESSION_SECRET: 's'.repeat(32), MASTER_KEY: Buffer.alloc(32, 1).toString('base64'), AGENT_URL: 'http://127.0.0.1:7788', AGENT_TOKEN: 't'.repeat(16) };
describe('parseEnv', () => {
  it('accepts a complete env', () => { expect(parseEnv(base).AGENT_URL).toBe('http://127.0.0.1:7788'); });
  it('rejects a MASTER_KEY that is not 32 bytes', () => { expect(() => parseEnv({ ...base, MASTER_KEY: Buffer.alloc(8).toString('base64') })).toThrow(/MASTER_KEY/); });
  it('rejects missing SESSION_SECRET', () => { const { SESSION_SECRET, ...rest } = base; expect(() => parseEnv(rest)).toThrow(/SESSION_SECRET/); });
});
