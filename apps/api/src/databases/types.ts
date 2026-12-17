export type DbStatus = 'creating' | 'running' | 'stopped' | 'failed' | 'updating' | 'restoring';

export interface DbInstanceRecord {
  id: string; name: string; slug: string; engine: string; version: string; status: DbStatus;
  containerName: string; networkName: string; volumeName: string;
  rootUser: string; rootPasswordEnc: string; database: string | null;
  memoryMb: number; cpus: number | null; externalEnabled: boolean; externalPort: number | null; adminerEnabled: boolean;
  lastError: string | null; log: string; createdAt: Date; updatedAt: Date;
}
export type NewDbInstance = Pick<DbInstanceRecord, 'name' | 'slug' | 'engine' | 'version' | 'containerName' | 'networkName' | 'volumeName' | 'rootUser' | 'rootPasswordEnc' | 'database' | 'memoryMb' | 'cpus' | 'externalEnabled'>;

export interface DbUserRecord { id: string; instanceId: string; name: string; passwordEnc: string; privilege: 'readwrite' | 'readonly'; database: string; appId: string | null; createdAt: Date }
export interface DbBackupRecord { id: string; instanceId: string; file: string | null; kind: 'logical' | 'volume' | null; sizeBytes: number | null; status: 'running' | 'ready' | 'failed'; error: string | null; note: string; actorId: string | null; createdAt: Date }
export interface DbLinkRecord { id: string; instanceId: string; appId: string; envName: string; userName: string | null; createdAt: Date }

export const MAX_DB_LOG = 200_000;

export interface DbRepo {
  list(): Promise<DbInstanceRecord[]>;
  get(id: string): Promise<DbInstanceRecord | null>;
  findBySlug(slug: string): Promise<DbInstanceRecord | null>;
  create(d: NewDbInstance): Promise<DbInstanceRecord>;
  update(id: string, patch: Partial<Omit<DbInstanceRecord, 'id'>>): Promise<DbInstanceRecord>;
  appendLog(id: string, text: string): Promise<void>;
  delete(id: string): Promise<void>;

  listUsers(instanceId: string): Promise<DbUserRecord[]>;
  getUser(instanceId: string, name: string): Promise<DbUserRecord | null>;
  upsertUser(u: Omit<DbUserRecord, 'id' | 'createdAt'>): Promise<DbUserRecord>;
  deleteUser(instanceId: string, name: string): Promise<void>;

  listBackups(instanceId: string): Promise<DbBackupRecord[]>;
  getBackup(id: string): Promise<DbBackupRecord | null>;
  createBackup(b: { instanceId: string; note: string; actorId: string | null }): Promise<DbBackupRecord>;
  updateBackup(id: string, patch: Partial<Omit<DbBackupRecord, 'id'>>): Promise<DbBackupRecord>;
  deleteBackup(id: string): Promise<void>;

  listLinks(instanceId: string): Promise<DbLinkRecord[]>;
  linksForApp(appId: string): Promise<(DbLinkRecord & { instance: DbInstanceRecord })[]>;
  createLink(l: Omit<DbLinkRecord, 'id' | 'createdAt'>): Promise<DbLinkRecord>;
  deleteLink(instanceId: string, appId: string): Promise<void>;
}
