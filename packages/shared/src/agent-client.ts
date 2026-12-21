import type { MetricSnapshot } from './metrics';

export class AgentUnavailableError extends Error { constructor(m = 'Host agent unavailable') { super(m); this.name = 'AgentUnavailableError'; } }
export class AgentNotFoundError extends Error { constructor(m = 'Not found') { super(m); this.name = 'AgentNotFoundError'; } }

export class AgentRejectedError extends Error { constructor(m: string, public detail?: string) { super(m); this.name = 'AgentRejectedError'; } }

export interface RunSpec {
  name: string; image: string; env?: Record<string, string>;
  ports?: { container: number; host: number; bind?: '0.0.0.0' | '127.0.0.1' }[]; volumes?: { name: string; target: string }[];
  restart?: 'no' | 'always' | 'unless-stopped' | 'on-failure'; memoryMb?: number; cpus?: number; labels?: Record<string, string>;
  /** Join a panel network (e.g. panel-apps) under stable aliases so the public nginx can reach the app by name. */
  network?: string; aliases?: string[];
  /** More panel networks to join (a database's private network). */
  extraNetworks?: string[];
  command?: string[]; nofile?: number;
  healthcheck?: { test: string[]; intervalSec: number; timeoutSec: number; retries: number; startPeriodSec: number };
}
export interface DbArgs { name?: string; password?: string; database?: string; privilege?: 'readwrite' | 'readonly' }
export interface DbOpResult { items?: string[]; info?: string }
export interface DbBackupInfo { file: string; kind: 'logical' | 'volume'; size: number }
const BACKUP_FILE = /^[a-z0-9][a-z0-9._-]{0,150}$/;
export const isBackupFile = (s: string) => BACKUP_FILE.test(s) && !s.includes('..');
export interface RegistryAuth { server: string; username: string; password: string }
export interface StackSpec { compose: string; env?: Record<string, string>; appId?: string; pull?: boolean; registries?: RegistryAuth[]; route?: { service: string; alias: string } }
export interface AcmeAccount { email: string; keyPem: string; registration: string }
export interface IssueResult { fullchain: string; privkey: string; account: AcmeAccount }
export interface SelfSignedCert { fullchain: string; privkey: string; notAfter: string }
export interface StackValidation { ok: boolean; errors: string[]; services: { name: string; image: string; ports: { private: number; public?: number }[] }[] }
export interface StackService { service: string; container: string; state: string; health?: string; exitCode: number; ports: { private: number; public: number }[] }
export type StackAction = 'start' | 'stop' | 'restart';
const STACK = /^panel-[a-z0-9][a-z0-9-]{0,40}$/;
export const isStackName = (s: string) => STACK.test(s);

export interface BuildResult { ok: boolean; image?: string; /** a Git build: the commit that was built */ commit?: string; commitSubject?: string; detected?: string; port?: number; error?: string; exitCode?: number; timedOut?: boolean; canceled?: boolean; truncated?: boolean }

export interface ImageInfo { id: string; tags: string[]; size: number; created: number; usedBy: string[]; dangling: boolean; removable: boolean; reason?: string }
export interface VolumeInfo { name: string; driver: string; created: string; size: number; usedBy: string[]; kind: 'panel' | 'application' | 'database' | 'mail' | 'ci' | 'other'; owner?: string; access: 'rw' | 'ro' | ''; removable: boolean; reason?: string }
export interface NetworkInfo { id: string; name: string; driver: string; scope: string; containers: string[]; protected: boolean; removable: boolean; reason?: string }
export interface TopInfo { titles: string[]; processes: string[][] }
export interface FileEntry { name: string; type: 'file' | 'dir' | 'link' | 'other'; size: number; mtime: number; mode: string }
export type FileRead = { binary: true; size: number } | { binary: false; truncated: boolean; content: string };

/** One sandboxed pipeline step. The agent has no field for privileges, mounts or networks: the sandbox is fixed on its side. */
export interface CIStepSpec {
  run: string; image: string; script: string; env?: Record<string, string>; workdir?: string; memoryMb?: number; cpus?: number; timeoutSec?: number; noNetwork?: boolean;
  cachePrefix?: string; caches?: { name: string; path: string }[];
}
export interface CIBuildSpec { run: string; context?: string; dockerfile?: string; tag: string; buildArgs?: Record<string, string> }
export interface GitBuildSpec { url: string; branch?: string; token?: string; tag: string; dockerfile?: string; root?: string; buildArgs?: Record<string, string>; registries?: RegistryAuth[] }
export type LineSink = (line: string) => void;
const RESULT = '@@RESULT ';

