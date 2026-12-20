export interface TokenRecord {
  id: string; userId: string; name: string; prefix: string; tokenHash: string; scopes: string[]; expiresAt: Date | null; revokedAt: Date | null;
  lastUsedAt: Date | null; rateLimit: number; createdAt: Date;
}
export type NewToken = Pick<TokenRecord, 'userId' | 'name' | 'prefix' | 'tokenHash' | 'scopes' | 'expiresAt' | 'rateLimit'>;
export interface TokenRepo {
  create(t: NewToken): Promise<TokenRecord>;
  findByHash(hash: string): Promise<TokenRecord | null>;
  get(id: string): Promise<TokenRecord | null>;
  listForUser(userId: string): Promise<TokenRecord[]>;
  listAll(): Promise<TokenRecord[]>;
  update(id: string, patch: Partial<Pick<TokenRecord, 'revokedAt' | 'lastUsedAt'>>): Promise<TokenRecord>;
}
