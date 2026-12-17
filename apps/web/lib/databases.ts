export interface EngineInfo {
  id: string; name: string; category: 'relational' | 'document' | 'keyvalue' | 'analytics' | 'search'; description: string; versions: string[]; defaultVersion: string;
  port: number; database: boolean; memoryMb: number; minMemoryMb: number; capabilities: { users: 'none' | 'sql'; backup: 'logical' | 'volume' }; envName: string;
}
export type DbStatus = 'creating' | 'running' | 'stopped' | 'failed' | 'updating' | 'restoring';
export interface DbView {
  id: string; name: string; slug: string; engine: string; engineName: string; category: EngineInfo['category'] | null; version: string; status: DbStatus;
  state: string | null; health: string | null; containerName: string; networkName: string; database: string | null; memoryMb: number; cpus: number | null;
  externalEnabled: boolean; externalPort: number | null; lastError: string | null; createdAt: string; capabilities: EngineInfo['capabilities'] | null; port: number | null; linkedApps: number;
  adminer: { supported: boolean; enabled: boolean; path: string | null };
}
export interface DbConnection { user: string; password: string; database: string | null; envName: string; internal: { host: string; port: number; url: string }; external: { host: string | null; port: number; url: string } | null }
export interface DbUserRow { name: string; privilege: 'readwrite' | 'readonly'; database: string; appId: string | null; appName: string | null; inEngine: boolean | null; createdAt: string }
export interface DbBackupRow { id: string; file: string | null; kind: 'logical' | 'volume' | null; sizeBytes: number | null; status: 'running' | 'ready' | 'failed'; error: string | null; note: string; createdAt: string }
export interface DbLinkRow { appId: string; appName: string | null; envName: string; userName: string | null; createdAt: string }
export interface DbStats { status: string; state?: string; health: string | null; cpuPercent: number | null; memUsed: number | null; memLimit: number | null; version: string | null }

export const CATEGORY_LABEL: Record<EngineInfo['category'], string> = { relational: 'Relational', document: 'Document', keyvalue: 'Key-value & cache', analytics: 'Analytics', search: 'Search' };
export const CATEGORY_ORDER: EngineInfo['category'][] = ['relational', 'document', 'keyvalue', 'analytics', 'search'];

/** green = healthy, amber = starting/changing, red = failed/unhealthy, grey = stopped. */
export function dbTone(d: Pick<DbView, 'status' | 'health'>): string {
  if (d.status === 'failed' || d.health === 'unhealthy') return 'bg-bad';
  if (d.status === 'stopped') return 'bg-mute';
  if (d.status !== 'running' || d.health === 'starting') return 'bg-warn';
  return 'bg-ok';
}
export const dbStatusText = (d: Pick<DbView, 'status' | 'health'>) => (d.status === 'running' && d.health && d.health !== 'healthy' ? `running (${d.health})` : d.status);
export const busy = (s: string) => s === 'creating' || s === 'updating' || s === 'restoring';

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}
/** Group engines for the picker, in a stable order. */
export function groupEngines(list: EngineInfo[]): { category: EngineInfo['category']; engines: EngineInfo[] }[] {
  return CATEGORY_ORDER.map((c) => ({ category: c, engines: list.filter((e) => e.category === c) })).filter((g) => g.engines.length > 0);
}
/** The database name the API would derive from an instance name (so the form can show it). */
export function suggestDbName(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '');
  if (!slug) return '';
  return (/^[a-z]/.test(slug) ? slug : `db_${slug}`).replace(/-/g, '_').slice(0, 31);
}
