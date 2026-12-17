import { SetMetadata } from '@nestjs/common';
import type { Permission } from '@panel/shared';
export const PUBLIC = 'isPublic', PERM = 'requiredPermission';
export const Public = () => SetMetadata(PUBLIC, true);
export const RequirePermission = (p: Permission) => SetMetadata(PERM, p);
export interface AuthUser { id: string; email: string; role: string; permissions: string[]; totpEnabled: boolean }
