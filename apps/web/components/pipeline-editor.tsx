'use client';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { KIND_LABEL, emptyStep, moveStep, nextStepId, parseModel, toYaml, type BuilderKind, type BuilderModel, type BuilderStep, type ValidateResult } from '@/lib/pipelines';

/** Text → "KEY=value" lines and back. */
const envText = (m: Record<string, string>) => Object.entries(m).map(([k, v]) => `${k}=${v}`).join('\n');
const envParse = (t: string) => Object.fromEntries(t.split('\n').map((l) => l.trim()).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1)]));
const list = (t: string) => t.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

const ADD: [BuilderKind, string][] = [['run', 'Run commands'], ['build-image', 'Build image'], ['approval', 'Approval'], ['deploy', 'Deploy'], ['notify', 'Notify']];

export function PipelineEditor({ value, onChange, readOnly = false }: { value: string; onChange(v: string): void; readOnly?: boolean }) {
  const [mode, setMode] = useState<'visual' | 'yaml'>('visual');
  const parsed = useMemo(() => parseModel(value), [value]);
  const canVisual = parsed.ok;
  useEffect(() => { if (!canVisual && mode === 'visual') setMode('yaml'); }, [canVisual, mode]);

  // the server is the authority on what is valid; ask it (debounced) instead of duplicating its rules in the browser
  const [debounced, setDebounced] = useState(value);
  useEffect(() => { const t = setTimeout(() => setDebounced(value), 500); return () => clearTimeout(t); }, [value]);
  const check = useQuery({ queryKey: ['pipeline-validate', debounced], queryFn: () => api<ValidateResult>('/pipelines/validate', { method: 'POST', json: { yaml: debounced } }), retry: false, staleTime: 60_000 });

  return (
    <div className="space-y-3">
      <div role="tablist" className="flex gap-1 border-b border-line">
        {(['visual', 'yaml'] as const).map((m) => <button key={m} role="tab" aria-selected={mode === m} disabled={m === 'visual' && !canVisual} onClick={() => setMode(m)} className={`-mb-px border-b-2 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40 ${mode === m ? 'border-accent font-medium text-fg' : 'border-transparent text-mute hover:text-fg'}`}>{m === 'visual' ? 'Visual' : 'YAML'}</button>)}
        {!canVisual && <span className="ml-2 self-center text-xs text-mute">The visual editor needs valid YAML: {parsed.ok ? '' : parsed.error}</span>}
      </div>
      {mode === 'yaml'
        ? <textarea aria-label="Pipeline YAML" spellCheck={false} readOnly={readOnly} className="input h-96 w-full resize-y font-mono text-xs leading-relaxed" value={value} onChange={(e) => onChange(e.target.value)} />
        : parsed.ok && <Visual model={parsed.model} readOnly={readOnly} onChange={(m) => onChange(toYaml(m))} />}
      {debounced === value && check.data && (check.data.ok
        ? <div className="rounded-md border border-ok/40 bg-ok/10 px-3 py-2 text-xs text-ok" role="status">Valid. Steps: {check.data.steps.map((s) => s.id).join(' → ')}{check.data.triggers.push.length ? ` · runs on push to ${check.data.triggers.push.join(', ')}` : ''}{check.data.triggers.schedule ? ` · schedule ${check.data.triggers.schedule}` : ''}</div>
        : <div role="alert" className="rounded-md border border-warn bg-warn/10 px-3 py-2 text-xs text-warn"><div className="font-medium">This pipeline cannot run yet:</div><ul className="mt-1 list-disc pl-4">{check.data.problems.map((p, i) => <li key={i}>{p}</li>)}</ul></div>)}
    </div>
  );
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return <label className="block text-xs font-medium">{label}<div className="mt-1">{children}</div>{hint && <span className="mt-1 block font-normal text-mute">{hint}</span>}</label>;
}

