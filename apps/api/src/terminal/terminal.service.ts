import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { isContainerRef, type AgentClient } from '@panel/shared';
import WebSocket, { WebSocketServer } from 'ws';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { SessionStore } from '../auth/session.store';
import { AGENT, KV, ROLE_REPO, SHELL_CONNECT, USER_REPO } from '../infra/tokens';
import type { Kv } from '../infra/kv';
import type { RoleRepo, UserRepo } from '../users/types';

/** The upstream side of a session: a socket to the agent. Replaced in tests by an in-memory fake. */
export interface Upstream extends EventEmitter {
  send(data: Buffer | string, opts?: { binary: boolean }): void;
  close(code?: number, reason?: string): void;
}
export type ShellConnect = (container: string, cols: number, rows: number) => Promise<Upstream>;

export interface TerminalOptions { idleMs: number; maxMs: number; maxPerUser: number; ticketTtlSec: number; /** how often an open shell checks that its owner may still have it */ watchMs: number }

/** Real connector: the agent's exec socket, opened with the agent token (which never reaches the browser). */
export function agentConnector(agent: AgentClient): ShellConnect {
  return (container, cols, rows) => new Promise((resolve, reject) => {
    const { url, token } = agent.shellUrl(container, cols, rows);
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` }, handshakeTimeout: 10_000, maxPayload: 1 << 20 });
    ws.once('open', () => resolve(ws as unknown as Upstream));
    ws.once('unexpected-response', (_req, res) => { ws.terminate(); reject(Object.assign(new Error(res.statusCode === 403 ? 'This container cannot be opened in a terminal' : res.statusCode === 404 ? 'Container not found' : 'The host agent refused the terminal'), { status: res.statusCode })); });
    ws.once('error', (e) => reject(e));
  });
}

const CLOSE = { normal: 1000, idle: 4408, max: 4409, denied: 4403, unavailable: 4502, replaced: 4410 } as const;

@Injectable()
export class TerminalService {
  private log = new Logger('Terminal');
  opts: TerminalOptions = { idleMs: 15 * 60_000, maxMs: 2 * 3600_000, maxPerUser: 5, ticketTtlSec: 30, watchMs: 10_000 };
  private live = new Map<string, Set<() => void>>(); // userId -> closers
  private wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });

  constructor(
    @Inject(KV) private kv: Kv, @Inject(AGENT) private agent: AgentClient, @Inject(SHELL_CONNECT) private connect: ShellConnect, @Inject(USER_REPO) private users: UserRepo,
    @Inject(ROLE_REPO) private roles: RoleRepo, private auth: AuthService, private sessions: SessionStore, private audit: AuditService,
  ) {}

  private async hasPermission(userId: string) {
    const u = await this.users.findById(userId);
    if (!u || u.disabled) return false;
    return !!(await this.roles.get(u.role))?.permissions.includes('terminal:use');
  }

  /** Containers a terminal may be opened in (the agent applies the same rule again): an application's or a database's, running. */
  async eligible() {
    return (await this.agent.containers()).filter((x) => x.state === 'running' && (!!x.labels?.['panel.app'] || (x.labels?.['panel.managed'] === 'true' && !!x.labels?.['panel.db.engine'])))
      .map((x) => ({ name: x.name, image: x.image, kind: x.labels?.['panel.app'] ? 'application' : 'database' as const })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Step 1: the user proves who they are again and names a container. The ticket is good once, for this user and container, for a few seconds. */
  async openTicket(userId: string, ip: string, b: { container: string; password: string; code?: string }) {
    if (!isContainerRef(b.container)) throw new BadRequestException('Invalid container');
    await this.auth.reauthenticate(userId, b.password, b.code, ip);
    let c; try { c = await this.agent.container(b.container); } catch { throw new NotFoundException('Container not found'); }
    if (c.state !== 'running') throw new ConflictException('The container is not running');
    const ticket = randomBytes(24).toString('base64url');
    await this.kv.set(`term:${ticket}`, JSON.stringify({ userId, container: b.container }), this.opts.ticketTtlSec);
    await this.audit.record({ actorId: userId, action: 'terminal.ticket.issued', target: b.container });
    return { ticket, expiresIn: this.opts.ticketTtlSec };
  }

  /** Step 2: the browser connects with the ticket. Called from the HTTP server's `upgrade` event. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const refuse = (code: number, msg: string) => { socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); socket.destroy(); };
    const url = new URL(req.url ?? '', 'http://x');
    const ticket = url.searchParams.get('ticket') ?? '';
    const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    const cols = Math.min(500, Math.max(20, Number(url.searchParams.get('cols')) || 80)), rows = Math.min(200, Math.max(5, Number(url.searchParams.get('rows')) || 24));
    void (async () => {
      const raw = ticket ? await this.kv.get(`term:${ticket}`) : null;
      if (ticket) await this.kv.del(`term:${ticket}`); // one use, whatever happens next
      if (!raw) return refuse(401, 'Unauthorized');
      const t = JSON.parse(raw) as { userId: string; container: string };
      const who = await this.sessions.resolve(decodeURIComponent(sid ?? ''));
      if (!who || who !== t.userId || !(await this.hasPermission(t.userId))) return refuse(403, 'Forbidden');
      if ((this.live.get(t.userId)?.size ?? 0) >= this.opts.maxPerUser) return refuse(429, 'Too Many Requests');
      this.wss.handleUpgrade(req, socket, head, (ws) => void this.session(ws, t.userId, t.container, cols, rows, decodeURIComponent(sid ?? '')));
    })().catch(() => refuse(500, 'Error'));
  }

  private async session(browser: WebSocket, userId: string, container: string, cols: number, rows: number, sid: string) {
    let up: Upstream;
    try { up = await this.connect(container, cols, rows); }
    catch (e) {
      const denied = (e as { status?: number }).status === 403 || (e as { status?: number }).status === 404;
      await this.audit.record({ actorId: userId, action: 'terminal.session.refused', target: container, meta: { reason: (e as Error).message } });
      browser.close(denied ? CLOSE.denied : CLOSE.unavailable, (e as Error).message.slice(0, 100)); return;
    }
    const started = Date.now(); let bytesIn = 0, bytesOut = 0, ended = false;
    await this.audit.record({ actorId: userId, action: 'terminal.session.started', target: container });
    let watch: NodeJS.Timeout | undefined;
    const finish = (reason: string, code: number) => {
      if (ended) return; ended = true; clearTimeout(idle); clearTimeout(max); if (watch) clearInterval(watch); this.live.get(userId)?.delete(closer);
      try { up.close(); } catch { /* already closed */ }
      try { browser.close(code, reason.slice(0, 100)); } catch { /* already closed */ }
      void this.audit.record({ actorId: userId, action: 'terminal.session.ended', target: container, meta: { seconds: Math.max(0, Math.round((Date.now() - started) / 1000)), bytesIn, bytesOut, reason } }).catch(() => undefined);
    };
    const closer = () => finish('closed by the panel', CLOSE.replaced);
    if (!this.live.has(userId)) this.live.set(userId, new Set());
    this.live.get(userId)!.add(closer);
    let idle = setTimeout(() => finish('idle timeout', CLOSE.idle), this.opts.idleMs);
    const max = setTimeout(() => finish('time limit reached', CLOSE.max), this.opts.maxMs);
    // A shell can stay open for hours. Signing out, a password change, disabling the account or taking `terminal:use` away must end it too, not only stop new ones.
    watch = setInterval(() => { void (async () => { if ((await this.sessions.peek(sid)) !== userId || !(await this.hasPermission(userId))) finish('your access to the terminal ended', CLOSE.denied); })().catch(() => undefined); }, this.opts.watchMs);
    watch.unref?.();
    const touch = () => { clearTimeout(idle); idle = setTimeout(() => finish('idle timeout', CLOSE.idle), this.opts.idleMs); };

    browser.on('message', (data, isBinary) => {
      touch();
      if (!isBinary) { // text frames are control messages; only a resize is understood, nothing else is ever forwarded as a command
        try { const m = JSON.parse(data.toString()) as { type?: string; cols?: number; rows?: number }; if (m.type === 'resize' && Number.isInteger(m.cols) && Number.isInteger(m.rows)) up.send(JSON.stringify({ type: 'resize', cols: m.cols, rows: m.rows }), { binary: false }); } catch { /* ignore */ }
        return;
      }
      const buf = Buffer.isBuffer(data) ? data : Buffer.concat(data as Buffer[]); bytesIn += buf.length; up.send(buf, { binary: true });
    });
    up.on('message', (data: Buffer, isBinary: boolean) => { const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as unknown as ArrayBuffer); bytesOut += buf.length; if (isBinary !== false && browser.readyState === WebSocket.OPEN) browser.send(buf, { binary: true }); });
    browser.on('close', () => finish('browser disconnected', CLOSE.normal));
    browser.on('error', () => finish('browser error', CLOSE.normal));
    up.on('close', () => finish('the shell ended', CLOSE.normal));
    up.on('error', () => finish('connection to the host agent lost', CLOSE.unavailable));
  }

  /** Ends every session a user has (used when their account is disabled or their sessions are revoked). */
  closeAllFor(userId: string) { for (const c of [...(this.live.get(userId) ?? [])]) c(); }
  sessionCount(userId: string) { return this.live.get(userId)?.size ?? 0; }
}

/** Routes WebSocket upgrades for the terminal path to the service; any other upgrade is left alone. */
export function attachTerminal(server: import('node:http').Server, svc: TerminalService) {
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => { if ((req.url ?? '').startsWith('/api/terminal/ws')) svc.handleUpgrade(req, socket, head); });
}
