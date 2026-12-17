import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { parse } from 'yaml';
import { definitionSchema, type ServiceDefinition } from './definition';

export class DefinitionError extends Error {}

/** Parses and validates one definition document. Throws DefinitionError with the file name and every problem found. */
export function parseDefinition(text: string, source: string): ServiceDefinition {
  let raw: unknown;
  try { raw = parse(text); } catch (e) { throw new DefinitionError(`${source}: not valid YAML (${(e as Error).message})`); }
  const r = definitionSchema.safeParse(raw);
  if (!r.success) throw new DefinitionError(`${source}: ${r.error.issues.map((i) => `${i.path.join('.') || 'definition'}: ${i.message}`).join('; ')}`);
  return r.data;
}

/** Loads every *.yaml in a directory. A single bad definition stops startup instead of silently hiding an engine. */
export function loadDefinitions(dir: string): ServiceDefinition[] {
  const out: ServiceDefinition[] = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.yaml') || n.endsWith('.yml')).sort()) {
    const d = parseDefinition(readFileSync(path.join(dir, f), 'utf8'), f);
    if (out.some((x) => x.id === d.id)) throw new DefinitionError(`${f}: duplicate service id "${d.id}"`);
    if (path.basename(f, path.extname(f)) !== d.id) throw new DefinitionError(`${f}: the file name must match the id "${d.id}"`);
    out.push(d);
  }
  return out;
}

export const defaultServicesDir = () => process.env.SERVICES_DIR ?? path.resolve(process.cwd(), 'services');

@Injectable()
export class DefinitionRegistry {
  private defs: ServiceDefinition[];
  constructor() { this.defs = loadDefinitions(defaultServicesDir()); }
  list(kind?: ServiceDefinition['kind']) { return this.defs.filter((d) => !kind || d.kind === kind); }
  find(id: string) { return this.defs.find((d) => d.id === id) ?? null; }
  get(id: string) { const d = this.find(id); if (!d) throw new DefinitionError(`Unknown service "${id}"`); return d; }
}
