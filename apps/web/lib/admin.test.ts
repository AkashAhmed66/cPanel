import { describe, expect, it } from 'vitest';
import { baseName, closeMessage, crumbs, formatSize, isArchive, joinPath, parentPath, shortId, sortEntries, terminalUrl } from './admin';

describe('paths', () => {
  it('joins, splits and walks', () => {
    expect(joinPath('', 'a')).toBe('a'); expect(joinPath('a/b', 'c')).toBe('a/b/c'); expect(joinPath('a/', 'c')).toBe('a/c');
    expect(parentPath('a/b/c')).toBe('a/b'); expect(parentPath('a')).toBe(''); expect(parentPath('')).toBe(''); expect(parentPath('a/b/')).toBe('a');
    expect(baseName('a/b/c.txt')).toBe('c.txt'); expect(baseName('x/')).toBe('x');
    expect(crumbs('a/b/c')).toEqual([{ name: 'a', path: 'a' }, { name: 'b', path: 'a/b' }, { name: 'c', path: 'a/b/c' }]); expect(crumbs('')).toEqual([]);
  });
  it('recognises archives', () => { for (const n of ['a.zip', 'A.TAR.GZ', 'x.tgz', 'y.tar']) expect(isArchive(n)).toBe(true); for (const n of ['a.zip.txt', 'zip', 'a.gz', 'tar']) expect(isArchive(n)).toBe(false); });
  it('lists folders first, then by name ignoring case', () => {
    const e = (name: string, type: 'file' | 'dir') => ({ name, type, size: 0, mtime: 0, mode: '644' });
    expect(sortEntries([e('b.txt', 'file'), e('Z', 'dir'), e('a.txt', 'file'), e('a', 'dir')]).map((x) => x.name)).toEqual(['a', 'Z', 'a.txt', 'b.txt']);
  });
});

describe('formatting', () => {
  it('sizes', () => { expect(formatSize(0)).toBe('0 B'); expect(formatSize(1536)).toBe('1.5 KB'); expect(formatSize(50 * 1048576)).toBe('50 MB'); expect(formatSize(-1)).toBe('—'); expect(formatSize(null)).toBe('—'); });
  it('image ids', () => { expect(shortId('sha256:0123456789abcdef0123')).toBe('0123456789ab'); expect(shortId('abc')).toBe('abc'); });
});

describe('terminal', () => {
  it('builds a socket address for http and https pages and escapes the ticket', () => {
    expect(terminalUrl({ protocol: 'http:', host: 'panel.test:8080' }, 'a b+c', 100, 30)).toBe('ws://panel.test:8080/api/terminal/ws?ticket=a%20b%2Bc&cols=100&rows=30');
    expect(terminalUrl({ protocol: 'https:', host: 'panel.example.com' }, 't', 80, 24)).toBe('wss://panel.example.com/api/terminal/ws?ticket=t&cols=80&rows=24');
  });
  it('explains close codes', () => {
    expect(closeMessage(4408, '')).toMatch(/idle/); expect(closeMessage(4409, '')).toMatch(/time limit/); expect(closeMessage(4403, 'nope')).toBe('nope'); expect(closeMessage(4403, '')).toMatch(/cannot be opened/);
    expect(closeMessage(4502, '')).toMatch(/agent/); expect(closeMessage(1000, 'the shell ended')).toBe('Session ended: the shell ended.'); expect(closeMessage(1006, '')).toBe('Session ended.');
  });
});
