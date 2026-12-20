import YAML from 'yaml';

export type RunStatus = 'queued' | 'running' | 'waiting_approval' | 'succeeded' | 'failed' | 'canceled';
export type StepStatus = 'pending' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'skipped' | 'canceled';
export type StepKind = 'checkout' | 'run' | 'build-image' | 'deploy' | 'approval' | 'notify';

export interface PipelineView {
  id: string; name: string; slug: string; appId: string | null; provider: 'github' | 'gitlab' | 'generic'; gitUrl: string; gitBranch: string; hasToken: boolean; enabled: boolean; yaml: string;
  valid: boolean; triggers: { push: string[]; manual: boolean; schedule: string | null } | null; webhookPath: string; secrets: { name: string; createdAt: string }[]; warnings: string[];
  lastRun: RunView | null; createdAt: string; webhookSecret?: string;
}
export interface RunView {
  id: string; pipelineId: string; number: number; status: RunStatus; trigger: 'manual' | 'webhook' | 'schedule' | 'retry'; ref: string; commitSha: string | null; commitMessage: string | null;
  actorId: string | null; imageRef: string | null; deploymentId: string | null; error: string | null; createdAt: string; startedAt: string | null; finishedAt: string | null;
}
export interface StepView { position: number; id: string; name: string; kind: StepKind; status: StepStatus; exitCode: number | null; error: string | null; decidedBy: string | null; startedAt: string | null; finishedAt: string | null; logLength: number }
export interface RunDetail extends RunView { steps: StepView[] }
export type ValidateResult = { ok: true; steps: { id: string; name: string; kind: StepKind }[]; triggers: { push: string[]; manual: boolean; schedule: string | null } } | { ok: false; problems: string[] };

export const RUN_TONE: Record<RunStatus, string> = { queued: 'bg-mute', running: 'bg-warn', waiting_approval: 'bg-warn', succeeded: 'bg-ok', failed: 'bg-bad', canceled: 'bg-mute' };
export const RUN_TEXT: Record<RunStatus, string> = { queued: 'Queued', running: 'Running', waiting_approval: 'Waiting for approval', succeeded: 'Succeeded', failed: 'Failed', canceled: 'Canceled' };
export const STEP_TONE: Record<StepStatus, string> = { pending: 'bg-line', running: 'bg-warn', waiting: 'bg-warn', succeeded: 'bg-ok', failed: 'bg-bad', skipped: 'bg-line', canceled: 'bg-mute' };
export const isActive = (s: RunStatus) => s === 'queued' || s === 'running' || s === 'waiting_approval';
export const KIND_LABEL: Record<StepKind, string> = { checkout: 'Check out', run: 'Run commands', 'build-image': 'Build image', deploy: 'Deploy', approval: 'Approval', notify: 'Notify' };
export const TRIGGER_TEXT: Record<RunView['trigger'], string> = { manual: 'Started manually', webhook: 'Push', schedule: 'Schedule', retry: 'Retry' };

export function duration(a: string | null, b: string | null, now = Date.now()): string {
  if (!a) return '—';
  const s = Math.max(0, Math.round(((b ? new Date(b).getTime() : now) - new Date(a).getTime()) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
export const shortSha = (s: string | null) => (s ? s.slice(0, 7) : '');

// ---------------- visual builder model ----------------

export type BuilderKind = 'run' | 'build-image' | 'approval' | 'deploy' | 'notify';
export interface BuilderStep {
  id: string; kind: BuilderKind; name: string; condition: 'success' | 'failure' | 'always'; continueOnError: boolean;
  // run
  image: string; run: string; secrets: string[]; env: Record<string, string>; workdir: string; timeout: number | null; memory: number | null; network: boolean; cache: { name: string; path: string }[];
  // build-image / approval / notify
  context: string; dockerfile: string; message: string; webhook: string;
}
export interface BuilderModel { pushBranches: string[]; manual: boolean; schedule: string; env: Record<string, string>; checkout: boolean; steps: BuilderStep[] }

export const emptyStep = (kind: BuilderKind, id: string): BuilderStep => ({
  id, kind, name: '', condition: kind === 'notify' ? 'always' : 'success', continueOnError: false, image: kind === 'run' ? 'node:20-alpine' : '', run: '', secrets: [], env: {}, workdir: '', timeout: null, memory: null, network: true, cache: [],
  context: '', dockerfile: '', message: '', webhook: '',
});

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));
const strMap = (v: unknown): Record<string, string> => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as object).map(([k, x]) => [k, str(x)])) : {});