export interface ContainerSummary { id: string; name: string; image: string; state: string; status: string; created: number; ports: { private: number; public?: number; type: string }[]; labels?: Record<string, string> }
export interface ContainerDetail extends ContainerSummary { restartCount: number; health?: string; mounts: unknown[]; networks: string[] }
export interface ContainerStats { cpuPercent: number; memUsed: number; memLimit: number }
export type ContainerAction = 'start' | 'stop' | 'restart';

const REF = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
export const isContainerRef = (s: string) => REF.test(s);
export interface UpdaterRequest { action: 'check' | 'apply' | 'rollback'; ref?: string; restoreDb?: boolean; actor: string }
export interface UpdaterStatus {
  state: 'none' | 'running' | 'exited'; exitCode: number; action: string; ref: string; actor: string; startedAt: string; finishedAt: string; log: string;
  project: { dir: string; name: string; mountable: boolean };
}

export class AgentClient {
  constructor(private baseUrl: string, private token: string, private timeoutMs = 15_000) {}

  /** @internal exposed for tests */
  async raw(path: string, init: RequestInit = {}, timeoutMs = this.timeoutMs): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(this.baseUrl + path, { ...init, headers: { ...(init.headers ?? {}), authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new AgentUnavailableError();
    }
    if (res.status === 404) throw new AgentNotFoundError();
    if (res.status === 401 || res.status >= 500) throw new AgentUnavailableError(`Host agent error (${res.status})`);
    if (res.status >= 400) {
      const body = await res.json().catch(() => ({})) as { error?: string; output?: string };
      throw new AgentRejectedError(body.error ?? `Agent rejected request (${res.status})`, body.output);
    }
    return res;
  }

  /** POST/stream helper: forwards progress lines to `onLine` and returns the final @@RESULT payload. */
  private async stream(path: string, init: RequestInit, onLine: LineSink, timeoutMs: number): Promise<BuildResult> {
    const res = await this.raw(path, init, timeoutMs);
    if (!res.body) throw new AgentUnavailableError('Host agent returned no data');
    let result: BuildResult | undefined; let buf = '';
    const handle = (line: string) => {
      if (line.startsWith(RESULT)) { try { result = JSON.parse(line.slice(RESULT.length)) as BuildResult; } catch { /* ignore */ } }
      else if (line.trim() !== '') onLine(line);
    };
    try {
      const dec = new TextDecoder();
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
      }
      if (buf) handle(buf);
    } catch { throw new AgentUnavailableError('Lost connection to the host agent during the operation'); }
    return result ?? { ok: false, error: 'Host agent ended the stream without a result' };
  }
  private jsonInit(body: unknown): RequestInit { return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }; }
  private ref(id: string) { if (!isContainerRef(id)) throw new Error('Invalid container reference'); return encodeURIComponent(id); }
  private async json<T>(path: string): Promise<T> { return (await this.raw(path)).json() as Promise<T>; }
  private inflight = new Map<string, Promise<unknown>>();
  /** Requests for the same thing made while one is already on its way share that one answer (never an older one: it is dropped when it arrives). */
  private shared<T>(path: string): Promise<T> {
    const open = this.inflight.get(path); if (open) return open as Promise<T>;
    const p = this.json<T>(path).finally(() => this.inflight.delete(path)); this.inflight.set(path, p); return p;
  }

  health() { return this.json<{ status: string }>('/v1/health'); }
  metrics() { return this.shared<MetricSnapshot>('/v1/metrics'); }
  containers() { return this.shared<ContainerSummary[]>('/v1/containers'); }
  container(id: string) { return this.json<ContainerDetail>(`/v1/containers/${this.ref(id)}`); }
  stats(id: string) { return this.json<ContainerStats>(`/v1/containers/${this.ref(id)}/stats`); }
  async containerAction(id: string, action: ContainerAction): Promise<void> { await this.raw(`/v1/containers/${this.ref(id)}/${action}`, { method: 'POST' }); }
  async logs(id: string, tail = 100): Promise<string> { return (await this.raw(`/v1/containers/${this.ref(id)}/logs?tail=${Math.trunc(tail)}`)).text(); }

  pullImage(image: string, onLine: LineSink = () => {}, auth?: RegistryAuth) { return this.stream('/v1/images/pull', this.jsonInit({ image, ...(auth ? { auth } : {}) }), onLine, 15 * 60_000); }
  buildArchive(data: Uint8Array, o: { tag: string; dockerfile?: string; root?: string; registries?: RegistryAuth[] }, onLine: LineSink = () => {}) {
    const q = new URLSearchParams({ tag: o.tag, ...(o.dockerfile ? { dockerfile: o.dockerfile } : {}), ...(o.root ? { root: o.root } : {}) });
    return this.stream(`/v1/builds/archive?${q}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...(o.registries?.length ? { 'x-panel-registries': Buffer.from(JSON.stringify(o.registries)).toString('base64') } : {}) }, body: data as BodyInit }, onLine, 30 * 60_000);
  }
  buildGit(spec: GitBuildSpec, onLine: LineSink = () => {}) { return this.stream('/v1/builds/git', this.jsonInit(spec), onLine, 30 * 60_000); }
  async runContainer(spec: RunSpec): Promise<ContainerDetail> { return (await this.raw('/v1/containers', this.jsonInit(spec), 60_000)).json() as Promise<ContainerDetail>; }
  async removeContainer(id: string): Promise<void> { await this.raw(`/v1/containers/${this.ref(id)}`, { method: 'DELETE' }); }

  /** Verifies credentials against the registry; rejects with the registry's own message. */
  async checkRegistry(auth: RegistryAuth): Promise<void> { await this.raw('/v1/registries/check', this.jsonInit(auth), 30_000); }

  private stackRef(name: string) { if (!isStackName(name)) throw new Error('Invalid stack name'); return encodeURIComponent(name); }
  async validateStack(name: string, spec: StackSpec): Promise<StackValidation> { this.stackRef(name); return (await this.raw('/v1/stacks/validate', this.jsonInit({ name, ...spec }), 90_000)).json() as Promise<StackValidation>; }
  deployStack(name: string, spec: StackSpec, onLine: LineSink = () => {}) { return this.stream(`/v1/stacks/${this.stackRef(name)}/up`, this.jsonInit({ name, ...spec }), onLine, 20 * 60_000); }
  async stackStatus(name: string): Promise<StackService[]> { return (await this.raw(`/v1/stacks/${this.stackRef(name)}`, {}, 60_000)).json() as Promise<StackService[]>; }
  async stackAction(name: string, action: StackAction): Promise<void> { await this.raw(`/v1/stacks/${this.stackRef(name)}/${action}`, { method: 'POST' }, 4 * 60_000); }
  async stackLogs(name: string, service?: string, tail = 200): Promise<string> { const q = new URLSearchParams({ tail: String(Math.trunc(tail)), ...(service ? { service } : {}) }); return (await this.raw(`/v1/stacks/${this.stackRef(name)}/logs?${q}`, {}, 60_000)).text(); }
  async removeStack(name: string, volumes = false): Promise<void> { await this.raw(`/v1/stacks/${this.stackRef(name)}${volumes ? '?volumes=true' : ''}`, { method: 'DELETE' }, 6 * 60_000); }

  // ---- edge: nginx, certificates, networks ----
  /** Replaces the full set of generated site configs; rejects with the nginx diagnostics in `detail` if the test fails (previous config stays live). */
  async applyNginx(sites: Record<string, string>): Promise<{ output: string }> { return (await this.raw('/v1/nginx/sites', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sites }) }, 60_000)).json() as Promise<{ output: string }>; }
  async nginxSites(): Promise<Record<string, string>> { return ((await this.raw('/v1/nginx/sites', {}, 30_000)).json() as Promise<{ sites: Record<string, string> }>).then((r) => r.sites); }
  async nginxLogs(kind: 'access' | 'error', domain?: string, tail = 200): Promise<string> { const q = new URLSearchParams({ kind, tail: String(Math.trunc(tail)), ...(domain ? { domain } : {}) }); return (await this.raw(`/v1/nginx/logs?${q}`, {}, 30_000)).text(); }
  async putCert(domain: string, fullchain: string, privkey: string): Promise<void> { await this.raw(`/v1/certs/${encodeURIComponent(domain)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fullchain, privkey }) }, 30_000); }
  async deleteCert(domain: string): Promise<void> { await this.raw(`/v1/certs/${encodeURIComponent(domain)}`, { method: 'DELETE' }, 30_000); }
  async selfSignedCert(domains: string[], days = 365): Promise<SelfSignedCert> { return (await this.raw('/v1/certs/selfsigned', this.jsonInit({ domains, days }), 30_000)).json() as Promise<SelfSignedCert>; }
  /** HTTP-01 issuance; can take a minute. Rejects with the CA's message on failure. */
  async issueCert(req: { domains: string[]; email: string; directoryUrl: string; account?: AcmeAccount; challenge?: 'http-01' | 'dns-01' }): Promise<IssueResult> { return (await this.raw('/v1/acme/issue', this.jsonInit(req), 5 * 60_000)).json() as Promise<IssueResult>; }
  async revokeCert(req: { fullchain: string; directoryUrl: string; account: AcmeAccount }): Promise<void> { await this.raw('/v1/acme/revoke', this.jsonInit(req), 60_000); }
  async attachNetwork(container: string, network: string, alias: string): Promise<void> { this.ref(container); await this.raw('/v1/networks/attach', this.jsonInit({ container, network, alias }), 30_000); }

  // ---- Docker inventory (images, volumes, networks), processes ----
  images() { return this.json<ImageInfo[]>('/v1/admin/images'); }
  async removeImage(id: string): Promise<void> { await this.raw(`/v1/admin/images/${encodeURIComponent(id)}`, { method: 'DELETE' }, 60_000); }
  async pruneImages(): Promise<{ removed: number; bytes: number }> { return (await this.raw('/v1/admin/images/prune', { method: 'POST' }, 5 * 60_000)).json() as Promise<{ removed: number; bytes: number }>; }
  volumes() { return this.json<VolumeInfo[]>('/v1/admin/volumes'); }
  async removeUnusedVolume(name: string): Promise<void> { await this.raw(`/v1/admin/volumes/${encodeURIComponent(name)}`, { method: 'DELETE' }, 60_000); }
  networks() { return this.json<NetworkInfo[]>('/v1/admin/networks'); }
  async removeNetworkById(id: string): Promise<void> { await this.raw(`/v1/admin/networks/${encodeURIComponent(id)}`, { method: 'DELETE' }, 60_000); }
  top(id: string) { return this.json<TopInfo>(`/v1/containers/${this.ref(id)}/top`); }

  // ---- file manager (inside an application's or database's volume) ----
  private fq(vol: string, sub: string, q: Record<string, string> = {}) { return `/v1/files/${encodeURIComponent(vol)}${sub}?${new URLSearchParams(q)}`; }
  fileAccess(vol: string) { return this.json<{ access: 'rw' | 'ro' }>(this.fq(vol, '/access')); }
  fileList(vol: string, path: string) { return this.json<FileEntry[]>(this.fq(vol, '/list', { path })); }
  fileRead(vol: string, path: string) { return this.json<FileRead>(this.fq(vol, '/read', { path })); }
  fileSearch(vol: string, path: string, q: string) { return this.json<FileEntry[]>(this.fq(vol, '/search', { path, q })); }
  /** Writes a file; `body` is a Buffer or a stream (then `size` is required: the agent needs the length first). */
  async fileWrite(vol: string, dir: string, name: string, body: Uint8Array | NodeJS.ReadableStream, size: number, overwrite: boolean): Promise<void> {
    const init: RequestInit & { duplex?: string } = { method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'content-length': String(size) }, body: body as any, ...(body instanceof Uint8Array ? {} : { duplex: 'half' }) };
    await this.raw(this.fq(vol, '/file', { dir, name, overwrite: String(overwrite) }), init, 30 * 60_000);
  }
  private async fileOp(vol: string, sub: string, body: unknown): Promise<void> { await this.raw(this.fq(vol, sub), this.jsonInit(body), 5 * 60_000); }
  fileMkdir(vol: string, path: string) { return this.fileOp(vol, '/mkdir', { path }); }
  fileMove(vol: string, from: string, to: string) { return this.fileOp(vol, '/move', { from, to }); }
  fileCopy(vol: string, from: string, to: string) { return this.fileOp(vol, '/copy', { from, to }); }
  fileExtract(vol: string, path: string, dest: string) { return this.fileOp(vol, '/extract', { path, dest }); }
  async fileDelete(vol: string, path: string): Promise<void> { await this.raw(this.fq(vol, '', { path }), { method: 'DELETE' }, 5 * 60_000); }
  /** The raw response, so a large download can be piped to the browser without being held in memory. */
  fileDownload(vol: string, path: string): Promise<Response> { return this.raw(this.fq(vol, '/download', { path }), {}, 30 * 60_000); }
  /** Where the terminal socket lives (the API opens it with the agent token). */
  shellUrl(id: string, cols: number, rows: number) { return { url: `${this.baseUrl.replace(/^http/, 'ws')}/v1/exec/${this.ref(id)}?cols=${Math.trunc(cols)}&rows=${Math.trunc(rows)}`, token: this.token }; }

  // ---- backups ----
  /** The whole volume as a tar stream (application and mail volumes only). */
  volumeArchive(vol: string): Promise<Response> { return this.raw(`/v1/vbackup/${encodeURIComponent(vol)}`, {}, 6 * 3600_000); }
  /** Puts a tar stream into the volume, emptying it first when `wipe`. */
  async volumeRestore(vol: string, body: NodeJS.ReadableStream, wipe: boolean): Promise<void> {
    const init: RequestInit & { duplex: string } = { method: 'PUT', headers: { 'content-type': 'application/x-tar' }, body: body as any, duplex: 'half' };
    await this.raw(`/v1/vbackup/${encodeURIComponent(vol)}?wipe=${wipe}`, init, 6 * 3600_000);
  }
  /** Stores a database backup file (kept elsewhere) so the engine's restore can read it. */
  async putBackup(file: string, body: NodeJS.ReadableStream): Promise<void> {
    if (!isBackupFile(file)) throw new Error('Invalid backup file');
    const init: RequestInit & { duplex: string } = { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: body as any, duplex: 'half' };
    await this.raw(`/v1/backups/${encodeURIComponent(file)}`, init, 6 * 3600_000);
  }

  // ---- updater ----
  /** Starts the panel's updater container (check, apply or rollback). Resolves once it has started; progress is read with `updater()`. */
  async startUpdater(req: UpdaterRequest): Promise<void> { await this.raw('/v1/updater', this.jsonInit(req)); }
  updater(tail = 400) { return this.json<UpdaterStatus>(`/v1/updater?tail=${Math.max(1, Math.min(5000, Math.trunc(tail)))}`); }

  // ---- CI ----
  /** Runs a step in a fresh sandboxed container; resolves with the exit code once it ends (ok=false means the agent could not run it at all). */
  ciStep(spec: CIStepSpec, onLine: LineSink = () => {}) { return this.stream('/v1/ci/steps', this.jsonInit(spec), onLine, ((spec.timeoutSec ?? 3600) + 120) * 1000); }
  /** Builds an image from a run's workspace. */
  ciBuild(spec: CIBuildSpec, onLine: LineSink = () => {}) { return this.stream('/v1/ci/builds', this.jsonInit(spec), onLine, 30 * 60_000); }
  async ciCancel(run: string): Promise<void> { await this.raw(`/v1/ci/runs/${encodeURIComponent(run)}/cancel`, { method: 'POST' }, 30_000); }
  async ciRemove(run: string): Promise<void> { await this.raw(`/v1/ci/runs/${encodeURIComponent(run)}`, { method: 'DELETE' }, 60_000); }
  async ciRemoveCache(prefix: string, name: string): Promise<void> { await this.raw(`/v1/ci/caches/${encodeURIComponent(prefix)}/${encodeURIComponent(name)}`, { method: 'DELETE' }, 60_000); }

  // ---- databases ----
  /** One operation from the agent's fixed catalogue (users, databases, version). Never a free-form command. */
  async dbOp(container: string, op: string, args: DbArgs = {}): Promise<DbOpResult> { this.ref(container); return (await this.raw(`/v1/db/${encodeURIComponent(container)}/op`, this.jsonInit({ op, args }), 5 * 60_000)).json() as Promise<DbOpResult>; }
  /** Online dump (or a cold volume copy for engines without one). Can take a long time. */
  async dbBackup(container: string): Promise<DbBackupInfo> { this.ref(container); return (await this.raw(`/v1/db/${encodeURIComponent(container)}/backup`, { method: 'POST' }, 2 * 3600_000)).json() as Promise<DbBackupInfo>; }
  async dbRestore(container: string, file: string): Promise<void> { this.ref(container); if (!isBackupFile(file)) throw new Error('Invalid backup file'); await this.raw(`/v1/db/${encodeURIComponent(container)}/restore`, this.jsonInit({ file }), 2 * 3600_000); }
  /** The raw response, so large backups can be streamed to the caller without buffering. */
  async backupResponse(file: string): Promise<Response> { if (!isBackupFile(file)) throw new Error('Invalid backup file'); return this.raw(`/v1/backups/${encodeURIComponent(file)}`, {}, 3600_000); }
  async deleteBackup(file: string): Promise<void> { if (!isBackupFile(file)) throw new Error('Invalid backup file'); await this.raw(`/v1/backups/${encodeURIComponent(file)}`, { method: 'DELETE' }, 60_000); }
  async removeVolume(name: string): Promise<void> { await this.raw(`/v1/volumes/${encodeURIComponent(name)}`, { method: 'DELETE' }, 60_000); }
  async removeNetwork(name: string): Promise<void> { await this.raw(`/v1/networks/${encodeURIComponent(name)}`, { method: 'DELETE' }, 60_000); }
}
