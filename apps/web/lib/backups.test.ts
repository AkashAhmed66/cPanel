import { describe, expect, it } from 'vitest';
import { ageText, describeCron, describeRetention, groupScopes, restoreWarning, verifyState } from './backups';

describe('verification state', () => {
  it('only a passed read-back counts as verified', () => {
    expect(verifyState({ status: 'succeeded', verifyOk: true, verifiedAt: 'x' })).toEqual({ label: 'Verified', tone: 'ok' });
    expect(verifyState({ status: 'succeeded', verifyOk: false, verifiedAt: 'x' }).tone).toBe('bad');
    expect(verifyState({ status: 'succeeded', verifyOk: null, verifiedAt: null })).toEqual({ label: 'Not verified', tone: 'mute' });
    expect(verifyState({ status: 'running', verifyOk: null, verifiedAt: null }).label).toBe('Not checked yet');
  });
});
describe('schedule text', () => {
  it('names presets and shows other expressions as UTC', () => { expect(describeCron('30 3 * * *')).toBe('Every night at 03:30'); expect(describeCron('5 4 * * 1')).toBe('cron 5 4 * * 1 (UTC)'); });
  it('describes retention', () => { expect(describeRetention({ keepLast: 1, keepDays: null })).toBe('Keeps the last 1 backup'); expect(describeRetention({ keepLast: 7, keepDays: 30 })).toBe('Keeps the last 7 backups, none older than 30 days'); });
});
describe('age', () => { it('reads naturally', () => { const now = Date.parse('2026-01-10T12:00:00Z'); expect(ageText(null, now)).toBe('never'); expect(ageText('2026-01-10T11:59:30Z', now)).toBe('just now'); expect(ageText('2026-01-10T11:00:00Z', now)).toBe('60 minutes ago'); expect(ageText('2026-01-10T06:00:00Z', now)).toBe('6 hours ago'); expect(ageText('2026-01-07T12:00:00Z', now)).toBe('3 days ago'); }); });
describe('restore warnings', () => { it('say what will be lost, and never offer the panel database', () => { expect(restoreWarning('volume')).toMatch(/replaced/); expect(restoreWarning('database')).toMatch(/lost/); expect(restoreWarning('panel')).toMatch(/cannot be restored from here/); }); });
describe('token scopes', () => {
  it('groups by area and never offers permissions that must stay with a person', () => {
    const g = groupScopes(['apps:view', 'apps:manage', 'users:manage', 'terminal:use', 'roles:manage', 'databases:view', 'users:view']);
    expect(g.map((x) => x.area)).toEqual(['apps', 'databases', 'users']); expect(g.flatMap((x) => x.scopes)).not.toEqual(expect.arrayContaining(['users:manage', 'terminal:use', 'roles:manage'])); expect(g[2].scopes).toEqual(['users:view']);
  });
});
