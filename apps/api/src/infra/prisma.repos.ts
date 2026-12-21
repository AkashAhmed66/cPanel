import type { Prisma, PrismaClient, User as DbUser } from '@prisma/client';
import { ROLE_DEFAULTS, ROLES, type Permission, type RoleName } from '@panel/shared';
import type { AuditQuery, AuditRow, AuditStore, NewUser, RoleRepo, UserRecord, UserRepo } from '../users/types';

const toUser = (u: DbUser): UserRecord => ({ id: u.id, email: u.email, passwordHash: u.passwordHash, role: u.roleName as RoleName, disabled: u.disabled, totpEnabled: u.totpEnabled, totpSecretEnc: u.totpSecretEnc, recoveryHashes: u.recoveryHashes, createdAt: u.createdAt });

export class PrismaUserRepo implements UserRepo {
  constructor(private db: PrismaClient) {}
  async findByEmail(email: string) { const u = await this.db.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } }); return u ? toUser(u) : null; }
  async findById(id: string) { const u = await this.db.user.findUnique({ where: { id } }); return u ? toUser(u) : null; }
  async list() { return (await this.db.user.findMany({ orderBy: { createdAt: 'asc' } })).map(toUser); }
  async create(u: NewUser) { const { role, ...rest } = u; return toUser(await this.db.user.create({ data: { ...rest, roleName: role } })); }
  async update(id: string, patch: Partial<Omit<UserRecord, 'id'>>) { const { role, ...rest } = patch; return toUser(await this.db.user.update({ where: { id }, data: { ...rest, ...(role ? { roleName: role } : {}) } })); }
  async delete(id: string) { await this.db.user.delete({ where: { id } }); }
  countByRole(role: RoleName) { return this.db.user.count({ where: { roleName: role, disabled: false } }); }
}

export class PrismaRoleRepo implements RoleRepo {
  constructor(private db: PrismaClient) {}
  async list() { return (await this.db.role.findMany()).map((r) => ({ name: r.name as RoleName, permissions: r.permissions as Permission[] })); }
  async get(name: string) { const r = await this.db.role.findUnique({ where: { name } }); return r ? { name: r.name as RoleName, permissions: r.permissions as Permission[] } : null; }
  async setPermissions(name: RoleName, permissions: Permission[]) { await this.db.role.update({ where: { name }, data: { permissions } }); }
}

export class PrismaAuditStore implements AuditStore {
  constructor(private db: PrismaClient) {}
  async list(q: AuditQuery) {
    const where: Prisma.AuditLogWhereInput = { ...(q.action ? { action: { startsWith: q.action } } : {}), ...(q.actorId ? { actorId: q.actorId } : {}),
      ...(q.before ? { OR: [{ createdAt: { lt: q.before.at } }, { createdAt: q.before.at, id: { lt: q.before.id } }] } : {}) };
    const rows = await this.db.auditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit, include: { actor: { select: { email: true } } } });
    return rows.map((r) => ({ id: r.id, actorId: r.actorId, action: r.action, target: r.target, meta: r.meta, createdAt: r.createdAt, actorEmail: r.actor?.email ?? null }));
  }
  async append(row: Omit<AuditRow, 'id' | 'createdAt'>) { await this.db.auditLog.create({ data: { actorId: row.actorId, action: row.action, target: row.target, meta: (row.meta ?? {}) as object } }); }
}

/** Idempotent: creates missing roles with defaults; never overwrites customised permissions. */
export async function seedRoles(db: PrismaClient) {
  // The two full-access roles always follow the catalog, so a permission added by an upgrade (say, pipelines) is never missing from the
  // people who run the panel. Other roles are left as an administrator configured them; new permissions are granted in the UI.
  const followCatalog = new Set(['super_admin', 'administrator']);
  for (const name of ROLES) await db.role.upsert({ where: { name }, update: followCatalog.has(name) ? { permissions: [...ROLE_DEFAULTS[name]] } : {}, create: { name, permissions: [...ROLE_DEFAULTS[name]] } });
}
