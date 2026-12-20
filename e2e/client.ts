/**
 * A tiny HTTP client for the end-to-end suite. It talks to the real stack through its front door (nginx) the way a
 * browser or an API consumer would: cookies for sessions, an Origin header on unsafe requests, bearer tokens for the API.
 */
export const BASE = (process.env.E2E_BASE_URL ?? 'http://localhost:8080').replace(/\/$/, '');
export const ADMIN = { email: process.env.E2E_ADMIN_EMAIL ?? 'admin@example.com', password: process.env.E2E_ADMIN_PASSWORD ?? 'Admin@Panel2026' };

export interface Res<T = any> { status: number; body: T; headers: Headers }

export class Client {
  private cookie = '';
  constructor(private token?: string, private origin: string | null = BASE) {}

  async call<T = any>(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Res<T>> {
    const headers: Record<string, string> = { ...extra };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.cookie) headers.cookie = this.cookie;
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (this.origin && !('origin' in headers)) headers.origin = this.origin;
    const r = await fetch(`${BASE}/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    const set = r.headers.getSetCookie?.() ?? [];
    for (const c of set) { const kv = c.split(';')[0]; if (kv.startsWith('sid=')) this.cookie = kv.endsWith('=') ? '' : kv; }
    const text = await r.text();
    let parsed: any = text;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* plain text */ }
    return { status: r.status, body: parsed, headers: r.headers };
  }
  get = <T = any>(p: string, extra?: Record<string, string>) => this.call<T>('GET', p, undefined, extra);
  post = <T = any>(p: string, b?: unknown, extra?: Record<string, string>) => this.call<T>('POST', p, b ?? {}, extra);
  put = <T = any>(p: string, b: unknown) => this.call<T>('PUT', p, b);
  patch = <T = any>(p: string, b: unknown) => this.call<T>('PATCH', p, b);
  del = <T = any>(p: string) => this.call<T>('DELETE', p);

  async login(email: string, password: string) { return this.post('/auth/login', { email, password }); }
}

export async function adminClient() {
  const c = new Client();
  const r = await c.login(ADMIN.email, ADMIN.password);
  if (r.status !== 201 && r.status !== 200) throw new Error(`admin login failed (${r.status}): ${JSON.stringify(r.body)} — is the stack up at ${BASE}?`);
  return c;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Poll until the predicate returns a truthy value, or fail with what was last seen. */
export async function until<T>(what: string, fn: () => Promise<T | false | undefined>, timeoutMs = 120_000, everyMs = 2000): Promise<T> {
  const end = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T; last = v; } catch (e) { last = e; }
    await sleep(everyMs);
  }
  throw new Error(`timed out waiting for ${what}; last: ${typeof last === 'object' ? JSON.stringify(last)?.slice(0, 400) : String(last)}`);
}

/** A name that cannot collide with a previous run, and that makes leftovers easy to spot. */
export const uniq = (p: string) => `${p}-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
