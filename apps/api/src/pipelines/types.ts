export type RunStatus = 'queued' | 'running' | 'waiting_approval' | 'succeeded' | 'failed' | 'canceled';
export type StepStatus = 'pending' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'skipped' | 'canceled';
export type StepKind = 'checkout' | 'run' | 'build-image' | 'deploy' | 'approval' | 'notify';
export type Trigger = 'manual' | 'webhook' | 'schedule' | 'retry';
export const TERMINAL: RunStatus[] = ['succeeded', 'failed', 'canceled'];

export interface PipelineRecord {
  id: string; name: string; slug: string; appId: string | null; provider: 'github' | 'gitlab' | 'generic'; gitUrl: string; gitBranch: string;
  gitTokenEnc: string | null; webhookSecretEnc: string; yaml: string; enabled: boolean; runCounter: number; lastScheduledAt: Date | null;
  createdBy: string | null; createdAt: Date; updatedAt: Date;
}
export type NewPipeline = Pick<PipelineRecord, 'name' | 'slug' | 'appId' | 'provider' | 'gitUrl' | 'gitBranch' | 'gitTokenEnc' | 'webhookSecretEnc' | 'yaml' | 'createdBy'>;

export interface RunRecord {
  id: string; pipelineId: string; number: number; key: string; status: RunStatus; trigger: Trigger; ref: string; commitSha: string | null; commitMessage: string | null;
  actorId: string | null; yaml: string; imageRef: string | null; deploymentId: string | null; error: string | null; cancelRequested: boolean;
  createdAt: Date; startedAt: Date | null; finishedAt: Date | null;
}
export interface StepRecord {
  id: string; runId: string; position: number; stepId: string; name: string; kind: StepKind; status: StepStatus; exitCode: number | null; error: string | null;
  log: string; decidedBy: string | null; startedAt: Date | null; finishedAt: Date | null;
}
export interface SecretRecord { id: string; pipelineId: string; name: string; valueEnc: string; createdAt: Date }

export const MAX_STEP_LOG = 1_000_000;

export interface PipelineRepo {
  list(): Promise<PipelineRecord[]>;
  get(id: string): Promise<PipelineRecord | null>;
  findBySlug(slug: string): Promise<PipelineRecord | null>;
  create(p: NewPipeline): Promise<PipelineRecord>;
  update(id: string, patch: Partial<Omit<PipelineRecord, 'id'>>): Promise<PipelineRecord>;
  delete(id: string): Promise<void>;
  /** Atomically takes the next run number. */
  nextNumber(id: string): Promise<number>;

  createRun(r: Pick<RunRecord, 'pipelineId' | 'number' | 'key' | 'trigger' | 'ref' | 'commitSha' | 'commitMessage' | 'actorId' | 'yaml'>, steps: Pick<StepRecord, 'stepId' | 'name' | 'kind'>[]): Promise<RunRecord>;
  getRun(id: string): Promise<RunRecord | null>;
  listRuns(pipelineId: string | null, limit: number): Promise<RunRecord[]>;
  updateRun(id: string, patch: Partial<Omit<RunRecord, 'id'>>): Promise<RunRecord>;
  listSteps(runId: string): Promise<StepRecord[]>;
  updateStep(id: string, patch: Partial<Omit<StepRecord, 'id'>>): Promise<StepRecord>;
  appendStepLog(id: string, text: string): Promise<void>;
  /** Runs that still need the runner after a restart. */
  listActiveRuns(): Promise<RunRecord[]>;
  pruneRuns(pipelineId: string, keep: number): Promise<string[]>;

  listSecrets(pipelineId: string): Promise<SecretRecord[]>;
  upsertSecret(pipelineId: string, name: string, valueEnc: string): Promise<SecretRecord>;
  deleteSecret(pipelineId: string, name: string): Promise<void>;
}
