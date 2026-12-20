import { ConflictException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { AgentRejectedError, AgentUnavailableError, type AgentClient, type UpdaterStatus } from '@panel/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import type { Kv } from '../infra/kv';
import { AGENT, KV } from '../infra/tokens';

/** A branch or tag name: no leading dash, no "..", nothing a shell or git option parser could take for something else. The agent checks again. */
export const refSchema = z.string().max(100).regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, 'Invalid branch or tag name').refine((s) => !s.includes('..') && !s.endsWith('/') && !s.endsWith('.lock'), 'Invalid branch or tag name');
export const checkSchema = z.object({ ref: refSchema.optional() }).strict();
export const applySchema = z.object({ ref: refSchema.optional(), password: z.string().min(1).max(256), code: z.string().max(12).optional(), confirm: z.literal('update') }).strict();
export const rollbackSchema = z.object({ restoreDb: z.boolean().default(false), password: z.string().min(1).max(256), code: z.string().max(12).optional(), confirm: z.literal('rollback') }).strict();

export type Outcome = 'running' | 'succeeded' | 'failed' | 'refused' | 'rolled_back' | 'rollback_failed' | 'interrupted';

const TS = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z /;
const MAX_LOG_LINES = 400;

/** What the updater printed: its log lines, and the JSON on its final "RESULT" line (the contract with deploy/update.sh). */
export function parseUpdaterLog(raw: string): { lines: string[]; result: any | null } {
  const lines = raw.split('\n').map((l) => l.replace(TS, '').replace(/\r$/, '')).filter((l) => l.length > 0);
  let result: any = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('RESULT ')) continue;
    try { result = JSON.parse(lines[i].slice(7)); } catch { /* a damaged line is not a result */ }
    break;
  }
  return { lines: lines.filter((l) => !l.startsWith('RESULT ')).slice(-MAX_LOG_LINES), result };
}

export function outcomeOf(state: UpdaterStatus['state'], exitCode: number, result: any | null): Outcome {
  if (state === 'running') return 'running';
  if (!result) return 'interrupted';
  if (result.ok === true) return result.action === 'rollback' ? 'rolled_back' : 'succeeded';
  if (result.refused) return 'refused';
  if (result.rollbackFailed) return 'rollback_failed';
  return 'failed';
}

@Injectable()
export class UpdatesService {
  constructor(@Inject(AGENT) private agent: AgentClient, @Inject(KV) private kv: Kv, private audit: AuditService, private auth: AuthService) {}

  private async fetch(): Promise<UpdaterStatus | null> {
    try { return await this.agent.updater(MAX_LOG_LINES + 50); }
    catch (e) {
      if (e instanceof AgentUnavailableError && /\(501\)/.test(e.message)) return null;
      throw e;
    }
  }

  /** The latest updater run (the container is kept until the next run) and where the panel is installed. */
  async status() {
    const st = await this.fetch();
    if (!st) return { supported: false as const, project: null, run: null };
    if (st.state === 'none') return { supported: true as const, project: st.project, run: null };
    const { lines, result } = parseUpdaterLog(st.log);
    const outcome = outcomeOf(st.state, st.exitCode, result);
    if (st.state === 'exited') await this.finished(st, outcome, result);
    return {
      supported: true as const, project: st.project,
      run: { action: st.action, ref: st.ref || null, actorId: st.actor || null, state: st.state, outcome, exitCode: st.exitCode, startedAt: st.startedAt, finishedAt: st.finishedAt || null, result, log: lines },
    };
  }

  /** The API is itself restarted by an update, so the outcome is recorded by whichever request first sees the updater finished. */
  private async finished(st: UpdaterStatus, outcome: Outcome, result: any | null) {
    const key = `upd:done:${st.startedAt}`;
    if (await this.kv.get(key)) return;
    await this.kv.set(key, '1', 30 * 86400);
    if (st.action === 'check') return;
    try {
      await this.audit.record({ actorId: st.actor || null as any, action: 'update.finished', meta: { action: st.action, outcome, from: result?.from ?? null, to: result?.to ?? null, error: result?.error ?? null, dbRestored: result?.dbRestored ?? null } });
    } catch { /* the actor may have been deleted meanwhile; the outcome is still in the run log */ }
  }

  private async start(actor: string, req: { action: 'check' | 'apply' | 'rollback'; ref?: string; restoreDb?: boolean }) {
    try { await this.agent.startUpdater({ ...req, actor }); }
    catch (e) {
      if (e instanceof AgentRejectedError) throw new ConflictException(e.message);
      if (e instanceof AgentUnavailableError && /\(501\)/.test(e.message)) throw new ServiceUnavailableException('Updates are not available here: the host agent does not know where the panel is installed (it must be started by Docker Compose).');
      throw e;
    }
  }

  async check(actor: string, b: z.infer<typeof checkSchema>) {
    await this.start(actor, { action: 'check', ref: b.ref });
    await this.audit.record({ actorId: actor, action: 'update.check', meta: { ref: b.ref ?? null } });
    return { started: true };
  }

  async apply(actor: string, ip: string, b: z.infer<typeof applySchema>) {
    await this.auth.reauthenticate(actor, b.password, b.code, ip);
    await this.audit.record({ actorId: actor, action: 'update.apply', meta: { ref: b.ref ?? null } });
    await this.start(actor, { action: 'apply', ref: b.ref });
    return { started: true };
  }

  async rollback(actor: string, ip: string, b: z.infer<typeof rollbackSchema>) {
    await this.auth.reauthenticate(actor, b.password, b.code, ip);
    await this.audit.record({ actorId: actor, action: 'update.rollback', meta: { restoreDb: b.restoreDb } });
    await this.start(actor, { action: 'rollback', restoreDb: b.restoreDb });
    return { started: true };
  }
}
