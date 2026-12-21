export type AppStatus = 'created' | 'deploying' | 'running' | 'stopped' | 'failed';
export interface AppView {
  id: string; projectId: string; name: string; slug: string; sourceType: 'image' | 'upload' | 'git' | 'compose'; hasCompose: boolean; routeService: string | null;
  image: string | null; gitUrl: string | null; gitBranch: string | null; hasGitToken: boolean; dockerfile: string | null; rootDir: string | null;
  port: number | null; hostPort: number | null; memoryMb: number | null; cpus: number | null; restart: string;
  status: AppStatus; currentDeploymentId: string | null; createdAt: string;
  live: { deploymentId: string; number: number; hostPort: number | null; containerName: string; commit?: string | null; commitSubject?: string | null } | null;
}
export interface DeploymentView {
  id: string; appId: string; number: number; status: 'queued' | 'building' | 'starting' | 'live' | 'failed' | 'superseded';
  trigger: 'manual' | 'rollback' | 'pipeline'; imageRef: string | null; commit?: string | null; commitSubject?: string | null; hostPort: number | null; error: string | null; createdAt: string; finishedAt: string | null; logLength: number; envKeys: string[];
}
export interface EnvItem { key: string; secret: boolean; value: string | null }

export const appTone = (s: string) => (s === 'running' || s === 'live' ? 'bg-ok' : s === 'failed' ? 'bg-bad' : s === 'stopped' || s === 'superseded' || s === 'created' ? 'bg-mute' : 'bg-warn');
export const isActive = (s: string) => s === 'deploying' || s === 'queued' || s === 'building' || s === 'starting';
export const liveUrl = (a: Pick<AppView, 'live'>, host: string) => (a.live?.hostPort ? `http://${host}:${a.live.hostPort}` : null);
export const SOURCE_LABEL = { image: 'Docker image', upload: 'Upload', git: 'Git repository', compose: 'Docker Compose' } as const;
export interface ServiceView { service: string; container: string; state: string; health?: string; exitCode: number; ports: { private: number; public: number }[] }
export interface RegistryView { id: string; name: string; server: string; username: string; createdAt: string }
export interface ComposeCheck { ok: boolean; errors: string[]; services: { name: string; image: string; ports: { private: number; public?: number }[] }[] }
/** Parses KEY=value lines (blank lines and # comments ignored). */
export function parseEnvLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) { const l = raw.trim(); if (!l || l.startsWith('#')) continue; const i = l.indexOf('='); if (i > 0) out[l.slice(0, i).trim()] = l.slice(i + 1); }
  return out;
}
export const COMPOSE_EXAMPLE = 'services:\n  web:\n    image: nginx:1.27-alpine\n    ports:\n      - "8081:80"\n    volumes:\n      - site:/usr/share/nginx/html\nvolumes:\n  site: {}\n';
