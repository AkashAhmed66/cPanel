import type { MetricSnapshot } from './metrics';

export class AgentUnavailableError extends Error { constructor(m = 'Host agent unavailable') { super(m); this.name = 'AgentUnavailableError'; } }
export class AgentNotFoundError extends Error { constructor(m = 'Not found') { super(m); this.name = 'AgentNotFoundError'; } }

export interface ContainerSummary { id: string; name: string; image: string; state: string; status: string; created: number; ports: { private: number; public?: number; type: string }[] }
export interface ContainerDetail extends ContainerSummary { restartCount: number; health?: string; mounts: unknown[]; networks: string[] }
export interface ContainerStats { cpuPercent: number; memUsed: number; memLimit: number }
export type ContainerAction = 'start' | 'stop' | 'restart';

const REF = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
export const isContainerRef = (s: string) => REF.test(s);

export class AgentClient {
  constructor(private baseUrl: string, private token: string, private timeoutMs = 15_000) {}

  /** @internal exposed for tests */
  async raw(path: string, init: RequestInit = {}): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(this.baseUrl + path, { ...init, headers: { ...(init.headers ?? {}), authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch {
      throw new AgentUnavailableError();
    }
    if (res.status === 404) throw new AgentNotFoundError();
    if (res.status === 401 || res.status >= 500) throw new AgentUnavailableError(`Host agent error (${res.status})`);
    if (res.status >= 400) throw new Error(`Agent rejected request (${res.status})`);
    return res;
  }
  private ref(id: string) { if (!isContainerRef(id)) throw new Error('Invalid container reference'); return encodeURIComponent(id); }
  private async json<T>(path: string): Promise<T> { return (await this.raw(path)).json() as Promise<T>; }

  health() { return this.json<{ status: string }>('/v1/health'); }
  metrics() { return this.json<MetricSnapshot>('/v1/metrics'); }
  containers() { return this.json<ContainerSummary[]>('/v1/containers'); }
  container(id: string) { return this.json<ContainerDetail>(`/v1/containers/${this.ref(id)}`); }
  stats(id: string) { return this.json<ContainerStats>(`/v1/containers/${this.ref(id)}/stats`); }
  async containerAction(id: string, action: ContainerAction): Promise<void> { await this.raw(`/v1/containers/${this.ref(id)}/${action}`, { method: 'POST' }); }
  async logs(id: string, tail = 100): Promise<string> { return (await this.raw(`/v1/containers/${this.ref(id)}/logs?tail=${Math.trunc(tail)}`)).text(); }
}
