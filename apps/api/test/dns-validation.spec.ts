import { exportBind, groupRRSets, parseBind, BindParseError } from '../src/dns/bind';
import { DnsValidationError, normalizeContent, qualifyName, quoteTxt, relativeName, unquoteTxt, validateRRSet, type RRSet } from '../src/dns/dns.validation';

const Z = 'example.com';
const set = (name: string, type: string, contents: string[], ttl = 3600): RRSet => ({ name, type, ttl, records: contents.map((content) => ({ content, disabled: false })) });

describe('qualifyName / relativeName', () => {
  it('handles apex, relative, absolute and trailing dots', () => {
    expect(qualifyName('@', Z)).toBe('example.com'); expect(qualifyName('', Z)).toBe('example.com'); expect(qualifyName('www', Z)).toBe('www.example.com');
    expect(qualifyName('WWW.Example.COM', Z)).toBe('www.example.com'); expect(qualifyName('www.example.com.', Z)).toBe('www.example.com'); expect(qualifyName('a.b', Z)).toBe('a.b.example.com');
    expect(qualifyName('_acme-challenge', Z)).toBe('_acme-challenge.example.com'); expect(qualifyName('*', Z)).toBe('*.example.com'); expect(qualifyName('*.app', Z)).toBe('*.app.example.com');
  });
  it('rejects names outside the zone or malformed', () => {
    expect(() => qualifyName('other.org.', Z)).toThrow(DnsValidationError); expect(() => qualifyName('bad name', Z)).toThrow(); expect(() => qualifyName('a..b', Z)).toThrow(); expect(() => qualifyName('-x', Z)).toThrow();
    expect(() => qualifyName('x'.repeat(64), Z)).toThrow(); expect(() => qualifyName('a;b', Z)).toThrow();
  });
  it('relativeName is the inverse', () => { expect(relativeName('example.com.', Z)).toBe('@'); expect(relativeName('www.example.com.', Z)).toBe('www'); expect(relativeName('a.b.example.com', Z)).toBe('a.b'); });
});

describe('normalizeContent', () => {
  it('A / AAAA', () => {
    expect(normalizeContent('A', ' 192.0.2.1 ', Z)).toBe('192.0.2.1'); expect(normalizeContent('AAAA', '2001:DB8::1', Z)).toBe('2001:db8::1');
    for (const b of ['256.1.1.1', '1.2.3', 'example.com', '2001:db8::1']) expect(() => normalizeContent('A', b, Z)).toThrow(); expect(() => normalizeContent('AAAA', '1.2.3.4', Z)).toThrow();
  });
  it('CNAME / NS / PTR targets: bare label is inside the zone, dotted is absolute', () => {
    expect(normalizeContent('CNAME', 'web', Z)).toBe('web.example.com.'); expect(normalizeContent('CNAME', 'target.example.org', Z)).toBe('target.example.org.'); expect(normalizeContent('NS', 'NS1.Example.Net.', Z)).toBe('ns1.example.net.');
    expect(normalizeContent('CNAME', '@', Z)).toBe('example.com.'); expect(normalizeContent('MX', '10 @', Z)).toBe('10 example.com.');
    expect(() => normalizeContent('CNAME', 'bad host', Z)).toThrow(); expect(() => normalizeContent('CNAME', '', Z)).toThrow(); expect(() => normalizeContent('NS', '.', Z)).toThrow();
  });
  it('MX / SRV', () => {
    expect(normalizeContent('MX', '10 mail', Z)).toBe('10 mail.example.com.'); expect(normalizeContent('MX', '5 mx.example.org', Z)).toBe('5 mx.example.org.'); expect(normalizeContent('MX', '0 .', Z)).toBe('0 .');
    for (const b of ['mail.example.com.', '99999 mail', '-1 mail', '10', '10 a b']) expect(() => normalizeContent('MX', b, Z)).toThrow();
    expect(normalizeContent('SRV', '10 5 5060 sip.example.com.', Z)).toBe('10 5 5060 sip.example.com.'); expect(() => normalizeContent('SRV', '10 5 70000 x.example.com.', Z)).toThrow(); expect(() => normalizeContent('SRV', '10 5 x.example.com.', Z)).toThrow();
  });
  it('CAA', () => {
    expect(normalizeContent('CAA', '0 issue letsencrypt.org', Z)).toBe('0 issue "letsencrypt.org"'); expect(normalizeContent('CAA', '0 ISSUEWILD "ca.example"', Z)).toBe('0 issuewild "ca.example"'); expect(normalizeContent('CAA', '128 iodef "mailto:sec@example.com"', Z)).toBe('128 iodef "mailto:sec@example.com"');
    expect(() => normalizeContent('CAA', '0 bogus x', Z)).toThrow(); expect(() => normalizeContent('CAA', '300 issue x', Z)).toThrow(); expect(() => normalizeContent('CAA', 'issue x', Z)).toThrow();
  });
  it('SOA', () => {
    expect(normalizeContent('SOA', 'ns1.example.com. hostmaster.example.com. 5 10800 3600 604800 3600', Z)).toBe('ns1.example.com. hostmaster.example.com. 5 10800 3600 604800 3600');
    expect(() => normalizeContent('SOA', 'ns1 host 1 2 3', Z)).toThrow(); expect(() => normalizeContent('SOA', 'ns1 host x 10800 3600 604800 3600', Z)).toThrow();
  });
});

