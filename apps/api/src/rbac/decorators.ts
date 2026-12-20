import { SetMetadata } from '@nestjs/common';
import type { Permission } from '@panel/shared';
export const PUBLIC = 'isPublic', PERM = 'requiredPermission', SESSION_ONLY = 'sessionOnly';
export const Public = () => SetMetadata(PUBLIC, true);
/** The route works with a signed-in session only: an API token is refused (account, token and terminal management). */
export const SessionOnly = () => SetMetadata(SESSION_ONLY, true);
export const RequirePermission = (p: Permission) => SetMetadata(PERM, p);
export interface AuthUser { id: string; email: string; role: string; permissions: string[]; totpEnabled: boolean; viaToken?: string }
