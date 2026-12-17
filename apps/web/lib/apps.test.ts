import { parseEnvLines, liveUrl } from './apps';

describe('parseEnvLines', () => {
  it('parses KEY=value lines, keeping = and spaces inside values', () => {
    expect(parseEnvLines('A=1\nB=x=y z\n')).toEqual({ A: '1', B: 'x=y z' });
  });
  it('ignores blanks, comments and malformed lines; handles CRLF', () => {
    expect(parseEnvLines('# c\n\r\n=novalue\nnoequals\r\nK=v\r\n')).toEqual({ K: 'v' });
  });
  it('allows empty values', () => { expect(parseEnvLines('EMPTY=')).toEqual({ EMPTY: '' }); });
});
describe('liveUrl', () => {
  it('builds the open link from the live port only', () => {
    expect(liveUrl({ live: { deploymentId: 'd', number: 1, hostPort: 8081, containerName: 'c' } }, 'myhost')).toBe('http://myhost:8081');
    expect(liveUrl({ live: null }, 'h')).toBeNull();
    expect(liveUrl({ live: { deploymentId: 'd', number: 1, hostPort: null, containerName: 'c' } }, 'h')).toBeNull();
  });
});
