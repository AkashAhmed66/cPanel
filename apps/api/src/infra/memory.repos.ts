import { randomUUID } from 'node:crypto';
import { ROLE_DEFAULTS, ROLES, type Permission, type RoleName } from '@panel/shared';
import type { AuditQuery, AuditRow, AuditStore, NewUser, RoleRepo, UserRecord, UserRepo } from '../users/types';

export class MemoryUserRepo implements UserRepo {
  private rows = new Map<string, UserRecord>();
  async findByEmail(email: string) { return [...this.rows.values()].find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null; }
  async findById(id: string) { return this.rows.get(id) ?? null; }
  async list() { return [...this.rows.values()]; }
  async create(u: NewUser) { const r = { ...u, id: randomUUID(), createdAt: new Date() }; this.rows.set(r.id, r); return r; }
  async update(id: string, patch: Partial<UserRecord>) { const r = { ...this.rows.get(id)!, ...patch }; this.rows.set(id, r); return r; }
  async delete(id: string) { this.rows.delete(id); }
  async countByRole(role: RoleName) { return [...this.rows.values()].filter((u) => u.role === role && !u.disabled).length; }
}
export class MemoryRoleRepo implements RoleRepo {
  private m = new Map<RoleName, Permission[]>(ROLES.map((r) => [r, [...ROLE_DEFAULTS[r]]]));
  async list() { return [...this.m].map(([name, permissions]) => ({ name, permissions })); }
  async get(name: string) { const p = this.m.get(name as RoleName); return p ? { name: name as RoleName, permissions: p } : null; }
  async setPermissions(name: RoleName, p: Permission[]) { this.m.set(name, p); }
}
export class MemoryAuditStore implements AuditStore {
  rows: AuditRow[] = [];
  async append(row: Omit<AuditRow, 'id' | 'createdAt'>) { this.rows.push({ ...row, id: randomUUID(), createdAt: new Date() }); }
  emailOf = (id: string) => (this.emails.get(id) ?? null); emails = new Map<string, string>();
  async list(q: AuditQuery) {
    return this.rows.filter((r) => (!q.action || r.action.startsWith(q.action)) && (!q.actorId || r.actorId === q.actorId)
      && (!q.before || r.createdAt < q.before.at || (r.createdAt.getTime() === q.before.at.getTime() && r.id < q.before.id)))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1)).slice(0, q.limit).map((r) => ({ ...r, actorEmail: r.actorId ? this.emailOf(r.actorId) : null }));
  }
}
