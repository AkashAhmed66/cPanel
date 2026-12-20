import { describe, expect, it } from 'vitest';
import { applyBlocker, latestCheck, outcomeLabel, rollbackOffer, shortSha, type CheckResult, type UpdateRun, type UpdatesStatus } from './updates';

const check = (o: Partial<CheckResult> = {}): CheckResult => ({ action: 'check', ok: true, current: { sha: 'a'.repeat(40), subject: 's', date: '' }, target: { sha: 'b'.repeat(40), subject: 't', date: '' }, branch: 'main', ref: '', ahead: 2, behind: 0, canFastForward: true, dirty: false, hostPathOk: true, migrations: [], shortstat: '', commits: [], ...o });
const run = (o: Partial<UpdateRun> = {}): UpdateRun => ({ action: 'apply', ref: null, actorId: 'u', state: 'exited', outcome: 'succeeded', exitCode: 0, startedAt: '', finishedAt: '', result: { ok: true }, log: [], ...o });
const linux = { dir: '/opt/panel', name: 'panel', mountable: true };

describe('updates helpers', () => {
  it('shortens commit ids', () => { expect(shortSha('a'.repeat(40))).toBe('aaaaaaaa'); expect(shortSha(null)).toBe(''); });
  it('says what happened in plain words', () => {
    expect(outcomeLabel({ action: 'apply', outcome: 'running' })).toEqual({ text: 'Update running…', tone: 'warn' });
    expect(outcomeLabel({ action: 'apply', outcome: 'failed' }).text).toMatch(/undone/);
    expect(outcomeLabel({ action: 'apply', outcome: 'rollback_failed' }).tone).toBe('bad');
    expect(outcomeLabel({ action: 'apply', outcome: 'refused' }).tone).toBe('warn');
    expect(outcomeLabel({ action: 'check', outcome: 'succeeded' }).text).toBe('Check finished');
    expect(outcomeLabel({ action: 'rollback', outcome: 'rolled_back' }).text).toBe('Rolled back');
    expect(outcomeLabel({ action: 'apply', outcome: 'interrupted' }).tone).toBe('bad');
  });
  it('blocks an update with a reason, in order of importance', () => {
    expect(applyBlocker(null, linux)).toMatch(/Check for updates first/);
    expect(applyBlocker(check(), { ...linux, mountable: false })).toMatch(/Linux server/);
    expect(applyBlocker(check({ dirty: true }), linux)).toMatch(/local changes/);
    expect(applyBlocker(check({ canFastForward: false, behind: 1 }), linux)).toMatch(/does not continue/);
    expect(applyBlocker(check({ ahead: 0 }), linux)).toMatch(/up to date/);
    expect(applyBlocker(check(), linux)).toBeNull();
  });
  it('uses the last run as the check only when it is a check that worked', () => {
    const s = (r: UpdateRun | null): UpdatesStatus => ({ supported: true, project: linux, run: r });
    expect(latestCheck(s(run({ action: 'check', result: check() })))?.ahead).toBe(2);
    expect(latestCheck(s(run({ action: 'check', outcome: 'failed', result: { ok: false } })))).toBeNull();
    expect(latestCheck(s(run({ action: 'apply' })))).toBeNull();
    expect(latestCheck(s(null))).toBeNull(); expect(latestCheck(undefined)).toBeNull();
  });
  it('offers a rollback only after a real update, and says when the database must be restored too', () => {
    expect(rollbackOffer(null).possible).toBe(false);
    expect(rollbackOffer(run({ action: 'check' })).possible).toBe(false);
    expect(rollbackOffer(run({ outcome: 'failed' })).possible).toBe(false);
    expect(rollbackOffer(run({ result: { ok: true, upToDate: true } })).possible).toBe(false);
    expect(rollbackOffer(run({ result: { ok: true, migrationsApplied: 0 } }))).toEqual({ possible: true, needsDatabaseRestore: false });
    expect(rollbackOffer(run({ result: { ok: true, migrationsApplied: 2 } }))).toEqual({ possible: true, needsDatabaseRestore: true });
  });
});
