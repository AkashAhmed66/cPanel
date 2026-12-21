import { describe, expect, it } from 'vitest';
import { actorLabel, auditQuery, metaSummary } from './audit';

describe('audit helpers', () => {
  it('names who did it', () => {
    expect(actorLabel({ actorId: 'u', actorEmail: 'a@b.co', action: 'x' })).toBe('a@b.co');
    expect(actorLabel({ actorId: 'u', actorEmail: null, action: 'x' })).toBe('a removed account');
    expect(actorLabel({ actorId: null, actorEmail: null, action: 'backup.run.finished' })).toBe('the system');
    expect(actorLabel({ actorId: null, actorEmail: null, action: 'auth.password.reset.cli' })).toBe('someone on the server');
  });
  it('builds the query with only what is set', () => {
    expect(auditQuery({})).toBe('?limit=50');
    expect(auditQuery({ action: '  backup.  ', before: '2026-12-21T00:00:00.000Z|abc', limit: 20 })).toBe('?limit=20&action=backup.&before=2026-12-21T00%3A00%3A00.000Z%7Cabc');
  });
  it('summarises details on one line and skips empty values', () => {
    expect(metaSummary(null)).toBe(''); expect(metaSummary({ a: 1, b: null, c: '', d: 'x', e: { k: 1 } })).toBe('a: 1 · d: x · e: {"k":1}');
    expect(metaSummary({ long: 'y'.repeat(300) }, 50).length).toBe(50);
  });
});
