import { BadRequestException, ConflictException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { USER_REPO } from '../infra/tokens';
import type { UserRepo } from '../users/types';
import { MIN_PASSWORD, hashPassword, verifyPassword } from './password';
import { RateLimiter } from './rate-limit.service';
import { SessionStore } from './session.store';
import { TotpService } from './totp.service';

@Injectable()
export class AuthService {
  private dummy = hashPassword('dummy-password-for-timing');
  constructor(@Inject(USER_REPO) private users: UserRepo, private sessions: SessionStore, private limiter: RateLimiter, private totp: TotpService, private audit: AuditService) {}

  async login(email: string, password: string, code: string | undefined, ip: string) {
    await this.limiter.check(email, ip);
    const user = await this.users.findByEmail(email);
    const ok = user ? await verifyPassword(user.passwordHash, password) : (await verifyPassword(await this.dummy, password), false);
    if (!user || !ok || user.disabled) return this.fail(email, ip, user?.id, 'bad_credentials');
    if (user.totpEnabled) {
      if (!code) throw new UnauthorizedException('TOTP_REQUIRED');
      if (/^\d{6}$/.test(code.trim())) { if (!this.totp.verify(user.totpSecretEnc, code.trim())) return this.fail(email, ip, user.id, 'bad_totp'); }
      else {
        const h = this.totp.hashCode(code);
        if (!user.recoveryHashes.includes(h)) return this.fail(email, ip, user.id, 'bad_recovery_code');
        await this.users.update(user.id, { recoveryHashes: user.recoveryHashes.filter((x) => x !== h) });
        await this.audit.record({ actorId: user.id, action: 'auth.recovery_code.used' });
      }
    }
    await this.limiter.reset(email, ip);
    await this.audit.record({ actorId: user.id, action: 'auth.login.success', meta: { ip } });
    return { sid: await this.sessions.create(user.id), user };
  }
  /**
   * Asks a signed-in user to prove who they are again before something sensitive (a terminal). Wrong answers are counted and
   * locked out like login attempts, and every failure is audited.
   */
  async reauthenticate(userId: string, password: string, code: string | undefined, ip: string) {
    const user = await this.users.findById(userId);
    if (!user || user.disabled) throw new UnauthorizedException('Invalid credentials');
    const key = `reauth:${user.email}`;
    await this.limiter.check(key, ip);
    const bad = async (reason: string): Promise<never> => { await this.limiter.fail(key, ip); await this.audit.record({ actorId: user.id, action: 'auth.reauth.failed', meta: { reason, ip } }); throw new UnauthorizedException('Invalid credentials'); };
    if (!(await verifyPassword(user.passwordHash, password))) return bad('bad_password');
    if (user.totpEnabled) {
      if (!code || !/^\d{6}$/.test(code.trim())) throw new UnauthorizedException('TOTP_REQUIRED');
      if (!this.totp.verify(user.totpSecretEnc, code.trim())) return bad('bad_totp');
    }
    await this.limiter.reset(key, ip);
    return user;
  }
  private async fail(email: string, ip: string, actorId: string | undefined, reason: string): Promise<never> {
    await this.limiter.fail(email, ip);
    await this.audit.record({ actorId, action: 'auth.login.failed', meta: { email, ip, reason } });
    throw new UnauthorizedException('Invalid credentials');
  }
  async changePassword(userId: string, oldPassword: string, newPassword: string) {
    if (newPassword.length < MIN_PASSWORD) throw new BadRequestException(`Password must be at least ${MIN_PASSWORD} characters`);
    const user = await this.users.findById(userId);
    if (!user || !(await verifyPassword(user.passwordHash, oldPassword))) throw new UnauthorizedException('Invalid credentials');
    await this.users.update(userId, { passwordHash: await hashPassword(newPassword) });
    await this.sessions.revokeAll(userId);
    await this.audit.record({ actorId: userId, action: 'auth.password.changed' });
    return this.sessions.create(userId);
  }
  async setup2fa(userId: string) {
    const user = (await this.users.findById(userId))!;
    // Starting again would replace the secret and switch two-factor sign-in off, with no password or code asked: it has to be turned off properly first.
    if (user.totpEnabled) throw new ConflictException('Two-factor sign-in is already on. Turn it off (this asks for your password) before setting it up again.');
    const s = this.totp.newSecret(user.email);
    await this.users.update(userId, { totpSecretEnc: s.enc, totpEnabled: false });
    return { secret: s.secret, otpauthUrl: s.otpauthUrl };
  }
  async enable2fa(userId: string, code: string) {
    const user = (await this.users.findById(userId))!;
    if (!this.totp.verify(user.totpSecretEnc, code)) throw new UnauthorizedException('Invalid code');
    const rc = this.totp.newRecoveryCodes();
    await this.users.update(userId, { totpEnabled: true, recoveryHashes: rc.hashes });
    await this.audit.record({ actorId: userId, action: 'auth.2fa.enabled' });
    return rc.codes;
  }
  async disable2fa(userId: string, password: string) {
    const user = (await this.users.findById(userId))!;
    if (!(await verifyPassword(user.passwordHash, password))) throw new UnauthorizedException('Invalid credentials');
    await this.users.update(userId, { totpEnabled: false, totpSecretEnc: null, recoveryHashes: [] });
    await this.audit.record({ actorId: userId, action: 'auth.2fa.disabled' });
  }
}
