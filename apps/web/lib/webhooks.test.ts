import { describe, expect, it } from 'vitest';
import { deliveryTone, endpointState, groupEvents, maskUrl, retryText } from './webhooks';

describe('webhook helpers', () => {
  it('groups events keeping the catalog order', () => {
    const g = groupEvents([{ name: 'a.1', group: 'A', description: '' }, { name: 'b.1', group: 'B', description: '' }, { name: 'a.2', group: 'A', description: '' }]);
    expect(g.map((x) => [x.group, x.events.map((e) => e.name)])).toEqual([['A', ['a.1', 'a.2']], ['B', ['b.1']]]);
  });
  it('does not spell out the secret part of an address', () => {
    expect(maskUrl('https://hooks.slack.com/services/T000/B000/XXXX')).toBe('https://hooks.slack.com/…');
    expect(maskUrl('https://ci.example.com/hook?token=abc')).toBe('https://ci.example.com/…');
    expect(maskUrl('https://ci.example.com')).toBe('https://ci.example.com'); expect(maskUrl('not a url at all, really')).toBe('not a url at all, re…');
  });
  it('describes a delivery and an endpoint', () => {
    expect(deliveryTone({ status: 'succeeded' }).tone).toBe('ok'); expect(deliveryTone({ status: 'pending' }).text).toBe('Will retry');
    expect(deliveryTone({ status: 'dead' }).tone).toBe('bad'); expect(deliveryTone({ status: 'failed' }).text).toBe('Failed');
    expect(endpointState({ enabled: true, disabledReason: null, lastStatus: 'succeeded' }).text).toBe('On');
    expect(endpointState({ enabled: true, disabledReason: null, lastStatus: 'failed' })).toMatchObject({ text: 'Failing', tone: 'warn' });
    expect(endpointState({ enabled: false, disabledReason: 'The endpoint answered 410 Gone', lastStatus: 'failed' })).toMatchObject({ text: 'Off', detail: 'The endpoint answered 410 Gone' });
  });
  it('says when the next retry is', () => {
    const now = 1_000_000_000_000; const at = (s: number) => new Date(now + s * 1000).toISOString();
    expect(retryText(null, now)).toBe(''); expect(retryText(at(2), now)).toBe('now'); expect(retryText(at(60), now)).toBe('in 60 s'); expect(retryText(at(300), now)).toBe('in 5 min'); expect(retryText(at(7200), now)).toBe('in 2 h');
  });
});
