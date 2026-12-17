import { describe, it, expect } from 'vitest';
import { PERMISSIONS, ROLE_DEFAULTS, ROLES } from './permissions';

describe('permission catalog', () => {
  it('every role default permission exists in the catalog', () => {
    for (const role of ROLES) {
      for (const p of ROLE_DEFAULTS[role]) expect(PERMISSIONS).toContain(p);
    }
  });
  it('super_admin has every permission', () => {
    expect([...ROLE_DEFAULTS.super_admin].sort()).toEqual([...PERMISSIONS].sort());
  });
  it('viewer has only view permissions', () => {
    for (const p of ROLE_DEFAULTS.viewer) expect(p.endsWith(':view')).toBe(true);
  });
  it('defines the six SRS roles', () => {
    expect([...ROLES].sort()).toEqual(['administrator','database_admin','developer','email_admin','super_admin','viewer']);
  });
});

describe('viewer sensitivity', () => {
  it('viewer cannot list users or read audit logs', () => {
    expect(ROLE_DEFAULTS.viewer).not.toContain('users:view');
    expect(ROLE_DEFAULTS.viewer).not.toContain('audit:view');
  });
});
