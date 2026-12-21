export type SourceType = 'image' | 'upload' | 'git' | 'compose';
export type AppStatus = 'created' | 'deploying' | 'running' | 'stopped' | 'failed';
export type DeploymentStatus = 'queued' | 'building' | 'starting' | 'live' | 'failed' | 'superseded';
export interface CurrentDeployment { id: string; number: number; status: DeploymentStatus; hostPort: number | null; containerName: string | null; commit: string | null; commitSubject: string | null }

export interface Project { id: string; name: string; description: string; createdAt: Date }
export interface AppRecord {
  id: string; projectId: string; name: string; slug: string; sourceType: SourceType;
  image: string | null; gitUrl: string | null; gitBranch: string | null; gitTokenEnc: string | null; composeEnc: string | null; routeService: string | null;
  dockerfile: string | null; rootDir: string | null;
  port: number | null; hostPort: number | null; memoryMb: number | null; cpus: number | null; restart: string;
  status: AppStatus; currentDeploymentId: string | null; createdAt: Date; updatedAt: Date;
}
export type NewApp = Omit<AppRecord, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'currentDeploymentId'>;
export interface EnvRecord { key: string; valueEnc: string; secret: boolean }

/** Everything needed to start a deployment's container again later (rollback). Env values stay encrypted. */
export interface Snapshot {
  port: number | null; hostPort: number | null; memoryMb: number | null; cpus: number | null; restart: string;
  env: Record<string, { valueEnc: string; secret: boolean }>;
  composeEnc?: string | null;
}
export interface RegistryRecord { id: string; name: string; server: string; username: string; passwordEnc: string; createdAt: Date }
export interface DeploymentRecord {
  id: string; appId: string; number: number; status: DeploymentStatus; trigger: 'manual' | 'rollback' | 'pipeline';
  imageRef: string | null; commit: string | null; commitSubject: string | null; containerId: string | null; containerName: string | null; hostPort: number | null;
  log: string; error: string | null; snapshot: Snapshot; actorId: string | null; createdAt: Date; finishedAt: Date | null;
}

/** A deployment without its build log and environment snapshot: what lists show. */
export type DeploymentSummary = Omit<DeploymentRecord, 'log' | 'snapshot'>;
export interface DeploymentQuery { limit: number; appId?: string; status?: DeploymentStatus; before?: { at: Date; id: string } }

export const MAX_LOG = 1_000_000;

export interface AppRepo {
  listProjects(): Promise<Project[]>;
  getProject(id: string): Promise<Project | null>;
  findProjectByName(name: string): Promise<Project | null>;
  createProject(name: string, description: string): Promise<Project>;
  listApps(): Promise<AppRecord[]>;
  getApp(id: string): Promise<AppRecord | null>;
  findAppBySlug(slug: string): Promise<AppRecord | null>;
  createApp(a: NewApp): Promise<AppRecord>;
  updateApp(id: string, patch: Partial<Omit<AppRecord, 'id'>>): Promise<AppRecord>;
  deleteApp(id: string): Promise<void>;
  listEnv(appId: string): Promise<EnvRecord[]>;
  setEnv(appId: string, e: EnvRecord): Promise<void>;
  deleteEnv(appId: string, key: string): Promise<boolean>;
  createDeployment(d: Omit<DeploymentRecord, 'id' | 'number' | 'createdAt' | 'finishedAt' | 'log' | 'error' | 'commit' | 'commitSubject' | 'containerId' | 'containerName' | 'hostPort' | 'status'> & { status?: DeploymentStatus }): Promise<DeploymentRecord>;
  getDeployment(id: string): Promise<DeploymentRecord | null>;
  listDeployments(appId: string): Promise<DeploymentRecord[]>;
  /** Newest first across all applications (or one), without logs. */
  recentDeployments(q: DeploymentQuery): Promise<DeploymentSummary[]>;
  /** The newest deployment of each of these applications, whatever its outcome. */
  latestDeployments(appIds: string[]): Promise<DeploymentSummary[]>;
  /** The few fields a list needs about each app's current deployment, for all of them in one query, without the build logs and env snapshots. */
  currentDeployments(ids: string[]): Promise<CurrentDeployment[]>;
  updateDeployment(id: string, patch: Partial<Omit<DeploymentRecord, 'id'>>): Promise<DeploymentRecord>;
  appendLog(id: string, text: string): Promise<void>;
  listRegistries(): Promise<RegistryRecord[]>;
  getRegistry(id: string): Promise<RegistryRecord | null>;
  findRegistryByServer(server: string): Promise<RegistryRecord | null>;
  createRegistry(r: Omit<RegistryRecord, 'id' | 'createdAt'>): Promise<RegistryRecord>;
  updateRegistry(id: string, patch: Partial<Omit<RegistryRecord, 'id'>>): Promise<RegistryRecord>;
  deleteRegistry(id: string): Promise<void>;
}
