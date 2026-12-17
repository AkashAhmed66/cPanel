import { busy, dbStatusText, dbTone, formatBytes, groupEngines, suggestDbName, type EngineInfo } from './databases';

const eng = (id: string, category: EngineInfo['category']): EngineInfo => ({ id, name: id, category, description: '', versions: ['1'], defaultVersion: '1', port: 1, database: false, memoryMb: 1, minMemoryMb: 1, capabilities: { users: 'none', backup: 'volume' }, envName: 'X' });

describe('dbTone / dbStatusText', () => {
  it('maps state and health to a colour', () => {
    expect(dbTone({ status: 'running', health: 'healthy' })).toBe('bg-ok'); expect(dbTone({ status: 'running', health: 'starting' })).toBe('bg-warn'); expect(dbTone({ status: 'running', health: 'unhealthy' })).toBe('bg-bad');
    expect(dbTone({ status: 'failed', health: null })).toBe('bg-bad'); expect(dbTone({ status: 'stopped', health: null })).toBe('bg-mute'); expect(dbTone({ status: 'creating', health: null })).toBe('bg-warn'); expect(dbTone({ status: 'restoring', health: null })).toBe('bg-warn');
  });
  it('words the status, surfacing an unhealthy running database', () => { expect(dbStatusText({ status: 'running', health: 'healthy' })).toBe('running'); expect(dbStatusText({ status: 'running', health: 'unhealthy' })).toBe('running (unhealthy)'); expect(dbStatusText({ status: 'stopped', health: null })).toBe('stopped'); });
  it('knows which statuses are in flux', () => { for (const s of ['creating', 'updating', 'restoring']) expect(busy(s)).toBe(true); for (const s of ['running', 'stopped', 'failed']) expect(busy(s)).toBe(false); });
});
describe('formatBytes', () => {
  it('uses sensible units', () => { expect(formatBytes(0)).toBe('0 B'); expect(formatBytes(512)).toBe('512 B'); expect(formatBytes(1536)).toBe('1.5 KB'); expect(formatBytes(10 * 1024 * 1024)).toBe('10 MB'); expect(formatBytes(3 * 1024 ** 3)).toBe('3.0 GB'); expect(formatBytes(null)).toBe('—'); });
});
describe('groupEngines', () => {
  it('orders categories consistently and drops empty ones', () => {
    const g = groupEngines([eng('es', 'search'), eng('pg', 'relational'), eng('my', 'relational'), eng('redis', 'keyvalue')]);
    expect(g.map((x) => x.category)).toEqual(['relational', 'keyvalue', 'search']); expect(g[0].engines.map((e) => e.id)).toEqual(['pg', 'my']);
  });
});
describe('suggestDbName (mirrors the API)', () => {
  it('derives a valid identifier', () => { expect(suggestDbName('Shop DB')).toBe('shop_db'); expect(suggestDbName('9 lives')).toBe('db_9_lives'); expect(suggestDbName('!!!')).toBe(''); expect(suggestDbName('a'.repeat(60)).length).toBeLessThanOrEqual(31); expect(suggestDbName('My-App')).toBe('my_app'); });
});
