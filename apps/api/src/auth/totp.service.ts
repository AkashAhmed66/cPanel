import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { authenticator } from 'otplib';
import { SECRETS } from '../infra/tokens';
import type { SecretService } from '../secrets/secret.service';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

@Injectable()
export class TotpService {
  constructor(@Inject(SECRETS) private secrets: SecretService) {}
  newSecret(email: string) { const secret = authenticator.generateSecret(); return { secret, enc: this.secrets.encrypt(secret), otpauthUrl: authenticator.keyuri(email, 'Panel', secret) }; }
  verify(enc: string | null, code: string) { return !!enc && authenticator.check(code, this.secrets.decrypt(enc)); }
  newRecoveryCodes(n = 10) { const codes = Array.from({ length: n }, () => { const h = randomBytes(5).toString('hex'); return `${h.slice(0, 5)}-${h.slice(5)}`; }); return { codes, hashes: codes.map(sha) }; }
  hashCode(code: string) { return sha(code.trim().toLowerCase()); }
}
