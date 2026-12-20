import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PERMISSIONS, ROLES, type Permission, type RoleName } from '@panel/shared';
import { AuditService } from '../audit/audit.service';
import { MIN_PASSWORD, hashPassword } from '../auth/password';
import { SessionStore } from '../auth/session.store';
import { ROLE_REPO, USER_REPO } from '../infra/tokens';
import { publicUser, type RoleRepo, type UserRepo } from './types';

export interface Actor { id: string; role: string; permissions: string[] }

@Injectable()
export class UsersService {
  constructor(@Inject(USER_REPO) private users: UserRepo, @Inject(ROLE_REPO) private roles: RoleRepo, private audit: AuditService, private sessions: SessionStore) {}
  async list() { return (await this.users.list()).map(publicUser); }
  async create(actor: Actor, b: { email: string; password: string; role: string }) {
    if (!ROLES.includes(b.role as RoleName)) throw new BadRequestException('Unknown role');
    this.guardTopRole(actor, b.role);
    if (b.password.length < MIN_PASSWORD) throw new BadRequestException(`Password must be at least ${MIN_PASSWORD} characters`);
    if (await this.users.findByEmail(b.email)) throw new ConflictException('Email already in use');
    const u = await this.users.create({ email: b.email, passwordHash: await hashPassword(b.password), role: b.role as RoleName, disabled: false, totpEnabled: false, totpSecretEnc: null, recoveryHashes: [] });
    await this.audit.record({ actorId: actor.id, action: 'user.created', target: u.id, meta: { email: u.email, role: u.role, password: b.password } });
    return publicUser(u);
  }
  private async guardLastSuperAdmin(id: string, becomesNonAdmin: boolean) {
    const u = await this.users.findById(id); if (!u) throw new NotFoundException('User not found');
    if (becomesNonAdmin && u.role === 'super_admin' && !u.disabled && (await this.users.countByRole('super_admin')) <= 1) throw new ConflictException('Cannot remove the last super admin');
    return u;
  }
  /** Only a super admin can hand out the super admin role or touch someone who has it; otherwise "manage users" would mean "become super admin". */
  private guardTopRole(actor: Actor, role: string) { if (role === 'super_admin' && actor.role !== 'super_admin') throw new ForbiddenException('Only a super admin can do that to a super admin account'); }

  async update(actor: Actor, id: string, b: { role?: string; disabled?: boolean }) {
    if (b.role !== undefined && !ROLES.includes(b.role as RoleName)) throw new BadRequestException('Unknown role');
    const target = await this.users.findById(id); if (!target) throw new NotFoundException('User not found');
    if (b.role !== undefined) { this.guardTopRole(actor, b.role); this.guardTopRole(actor, target.role); if (id === actor.id && b.role !== target.role) throw new ForbiddenException('You cannot change your own role'); }
    this.guardTopRole(actor, target.role);
    await this.guardLastSuperAdmin(id, (b.role !== undefined && b.role !== 'super_admin') || b.disabled === true);
    const u = await this.users.update(id, { ...(b.role ? { role: b.role as RoleName } : {}), ...(b.disabled !== undefined ? { disabled: b.disabled } : {}) });
    if (b.disabled) await this.sessions.revokeAll(id);
    await this.audit.record({ actorId: actor.id, action: 'user.updated', target: id, meta: b });
    return publicUser(u);
  }
  async remove(actor: Actor, id: string) {
    const target = await this.users.findById(id); if (!target) throw new NotFoundException('User not found');
    this.guardTopRole(actor, target.role);
    await this.guardLastSuperAdmin(id, true);
    await this.users.delete(id); await this.sessions.revokeAll(id);
    await this.audit.record({ actorId: actor.id, action: 'user.deleted', target: id });
  }
  listRoles() { return this.roles.list(); }
  async setRole(actor: Actor, name: string, permissions: string[]) {
    if (name === 'super_admin') throw new ForbiddenException('super_admin permissions are immutable');
    if (!(await this.roles.get(name))) throw new NotFoundException('Role not found');
    const bad = permissions.filter((p) => !PERMISSIONS.includes(p as Permission)); if (bad.length) throw new BadRequestException(`Unknown permissions: ${bad.join(', ')}`);
    // nobody can grant a permission they do not hold themselves
    const over = permissions.filter((p) => !actor.permissions.includes(p)); if (over.length) throw new ForbiddenException(`You cannot grant permissions you do not have (${over.join(', ')})`);
    await this.roles.setPermissions(name as RoleName, permissions as Permission[]);
    await this.audit.record({ actorId: actor.id, action: 'role.updated', target: name, meta: { permissions } });
  }
}
