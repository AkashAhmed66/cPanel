import { z } from 'zod';
import type { Severity } from './types';

/** What the rules look at, gathered once per evaluation. `null` means "could not be found out" (the agent was unreachable): such rules neither fire nor clear. */
export interface ContainerFact { name: string; owner: string; state: string; unhealthy: boolean }
export interface Facts {
  now: Date;
  agent: { ok: boolean; error?: string };
  host: { cpuPercent: number; memPercent: number; disks: { mount: string; usedPercent: number }[] } | null;
  containers: ContainerFact[] | null;
  domains: { name: string; ok: boolean; detail: string }[] | null;
  certs: { domain: string; daysLeft: number }[];
  backups: { configured: boolean; lastSuccessAt: Date | null } | null;
}
export interface Violation { subject: string; summary: string; value: Record<string, unknown> }
export interface Evaluation { known: boolean; violations: Violation[] }

export interface RuleType {
  type: string; group: 'Host' | 'Containers' | 'Websites' | 'Certificates' | 'Backups' | 'Panel'; label: string; description: string;
  params: z.ZodType<Record<string, unknown>>; defaults: { params: Record<string, unknown>; severity: Severity; durationMin: number };
  evaluate(params: any, f: Facts): Evaluation;
}

const pct = z.object({ threshold: z.number().min(1).max(100) }).strict();
const none = z.object({}).strict();
const round = (n: number) => Math.round(n * 10) / 10;
const known = (violations: Violation[]): Evaluation => ({ known: true, violations });
const unknown: Evaluation = { known: false, violations: [] };