function Visual({ model, onChange, readOnly }: { model: BuilderModel; onChange(m: BuilderModel): void; readOnly: boolean }) {
  const set = (patch: Partial<BuilderModel>) => onChange({ ...model, ...patch });
  const setStep = (i: number, patch: Partial<BuilderStep>) => set({ steps: model.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  return (
    <fieldset disabled={readOnly} className="space-y-4">
      <div className="card space-y-3 p-4">
        <div className="text-sm font-medium">When it runs</div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="On push to branches" hint="Comma separated; * matches any text, e.g. release/*"><input className="input" placeholder="main" value={model.pushBranches.join(', ')} onChange={(e) => set({ pushBranches: list(e.target.value) })} /></Field>
          <Field label="Schedule (UTC)" hint="Five-field cron, e.g. 0 3 * * *"><input className="input font-mono" placeholder="none" value={model.schedule} onChange={(e) => set({ schedule: e.target.value })} /></Field>
          <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={model.manual} onChange={(e) => set({ manual: e.target.checked })} />Allow “Run now”</label>
        </div>
        <Field label="Variables for every step" hint="One NAME=value per line. Keep secrets in the Secrets list, not here."><textarea className="input h-16 font-mono text-xs" value={envText(model.env)} onChange={(e) => set({ env: envParse(e.target.value) })} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={model.checkout} onChange={(e) => set({ checkout: e.target.checked })} />Check out the repository first</label>
      </div>

      {model.steps.map((s, i) => (
        <div key={i} className="card space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium"><span className="rounded bg-line px-1.5 py-0.5 text-xs">{i + 1}</span>{KIND_LABEL[s.kind]}</div>
            <div className="flex gap-1">
              <button type="button" className="btn px-2" aria-label="Move up" disabled={i === 0} onClick={() => set({ steps: moveStep(model.steps, i, i - 1) })}><ArrowUp size={13} /></button>
              <button type="button" className="btn px-2" aria-label="Move down" disabled={i === model.steps.length - 1} onClick={() => set({ steps: moveStep(model.steps, i, i + 1) })}><ArrowDown size={13} /></button>
              <button type="button" className="btn px-2 text-bad" aria-label={`Remove step ${s.id}`} onClick={() => set({ steps: model.steps.filter((_, j) => j !== i) })}><Trash2 size={13} /></button>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Step id"><input className="input font-mono" value={s.id} onChange={(e) => setStep(i, { id: e.target.value })} /></Field>
            <Field label="Run when"><select className="input" value={s.condition} onChange={(e) => setStep(i, { condition: e.target.value as BuilderStep['condition'] })}><option value="success">everything before passed</option><option value="failure">something before failed</option><option value="always">always</option></select></Field>
            <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={s.continueOnError} onChange={(e) => setStep(i, { continueOnError: e.target.checked })} />Do not fail the run if this fails</label>
          </div>
          {s.kind === 'run' && <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Image"><input className="input font-mono" value={s.image} onChange={(e) => setStep(i, { image: e.target.value })} /></Field>
              <Field label="Working directory"><input className="input font-mono" placeholder="repository root" value={s.workdir} onChange={(e) => setStep(i, { workdir: e.target.value })} /></Field>
              <Field label="Time limit, seconds"><input className="input" type="number" min={1} max={14400} placeholder="3600" value={s.timeout ?? ''} onChange={(e) => setStep(i, { timeout: e.target.value ? Number(e.target.value) : null })} /></Field>
            </div>
            <Field label="Commands" hint="Run with sh -e: the step stops at the first failing command."><textarea className="input h-28 font-mono text-xs" spellCheck={false} value={s.run} onChange={(e) => setStep(i, { run: e.target.value })} /></Field>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Secrets to expose" hint="Names from the Secrets list"><input className="input font-mono" value={s.secrets.join(', ')} onChange={(e) => setStep(i, { secrets: list(e.target.value) })} /></Field>
              <Field label="Memory, MB"><input className="input" type="number" min={64} placeholder="2048" value={s.memory ?? ''} onChange={(e) => setStep(i, { memory: e.target.value ? Number(e.target.value) : null })} /></Field>
              <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={s.network} onChange={(e) => setStep(i, { network: e.target.checked })} />Allow internet access</label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Variables for this step"><textarea className="input h-14 font-mono text-xs" value={envText(s.env)} onChange={(e) => setStep(i, { env: envParse(e.target.value) })} /></Field>
              <Field label="Cache (name:path per line)" hint="Kept between runs, e.g. npm:node_modules"><textarea className="input h-14 font-mono text-xs" value={s.cache.map((c) => `${c.name}:${c.path}`).join('\n')} onChange={(e) => setStep(i, { cache: e.target.value.split('\n').map((l) => l.trim()).filter((l) => l.includes(':')).map((l) => ({ name: l.slice(0, l.indexOf(':')), path: l.slice(l.indexOf(':') + 1) })) })} /></Field>
            </div>
          </>}
          {s.kind === 'build-image' && <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Build directory" hint="Relative to the repository; empty = the root"><input className="input font-mono" value={s.context} onChange={(e) => setStep(i, { context: e.target.value })} /></Field>
            <Field label="Dockerfile" hint="Empty = Dockerfile, or detected automatically"><input className="input font-mono" value={s.dockerfile} onChange={(e) => setStep(i, { dockerfile: e.target.value })} /></Field>
          </div>}
          {s.kind === 'approval' && <Field label="Message shown to the approver"><input className="input" value={s.message} onChange={(e) => setStep(i, { message: e.target.value })} /></Field>}
          {s.kind === 'deploy' && <p className="text-xs text-mute">Deploys the image from the build step to the application linked in the pipeline settings, and waits for it to become healthy.</p>}
          {s.kind === 'notify' && <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Webhook URL" hint="Receives a JSON message. Private addresses are refused."><input className="input font-mono" placeholder="https://hooks.example.com/…" value={s.webhook} onChange={(e) => setStep(i, { webhook: e.target.value })} /></Field>
            <Field label="Message"><input className="input" value={s.message} onChange={(e) => setStep(i, { message: e.target.value })} /></Field>
          </div>}
        </div>
      ))}
      {!readOnly && <div className="flex flex-wrap items-center gap-2"><span className="text-sm text-mute">Add a step:</span>
        {ADD.map(([k, l]) => <button key={k} type="button" className="btn" onClick={() => set({ steps: [...model.steps, emptyStep(k, nextStepId(model.steps, k))] })}><Plus size={13} /> {l}</button>)}</div>}
    </fieldset>
  );
}
