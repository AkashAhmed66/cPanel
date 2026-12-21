import { describe, expect, it } from 'vitest';
import { commitUrl, durationText, feedQuery, repoLabel, shortSha, sourceText } from './deployments';

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
describe('deployment helpers', () => {
  it('links commits only on hosts whose layout is known', () => {
    expect(commitUrl('https://github.com/o/r.git', SHA)).toBe(`https://github.com/o/r/commit/${SHA}`);
    expect(commitUrl('https://github.com/o/r/', SHA)).toBe(`https://github.com/o/r/commit/${SHA}`);
    expect(commitUrl('https://gitlab.com/g/sub/p.git', SHA)).toBe(`https://gitlab.com/g/sub/p/-/commit/${SHA}`);
    expect(commitUrl('https://bitbucket.org/w/r.git', SHA)).toBe(`https://bitbucket.org/w/r/commits/${SHA}`);
    expect(commitUrl('https://git.example.com/o/r.git', SHA)).toBeNull(); expect(commitUrl('http://github.com/o/r', SHA)).toBeNull(); expect(commitUrl('https://github.com/o', SHA)).toBeNull();
    expect(commitUrl(null, SHA)).toBeNull(); expect(commitUrl('https://github.com/o/r', null)).toBeNull(); expect(commitUrl('https://github.com/o/r', 'x"><script>')).toBeNull(); expect(commitUrl('nonsense', SHA)).toBeNull();
  });
  it('names a repository and shortens commits', () => {
    expect(repoLabel('https://github.com/o/r.git')).toBe('o/r'); expect(repoLabel('https://gitlab.com/g/s/p/')).toBe('g/s/p'); expect(repoLabel(null)).toBe(''); expect(shortSha(SHA)).toBe('a1b2c3d4'); expect(shortSha(null)).toBe('');
  });
  it('writes durations and sources', () => {
    expect(durationText(null)).toBe(''); expect(durationText(12_400)).toBe('12 s'); expect(durationText(125_000)).toBe('2 min 5 s'); expect(durationText(120_000)).toBe('2 min'); expect(durationText(3_780_000)).toBe('1 h 3 min'); expect(durationText(3_600_000)).toBe('1 h');
    expect(sourceText({ commit: SHA, commitSubject: 'Fix it', imageRef: 'panel/x:3' })).toBe('a1b2c3d4 Fix it'); expect(sourceText({ commit: SHA, commitSubject: null, imageRef: null })).toBe('a1b2c3d4'); expect(sourceText({ commit: null, commitSubject: null, imageRef: 'nginx:1.27' })).toBe('nginx:1.27');
  });
  it('builds the query with only what is set', () => {
    expect(feedQuery({})).toBe('?limit=50'); expect(feedQuery({ app: 'a1', status: 'failed', before: '2026-12-21T00:00:00.000Z|x', limit: 20 })).toBe('?limit=20&app=a1&status=failed&before=2026-12-21T00%3A00%3A00.000Z%7Cx');
  });
});