describe('TXT quoting', () => {
  it('quotes raw text, escapes, and splits at 255 bytes', () => {
    expect(quoteTxt('v=spf1 -all')).toBe('"v=spf1 -all"'); expect(quoteTxt('say "hi" \\ there')).toBe('"say \\"hi\\" \\\\ there"');
    const long = 'a'.repeat(600); const q = quoteTxt(long); expect(q.match(/"[^"]*"/g)).toHaveLength(3); expect(unquoteTxt(q)).toBe(long);
  });
  it('keeps already-quoted data and round-trips', () => { expect(quoteTxt('"abc" "def"')).toBe('"abc" "def"'); expect(unquoteTxt('"abc" "def"')).toBe('abcdef'); expect(unquoteTxt(quoteTxt('x "y" \\z'))).toBe('x "y" \\z'); });
  it('rejects empty and control characters', () => { expect(() => quoteTxt('  ')).toThrow(); expect(() => quoteTxt('a\u0001b')).toThrow(); expect(() => quoteTxt('x'.repeat(5000))).toThrow(); });
});

describe('validateRRSet', () => {
  const input = (o: any) => ({ name: 'www', type: 'A', ttl: 300, records: [{ content: '192.0.2.1' }], ...o });
  it('normalises name, ttl and content', () => {
    expect(validateRRSet(Z, input({}), [])).toEqual({ name: 'www.example.com.', type: 'A', ttl: 300, records: [{ content: '192.0.2.1', disabled: false }] });
    expect(validateRRSet(Z, input({ ttl: undefined }), []).ttl).toBe(3600);
  });
  it('enforces TTL, counts, duplicates and supported types', () => {
    for (const ttl of [10, 59, 700000, 1.5]) expect(() => validateRRSet(Z, input({ ttl }), [])).toThrow(/TTL/);
    expect(() => validateRRSet(Z, input({ records: [] }), [])).toThrow(/at least one/); expect(() => validateRRSet(Z, input({ records: [{ content: '1.1.1.1' }, { content: '1.1.1.1' }] }), [])).toThrow(/Duplicate/);
    expect(() => validateRRSet(Z, input({ records: Array.from({ length: 51 }, (_, i) => ({ content: `10.0.0.${i}` })) }), [])).toThrow(/At most/); expect(() => validateRRSet(Z, input({ type: 'ALIAS' }), [])).toThrow(/not supported/);
  });
  it('CNAME rules: none at the apex, single value, never beside other records (either direction)', () => {
    expect(() => validateRRSet(Z, input({ name: '@', type: 'CNAME', records: [{ content: 'x.example.org.' }] }), [])).toThrow(/apex/);
    expect(() => validateRRSet(Z, input({ type: 'CNAME', records: [{ content: 'a.example.org.' }, { content: 'b.example.org.' }] }), [])).toThrow(/only one CNAME/);
    expect(() => validateRRSet(Z, input({ type: 'CNAME', records: [{ content: 'a.example.org.' }] }), [set('www.example.com.', 'A', ['1.1.1.1'])])).toThrow(/cannot share a name/);
    expect(() => validateRRSet(Z, input({ type: 'TXT', records: [{ content: 'x' }] }), [set('www.example.com.', 'CNAME', ['a.example.org.'])])).toThrow(/is a CNAME/);
    expect(validateRRSet(Z, input({ type: 'CNAME', records: [{ content: 'a.example.org.' }] }), [set('other.example.com.', 'A', ['1.1.1.1'])]).type).toBe('CNAME'); // different name is fine
  });
  it('SOA only at the apex', () => { expect(() => validateRRSet(Z, input({ type: 'SOA', name: 'www', records: [{ content: 'ns1 h 1 10800 3600 604800 3600' }] }), [])).toThrow(/apex/); });
  it('keeps disabled flags', () => { expect(validateRRSet(Z, input({ records: [{ content: '1.1.1.1', disabled: true }] }), []).records[0].disabled).toBe(true); });
});

describe('BIND parser', () => {
  const sample = `$ORIGIN example.com.
$TTL 1h
@   IN SOA ns1.example.com. hostmaster.example.com. (
        2024010101 ; serial
        3h 1h 1w 1h )
    IN NS  ns1.example.com.
    IN NS  ns2
@   300 IN A 192.0.2.1
www IN CNAME @
mail    IN A    192.0.2.10
@   IN MX 10 mail
@   IN TXT "v=spf1 mx -all"
_dmarc 600 IN TXT "v=DMARC1; p=none; rua=mailto:d@example.com"
_sip._tcp IN SRV 10 5 5060 sip
@ IN CAA 0 issue "letsencrypt.org"
ftp IN A 192.0.2.20 ; trailing comment
other.org. IN A 1.2.3.4
x IN LOC 1 2 3
`;
  it('parses origin, TTL units, inheritance, parentheses, relative names and quoted semicolons', () => {
    const { records, skipped } = parseBind(sample, Z); const g = Object.fromEntries(groupRRSets(records).map((s) => [`${s.name}|${s.type}`, s]));
    expect(g['example.com|SOA'].contents[0]).toBe('ns1.example.com. hostmaster.example.com. 2024010101 3h 1h 1w 1h'.replace('3h', '3h')); // raw tokens; normalised later by validation
    expect(g['example.com|NS'].contents).toEqual(['ns1.example.com.', 'ns2.example.com.']); expect(g['example.com|A'].ttl).toBe(300); expect(g['mail.example.com|A'].ttl).toBe(3600);
    expect(g['www.example.com|CNAME'].contents).toEqual(['example.com.']); expect(g['example.com|MX'].contents).toEqual(['10 mail.example.com.']); expect(g['example.com|TXT'].contents).toEqual(['v=spf1 mx -all']);
    expect(g['_dmarc.example.com|TXT'].contents[0]).toBe('v=DMARC1; p=none; rua=mailto:d@example.com'); expect(g['_sip._tcp.example.com|SRV'].contents).toEqual(['10 5 5060 sip.example.com.']);
    expect(g['example.com|CAA'].contents).toEqual(['0 issue "letsencrypt.org"']); expect(g['ftp.example.com|A'].contents).toEqual(['192.0.2.20']);
    expect(skipped.map((s) => s.reason)).toEqual([expect.stringContaining('outside the zone'), expect.stringContaining('LOC')]);
  });
  it('reports errors with line numbers', () => {
    expect(() => parseBind('www IN A\n', Z)).toThrow(BindParseError); expect(() => parseBind('$INCLUDE /etc/passwd\n', Z)).toThrow(/not supported/);
    expect(() => parseBind('@ IN TXT "unterminated\n', Z)).toThrow(/unterminated/); expect(() => parseBind('@ IN SOA a b (\n1 2\n', Z)).toThrow(/parenthesis/); expect(() => parseBind('$TTL abc\n', Z)).toThrow(/TTL/);
    try { parseBind('\n\nwww IN A\n', Z); } catch (e) { expect((e as BindParseError).line).toBe(3); }
  });
  it('export then import returns the same record sets', () => {
    const sets: RRSet[] = [
      set('example.com.', 'SOA', ['ns1.example.com. hostmaster.example.com. 7 10800 3600 604800 3600']), set('example.com.', 'NS', ['ns1.example.com.', 'ns2.example.com.']), set('example.com.', 'A', ['192.0.2.1'], 300),
      set('www.example.com.', 'CNAME', ['example.com.']), set('example.com.', 'MX', ['10 mail.example.com.']), set('example.com.', 'TXT', ['"v=spf1 -all"']), set('_a.example.com.', 'TXT', ['"semi;colon \\"q\\" end"']),
      set('example.com.', 'CAA', ['0 issue "letsencrypt.org"']), set('_sip._tcp.example.com.', 'SRV', ['10 5 5060 sip.example.com.']),
    ];
    const text = exportBind(Z, sets); expect(text).toContain('$ORIGIN example.com.'); expect(text.indexOf(' SOA ')).toBeLessThan(text.indexOf(' NS '));
    const back = groupRRSets(parseBind(text, Z).records);
    for (const s of sets) {
      const g = back.find((b) => b.name === s.name.replace(/\.$/, '') && b.type === s.type)!; expect(g, `${s.name} ${s.type}`).toBeTruthy();
      expect(g.contents.map((c) => (s.type === 'TXT' ? normalizeContent('TXT', c, Z) : c))).toEqual(s.records.map((r) => r.content));
      expect(g.ttl).toBe(s.ttl);
    }
  });
  it('skips disabled records on export', () => { expect(exportBind(Z, [{ name: 'a.example.com.', type: 'A', ttl: 60, records: [{ content: '1.1.1.1', disabled: true }] }])).not.toContain('1.1.1.1'); });
});

import { answersToText } from '../src/dns/dns.query';
import { normalizeData } from '../src/dns/dns.service';
describe('resolver answer normalisation', () => {
  it('turns Node resolver output into PowerDNS-comparable text', () => {
    expect(answersToText('A', ['1.2.3.4'])).toEqual(['1.2.3.4']); expect(answersToText('MX', [{ priority: 10, exchange: 'mail.example.com' }])).toEqual(['10 mail.example.com']);
    expect(answersToText('TXT', [['v=spf1 ', '-all']])).toEqual(['v=spf1 -all']); expect(answersToText('SRV', [{ priority: 1, weight: 2, port: 3, name: 'h.example.com' }])).toEqual(['1 2 3 h.example.com']);
    expect(answersToText('CAA', [{ critical: 0, issue: 'letsencrypt.org' }, { critical: 128, iodef: 'mailto:a@b.c' }])).toEqual(['0 issue "letsencrypt.org"', '128 iodef "mailto:a@b.c"']);
    expect(answersToText('SOA', [{ nsname: 'ns1.example.com', hostmaster: 'h.example.com', serial: 5 }])).toEqual(['ns1.example.com h.example.com']);
  });
  it('matches what the zone stores', () => {
    expect(normalizeData('SOA', 'ns1.example.com. h.example.com. 7 10800 3600 604800 3600')).toBe('ns1.example.com h.example.com'); expect(normalizeData('MX', '10 mail.example.com.')).toBe('10 mail.example.com');
    expect(normalizeData('TXT', '"v=spf1 -all"')).toBe('v=spf1 -all'); expect(normalizeData('CAA', '0 issue "letsencrypt.org"')).toBe('0 issue "letsencrypt.org"'); expect(normalizeData('CNAME', 'Target.Example.com.')).toBe('target.example.com');
  });
});