/** YAML text → editable model. Returns an error message instead of throwing, so the UI can fall back to the text editor. */
export function parseModel(text: string): { ok: true; model: BuilderModel } | { ok: false; error: string } {
  let raw: any;
  try { raw = YAML.parse(text); } catch (e) { return { ok: false, error: (e as Error).message.split('\n')[0] }; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'The pipeline must be a YAML mapping with a "steps" list' };
  const steps: BuilderStep[] = [];
  for (const [i, s] of (Array.isArray(raw.steps) ? raw.steps : []).entries()) {
    if (!s || typeof s !== 'object') return { ok: false, error: `Step ${i + 1} is not a mapping` };
    const kind: BuilderKind = 'uses' in s ? (s.uses as BuilderKind) : 'run';
    if (!['run', 'build-image', 'approval', 'deploy', 'notify'].includes(kind)) return { ok: false, error: `Step ${i + 1}: unknown step type "${String(s.uses)}"` };
    const w = s.with ?? {};
    steps.push({
      ...emptyStep(kind, str(s.id)), name: str(s.name), condition: ['failure', 'always'].includes(s.if) ? s.if : 'success', continueOnError: s['continue-on-error'] === true,
      image: str(s.image), run: str(s.run), secrets: Array.isArray(s.secrets) ? s.secrets.map(str) : [], env: strMap(s.env), workdir: str(s.workdir),
      timeout: typeof s.timeout === 'number' ? s.timeout : null, memory: typeof s.memory === 'number' ? s.memory : null, network: s.network !== false,
      cache: Array.isArray(s.cache) ? s.cache.map((c: any) => ({ name: str(c?.name), path: str(c?.path) })) : [],
      context: str(w.context), dockerfile: str(w.dockerfile), message: str(w.message), webhook: str(w.webhook),
    });
  }
  const on = raw.on ?? {};
  return { ok: true, model: { pushBranches: Array.isArray(on.push?.branches) ? on.push.branches.map(str) : [], manual: on.manual !== false, schedule: str(on.schedule), env: strMap(raw.env), checkout: raw.checkout !== false, steps } };
}

/** Model → YAML in a stable order, leaving defaults out so the text stays short and readable. */
export function toYaml(m: BuilderModel): string {
  const on: Record<string, unknown> = {};
  if (m.pushBranches.length) on.push = { branches: m.pushBranches };
  if (!m.manual) on.manual = false; else on.manual = true;
  if (m.schedule.trim()) on.schedule = m.schedule.trim();
  const doc: Record<string, unknown> = { version: 1, on };
  if (Object.keys(m.env).length) doc.env = m.env;
  if (!m.checkout) doc.checkout = false;
  doc.steps = m.steps.map((s) => {
    const o: Record<string, unknown> = { id: s.id };
    if (s.name) o.name = s.name;
    if (s.kind === 'run') {
      o.image = s.image; o.run = s.run;
      if (s.workdir) o.workdir = s.workdir;
      if (Object.keys(s.env).length) o.env = s.env;
      if (s.secrets.length) o.secrets = s.secrets;
      if (s.cache.length) o.cache = s.cache;
      if (s.timeout !== null) o.timeout = s.timeout;
      if (s.memory !== null) o.memory = s.memory;
      if (!s.network) o.network = false;
    } else {
      o.uses = s.kind;
      const w: Record<string, unknown> = {};
      if (s.kind === 'build-image') { if (s.context) w.context = s.context; if (s.dockerfile) w.dockerfile = s.dockerfile; }
      if (s.kind === 'approval' && s.message) w.message = s.message;
      if (s.kind === 'notify') { w.webhook = s.webhook; if (s.message) w.message = s.message; }
      if (Object.keys(w).length) o.with = w;
    }
    if (s.condition !== 'success') o.if = s.condition;
    if (s.continueOnError) o['continue-on-error'] = true;
    return o;
  });
  return YAML.stringify(doc, { lineWidth: 0, blockQuote: 'literal' });
}

export function nextStepId(steps: Pick<BuilderStep, 'id'>[], kind: BuilderKind): string {
  const base = kind === 'run' ? 'step' : kind === 'build-image' ? 'image' : kind;
  const ids = new Set(steps.map((s) => s.id));
  for (let i = 1; ; i++) { const id = i === 1 && kind !== 'run' ? base : `${base}-${i}`; if (!ids.has(id)) return id; }
}

export function moveStep<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return list;
  const next = [...list]; const [x] = next.splice(from, 1); next.splice(to, 0, x); return next;
}

/** Find a webhook URL the provider needs: absolute URL from the page origin and the API path. */
export const webhookUrl = (origin: string, path: string) => `${origin.replace(/\/$/, '')}${path}`;
