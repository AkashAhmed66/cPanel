import { groupRecords, isEmail, mailTone, parseRecipients, quotaFraction, quotaText, recordState, suggestWebmailHost, type MailRecord, type MailStatus } from './mail';

const res = (status: string) => ({ server: 's', status, answers: [] }) as MailRecord['results'][number];
const rec = (purpose: MailRecord['purpose'], results: MailRecord['results'], ok = false) => ({ name: 'x', type: 'TXT', ttl: 1, content: '', display: '', purpose, results, ok }) as MailRecord;
const installed = (o: Partial<Extract<MailStatus, { installed: true }>>) => ({ installed: true, status: 'running', version: '1', hostname: 'h', state: 'running', health: 'healthy', lastError: null, webmail: { enabled: false, domains: [] }, ports: [], publicIp: null, createdAt: '', ...o }) as Extract<MailStatus, { installed: true }>;

describe('mailTone', () => {
  it('maps server state to a dot colour', () => {
    expect(mailTone(installed({}))).toBe('bg-ok');
    expect(mailTone(installed({ status: 'installing' }))).toBe('bg-warn');
    expect(mailTone(installed({ health: 'starting' }))).toBe('bg-warn');
    expect(mailTone(installed({ status: 'stopped' }))).toBe('bg-mute');
    expect(mailTone(installed({ status: 'failed' }))).toBe('bg-bad');
    expect(mailTone(installed({ health: 'unhealthy' }))).toBe('bg-bad');
  });
});

describe('recordState', () => {
  it('distinguishes published, partly visible, missing and unknowable', () => {
    expect(recordState(rec('mx', [res('match')], true))).toEqual({ label: 'Published', tone: 'pass' });
    expect(recordState(rec('mx', [res('match'), res('missing')]))).toMatchObject({ tone: 'warn' });
    expect(recordState(rec('mx', [res('missing'), res('differs')]))).toEqual({ label: 'Missing', tone: 'fail' });
    expect(recordState(rec('mx', [res('error'), res('error')]))).toMatchObject({ tone: 'info' });
  });
});

describe('groupRecords', () => {
  it('orders groups the way people set them up and drops empty ones', () => {
    const g = groupRecords([rec('dmarc', []), rec('mx', []), rec('dkim', []), rec('dkim', []), rec('spf', [])]);
    expect(g.map((x) => x.purpose)).toEqual(['mx', 'spf', 'dkim', 'dmarc']);
    expect(g[2].records).toHaveLength(2);
  });
});

describe('quota helpers', () => {
  it('formats usage with and without a quota', () => {
    expect(quotaText({ quotaMb: 50, usedBytes: 2_097_152 })).toBe('2.0 MB of 50 MB');
    expect(quotaText({ quotaMb: null, usedBytes: 2048 })).toBe('2 KB used');
    expect(quotaText({ quotaMb: 100, usedBytes: 20 * 1048576 })).toBe('20 MB of 100 MB');
  });
  it('reports a fraction, capped at 1, or null without a quota', () => {
    expect(quotaFraction({ quotaMb: 10, usedBytes: 5 * 1048576 })).toBe(0.5);
    expect(quotaFraction({ quotaMb: 10, usedBytes: 50 * 1048576 })).toBe(1);
    expect(quotaFraction({ quotaMb: null, usedBytes: 1 })).toBeNull();
  });
});

describe('recipients', () => {
  it('splits on commas, semicolons and whitespace, lower-cases and de-duplicates', () => {
    expect(parseRecipients('A@x.com, b@x.com;a@X.com\n c@x.com ')).toEqual(['a@x.com', 'b@x.com', 'c@x.com']);
    expect(parseRecipients('  ')).toEqual([]);
  });
  it('validates addresses', () => {
    expect(isEmail('a.b+c@example.co.uk')).toBe(true);
    for (const bad of ['a@b', 'a b@x.com', '@x.com', 'a@x', 'a@@x.com']) expect(isEmail(bad)).toBe(false);
  });
  it('suggests a webmail host name', () => { expect(suggestWebmailHost('example.com')).toBe('webmail.example.com'); });
});