export const RULE_TYPES: RuleType[] = [
  { type: 'host.cpu', group: 'Host', label: 'CPU is high', description: 'The whole server\'s CPU use is at or above a percentage.', params: pct, defaults: { params: { threshold: 90 }, severity: 'warning', durationMin: 10 },
    evaluate: (p, f) => !f.host ? unknown : known(f.host.cpuPercent >= p.threshold ? [{ subject: 'host', summary: `CPU use is ${round(f.host.cpuPercent)}% (limit ${p.threshold}%)`, value: { percent: round(f.host.cpuPercent) } }] : []) },
  { type: 'host.memory', group: 'Host', label: 'Memory is high', description: 'Memory in use (not counting what the system can reclaim) is at or above a percentage.', params: pct, defaults: { params: { threshold: 90 }, severity: 'warning', durationMin: 10 },
    evaluate: (p, f) => !f.host ? unknown : known(f.host.memPercent >= p.threshold ? [{ subject: 'host', summary: `Memory use is ${round(f.host.memPercent)}% (limit ${p.threshold}%)`, value: { percent: round(f.host.memPercent) } }] : []) },
  { type: 'host.disk', group: 'Host', label: 'A disk is filling up', description: 'A disk is at or above a percentage full. Leave the mount empty for all disks the agent can see.', params: z.object({ threshold: z.number().min(1).max(100), mount: z.string().max(100).optional() }).strict(), defaults: { params: { threshold: 85 }, severity: 'warning', durationMin: 5 },
    evaluate: (p, f) => !f.host ? unknown : known(f.host.disks.filter((d) => (!p.mount || d.mount === p.mount) && d.usedPercent >= p.threshold).map((d) => ({ subject: `disk:${d.mount}`, summary: `${d.mount} is ${round(d.usedPercent)}% full (limit ${p.threshold}%)`, value: { mount: d.mount, percent: round(d.usedPercent) } }))) },
  { type: 'container.down', group: 'Containers', label: 'A container that should run is not running', description: 'An application, database or the mail server is set to run, but its container is stopped, exited with an error, or gone.', params: none, defaults: { params: {}, severity: 'critical', durationMin: 2 },
    evaluate: (_p, f) => !f.containers ? unknown : known(f.containers.filter((c) => c.state !== 'running' && c.state !== 'restarting' && c.state !== 'completed').map((c) => ({ subject: `container:${c.name}`, summary: `${c.owner} (${c.name}) is ${c.state === 'missing' ? 'missing' : c.state}`, value: { container: c.name, state: c.state } }))) },
  { type: 'container.unhealthy', group: 'Containers', label: 'A container is unhealthy or restarting', description: 'Docker reports a failing health check, or the container keeps restarting.', params: none, defaults: { params: {}, severity: 'warning', durationMin: 5 },
    evaluate: (_p, f) => !f.containers ? unknown : known(f.containers.filter((c) => c.unhealthy || c.state === 'restarting').map((c) => ({ subject: `container:${c.name}`, summary: `${c.owner} (${c.name}) is ${c.state === 'restarting' ? 'restarting over and over' : 'failing its health check'}`, value: { container: c.name, state: c.state } }))) },
  { type: 'domain.unreachable', group: 'Websites', label: 'A website does not answer', description: 'Requesting the site through the panel\'s proxy fails or returns a server error (5xx).', params: none, defaults: { params: {}, severity: 'critical', durationMin: 3 },
    evaluate: (_p, f) => !f.domains ? unknown : known(f.domains.filter((d) => !d.ok).map((d) => ({ subject: `domain:${d.name}`, summary: `${d.name} is not answering (${d.detail})`, value: { domain: d.name, detail: d.detail } }))) },
  { type: 'cert.expiring', group: 'Certificates', label: 'A certificate is about to expire', description: 'A certificate has this many days or fewer left (or has expired).', params: z.object({ days: z.number().int().min(1).max(90) }).strict(), defaults: { params: { days: 14 }, severity: 'warning', durationMin: 0 },
    evaluate: (p, f) => known(f.certs.filter((c) => c.daysLeft <= p.days).map((c) => ({ subject: `cert:${c.domain}`, summary: c.daysLeft < 0 ? `The certificate for ${c.domain} expired ${-c.daysLeft} day${c.daysLeft === -1 ? '' : 's'} ago` : `The certificate for ${c.domain} expires in ${c.daysLeft} day${c.daysLeft === 1 ? '' : 's'}`, value: { domain: c.domain, daysLeft: c.daysLeft } }))) },
  { type: 'backup.stale', group: 'Backups', label: 'No recent successful backup', description: 'A backup schedule is set up, but the last fully successful run is older than this many hours (or there has never been one).', params: z.object({ hours: z.number().int().min(1).max(720) }).strict(), defaults: { params: { hours: 48 }, severity: 'warning', durationMin: 0 },
    evaluate: (p, f) => {
      if (!f.backups) return unknown;
      if (!f.backups.configured) return known([]);
      const last = f.backups.lastSuccessAt; const ageH = last ? (f.now.getTime() - last.getTime()) / 3600_000 : Infinity;
      return known(ageH > p.hours ? [{ subject: 'backups', summary: last ? `The last successful backup was ${Math.floor(ageH)} hours ago (limit ${p.hours})` : 'No backup has ever succeeded', value: { hoursSince: last ? Math.floor(ageH) : null } }] : []);
    } },
  { type: 'agent.unreachable', group: 'Panel', label: 'The host agent does not answer', description: 'The panel cannot reach its host agent, so it cannot see or manage containers. Most other rules cannot be checked meanwhile.', params: none, defaults: { params: {}, severity: 'critical', durationMin: 2 },
    evaluate: (_p, f) => known(f.agent.ok ? [] : [{ subject: 'agent', summary: `The host agent is not answering${f.agent.error ? ` (${f.agent.error})` : ''}`, value: {} }]) },
];
export const RULE_TYPE = new Map(RULE_TYPES.map((t) => [t.type, t]));

/** The rules offered by "Create recommended rules": one of each kind with sensible limits, dashboard only until a channel is chosen. */
export const RECOMMENDED: { name: string; type: string; params?: Record<string, unknown>; severity?: Severity; durationMin?: number }[] = [
  { name: 'CPU is high', type: 'host.cpu' }, { name: 'Memory is high', type: 'host.memory' },
  { name: 'Disk is filling up', type: 'host.disk' }, { name: 'Disk is almost full', type: 'host.disk', params: { threshold: 95 }, severity: 'critical', durationMin: 2 },
  { name: 'A container is down', type: 'container.down' }, { name: 'A container is unhealthy', type: 'container.unhealthy' },
  { name: 'A website is not answering', type: 'domain.unreachable' }, { name: 'Certificate expires soon', type: 'cert.expiring' },
  { name: 'No recent backup', type: 'backup.stale' }, { name: 'Host agent is down', type: 'agent.unreachable' },
];
