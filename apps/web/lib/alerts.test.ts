import { describe, expect, it } from 'vitest';
import { buildChannelConfig, buildParams, describeRule, isSilenced, paramFields, sinceText } from './alerts';

describe('alert helpers', () => {
  it('builds rule numbers from the form', () => {
    expect(buildParams('host.cpu', { threshold: '85' })).toEqual({ threshold: 85 });
    expect(buildParams('host.disk', { threshold: '90', mount: '  /data ' })).toEqual({ threshold: 90, mount: '/data' });
    expect(buildParams('host.disk', { threshold: '90', mount: '' })).toEqual({ threshold: 90 });
    expect(buildParams('container.down', { threshold: '5' })).toEqual({}); expect(paramFields('container.down')).toEqual([]); expect(paramFields('cert.expiring')[0].key).toBe('days');
  });
  it('describes rules in a line', () => {
    expect(describeRule({ type: 'host.cpu', params: { threshold: 90 }, durationMin: 10 })).toBe('CPU at or above 90% for 10 min');
    expect(describeRule({ type: 'host.disk', params: { threshold: 85, mount: '/data' }, durationMin: 0 })).toBe('Disk /data at or above 85% full');
    expect(describeRule({ type: 'host.disk', params: { threshold: 85 }, durationMin: 5 })).toBe('Any disk at or above 85% full for 5 min');
    expect(describeRule({ type: 'cert.expiring', params: { days: 14 }, durationMin: 0 })).toBe('A certificate has 14 days or fewer left'); expect(describeRule({ type: 'backup.stale', params: { hours: 48 }, durationMin: 0 })).toBe('No successful backup in 48 hours');
    expect(describeRule({ type: 'agent.unreachable', params: {}, durationMin: 2 })).toBe('The host agent does not answer for 2 min'); expect(describeRule({ type: 'x.y', params: {}, durationMin: 0 })).toBe('x.y');
  });
  it('says how long ago something started', () => {
    const now = Date.UTC(2026, 11, 21, 12, 0, 0); const ago = (min: number) => new Date(now - min * 60000).toISOString();
    expect(sinceText(null, now)).toBe(''); expect(sinceText(ago(0), now)).toBe('less than a minute'); expect(sinceText(ago(7), now)).toBe('7 min'); expect(sinceText(ago(130), now)).toBe('2 h 10 min'); expect(sinceText(ago(180), now)).toBe('3 h'); expect(sinceText(ago(3000), now)).toBe('2 d');
  });
  it('knows when an alert is silenced', () => {
    const now = Date.now(); expect(isSilenced({ silencedUntil: null })).toBe(false); expect(isSilenced({ silencedUntil: new Date(now + 60000).toISOString() }, now)).toBe(true); expect(isSilenced({ silencedUntil: new Date(now - 60000).toISOString() }, now)).toBe(false);
  });
  it('builds channel settings: numbers, lists, defaults, no empty optional fields', () => {
    expect(buildChannelConfig('telegram', { botToken: ' 1:abc ', chatId: '-100' })).toEqual({ botToken: '1:abc', chatId: '-100' });
    expect(buildChannelConfig('email', { host: 'smtp.example.com', port: '587', username: '', from: 'a@b.co', to: 'x@y.zz, z@y.zz ,' })).toEqual({ host: 'smtp.example.com', port: 587, security: 'starttls', from: 'a@b.co', to: ['x@y.zz', 'z@y.zz'] });
    expect(buildChannelConfig('email', { host: 'h', port: '465', security: 'tls', from: 'a@b.co', to: 'x@y.zz' }).security).toBe('tls');
  });
});
