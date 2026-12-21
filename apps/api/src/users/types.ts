import type { Permission, RoleName } from '@panel/shared';

export interface UserRecord {
  id: string; email: string; passwordHash: string; role: RoleName; disabled: boolean;
  totpEnabled: boolean; totpSecretEnc: string | null; recoveryHashes: string[]; createdAt: Date;
}
export type NewUser = Omit<UserRecord, 'id' | 'createdAt'>;
export interface UserRepo {
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  list(): Promise<UserRecord[]>;
  create(u: NewUser): Promise<UserRecord>;
  update(id: string, patch: Partial<Omit<UserRecord, 'id'>>): Promise<UserRecord>;
  delete(id: string): Promise<void>;
  countByRole(role: RoleName): Promise<number>;
}
export interface RoleRepo {
  list(): Promise<{ name: RoleName; permissions: Permission[] }[]>;
  get(name: string): Promise<{ name: RoleName; permissions: Permission[] } | null>;
  setPermissions(name: RoleName, permissions: Permission[]): Promise<void>;
}
export interface AuditRow { id: string; actorId: string | null; action: string; target: string | null; meta: unknown; createdAt: Date }
export interface AuditQuery { limit: number; /** only actions starting with this */ action?: string; actorId?: string; /** return rows older than this cursor ("<iso time>|<id>") */ before?: { at: Date; id: string } }
export interface AuditStore { append(row: Omit<AuditRow, 'id' | 'createdAt'>): Promise<void>; list(q: AuditQuery): Promise<(AuditRow & { actorEmail: string | null })[]>; }
export const publicUser = (u: UserRecord) => ({ id: u.id, email: u.email, role: u.role, disabled: u.disabled, totpEnabled: u.totpEnabled, createdAt: u.createdAt });
