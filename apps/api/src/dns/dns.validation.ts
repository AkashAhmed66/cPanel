import { isIPv4, isIPv6 } from 'node:net';

export const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SRV', 'CAA', 'PTR', 'SOA'] as const;
export type RecordType = (typeof RECORD_TYPES)[number];
export const MIN_TTL = 60; export const MAX_TTL = 604_800; export const DEFAULT_TTL = 3600;
export const MAX_RECORDS_PER_SET = 50;

const LABEL_RE = /^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)$/;
export const ZONE_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export class DnsValidationError extends Error {}
const bad = (m: string): never => { throw new DnsValidationError(m); };

/** "example.com." -> "example.com" */
export const stripDot = (n: string) => n.replace(/\.$/, '');
export const withDot = (n: string) => (n.endsWith('.') ? n : n + '.');

/** True for syntactically valid host names (labels may start with "_" for service records; "*" only as the first label). */
export function isHostName(name: string): boolean {
  const n = stripDot(name.toLowerCase());
  if (!n || n.length > 253) return false;
  return n.split('.').every((l, i) => (i === 0 && l === '*') || LABEL_RE.test(l));
}

/**
 * Turns what a user typed into a fully-qualified owner name inside the zone ("@" = apex, "www" = www.<zone>,
 * "www.example.com" and "www.example.com." are taken as absolute). Returns it without the trailing dot.
 */
export function qualifyName(input: string, zone: string): string {
  const z = stripDot(zone.toLowerCase());
  let n = input.trim().toLowerCase();
  if (n === '@' || n === '') return z;
  const absolute = n.endsWith('.');
  n = stripDot(n);
  const full = absolute || n === z || n.endsWith('.' + z) ? n : `${n}.${z}`;
  if (full !== z && !full.endsWith('.' + z)) bad(`"${input}" is outside the zone ${z}`);
  if (!isHostName(full)) bad(`"${input}" is not a valid DNS name`);
  return full;
}

/** Relative display form: apex -> "@", "www.example.com" -> "www". */
export const relativeName = (full: string, zone: string) => { const f = stripDot(full), z = stripDot(zone); return f === z ? '@' : f.endsWith('.' + z) ? f.slice(0, -z.length - 1) : f; };

function target(raw: string, zone: string, what: string): string {
  let t = raw.trim().toLowerCase();
  if (!t) bad(`${what} needs a target host name`);
  if (t === '.') return '.'; // "null" target, valid for MX/SRV
  if (t === '@') return `${stripDot(zone)}.`; // the zone apex
  if (!t.endsWith('.')) t = t.includes('.') ? t + '.' : `${t}.${stripDot(zone)}.`; // bare label = inside this zone, anything with a dot = absolute
  if (!isHostName(t)) bad(`"${raw}" is not a valid host name`);
  return t;
}

/** Quotes TXT data the way PowerDNS expects, splitting into 255-byte strings. Already-quoted input is validated and kept. */
export function quoteTxt(raw: string): string {
  const t = raw.trim();
  if (/^"(?:[^"\\]|\\.)*"(?:\s+"(?:[^"\\]|\\.)*")*$/.test(t)) return t;
  if (!t) bad('TXT data cannot be empty');
  const bytes = Buffer.from(t, 'utf8');
  if (bytes.length > 4000) bad('TXT data is too long (4000 bytes max)');
  if (/[\u0000-\u0008\u000a-\u001f]/.test(t)) bad('TXT data contains control characters');
  const chunks: string[] = [];
  let cur = '';
  for (const ch of t) { if (Buffer.byteLength(cur + ch) > 255) { chunks.push(cur); cur = ''; } cur += ch; }
  chunks.push(cur);
  return chunks.map((c) => `"${c.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(' ');
}
/** Inverse of quoteTxt, for editing: strips quotes and joins chunks. */
export function unquoteTxt(content: string): string {
  const parts = [...content.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, '$1'));
  return parts.length ? parts.join('') : content;
}

const int = (s: string, min: number, max: number, what: string) => { if (!/^\d+$/.test(s) || +s < min || +s > max) bad(`${what} must be a whole number from ${min} to ${max}`); return +s; };

/** Validates and normalises one record's content for PowerDNS. */
export function normalizeContent(type: RecordType, content: string, zone: string): string {
  const c = content.trim();
  switch (type) {
    case 'A': if (!isIPv4(c)) bad(`"${c}" is not a valid IPv4 address`); return c;
    case 'AAAA': if (!isIPv6(c)) bad(`"${c}" is not a valid IPv6 address`); return c.toLowerCase();
    case 'CNAME': case 'NS': case 'PTR': { const t = target(c, zone, type); if (t === '.') bad(`${type} needs a real target`); return t; }
    case 'MX': {
      const m = /^(\d+)\s+(\S+)$/.exec(c); if (!m) return bad('MX must look like "10 mail.example.com."');
      return `${int(m[1], 0, 65535, 'MX priority')} ${target(m[2], zone, 'MX')}`;
    }
    case 'SRV': {
      const m = /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)$/.exec(c); if (!m) return bad('SRV must look like "10 5 5060 sip.example.com."');
      return `${int(m[1], 0, 65535, 'SRV priority')} ${int(m[2], 0, 65535, 'SRV weight')} ${int(m[3], 0, 65535, 'SRV port')} ${target(m[4], zone, 'SRV')}`;
    }
    case 'CAA': {
      const m = /^(\d+)\s+([a-z]+)\s+"?([^"]*)"?$/i.exec(c); if (!m) return bad('CAA must look like: 0 issue "letsencrypt.org"');
      const tag = m[2].toLowerCase(); if (!['issue', 'issuewild', 'iodef', 'contactemail', 'contactphone'].includes(tag)) bad(`CAA tag "${tag}" is not supported`);
      if (m[3].length > 255) bad('CAA value is too long');
      return `${int(m[1], 0, 255, 'CAA flags')} ${tag} "${m[3].replace(/"/g, '')}"`;
    }
    case 'TXT': return quoteTxt(content);
    case 'SOA': {
      const p = c.split(/\s+/); if (p.length !== 7) return bad('SOA needs: primary-ns hostmaster serial refresh retry expire minimum');
      return `${target(p[0], zone, 'SOA')} ${target(p[1], zone, 'SOA')} ${int(p[2], 0, 4294967295, 'serial')} ${int(p[3], 60, 1209600, 'refresh')} ${int(p[4], 60, 1209600, 'retry')} ${int(p[5], 3600, 12096000, 'expire')} ${int(p[6], 60, 86400, 'minimum')}`;
    }
  }
}

export interface RRSetInput { name: string; type: RecordType; ttl?: number; records: { content: string; disabled?: boolean }[] }
export interface RRSet { name: string; type: string; ttl: number; records: { content: string; disabled: boolean }[] }

/** Validates a whole rrset against the zone and the rrsets that already exist. Returns the normalised set. */
export function validateRRSet(zone: string, input: RRSetInput, existing: RRSet[]): RRSet {
  const z = stripDot(zone.toLowerCase());
  if (!RECORD_TYPES.includes(input.type)) bad(`Record type ${input.type} is not supported`);
  const name = qualifyName(input.name, z);
  const ttl = input.ttl ?? DEFAULT_TTL;
  if (!Number.isInteger(ttl) || ttl < MIN_TTL || ttl > MAX_TTL) bad(`TTL must be between ${MIN_TTL} and ${MAX_TTL} seconds`);
  if (!input.records.length) bad('Add at least one value');
  if (input.records.length > MAX_RECORDS_PER_SET) bad(`At most ${MAX_RECORDS_PER_SET} values per record set`);
  if (input.type === 'SOA' && name !== z) bad('SOA belongs at the zone apex');
  if (input.type === 'CNAME') {
    if (name === z) bad('A CNAME cannot be placed at the zone apex (use A/AAAA records)');
    if (input.records.length > 1) bad('A name can have only one CNAME');
  }
  const others = existing.filter((r) => stripDot(r.name) === name && r.type !== input.type);
  if (input.type === 'CNAME' && others.length) bad(`${name} already has ${others.map((o) => o.type).join('/')} records; a CNAME cannot share a name with other records`);
  if (input.type !== 'CNAME' && others.some((o) => o.type === 'CNAME')) bad(`${name} is a CNAME, so it cannot also have ${input.type} records`);
  const seen = new Set<string>();
  const records = input.records.map((r) => {
    const content = normalizeContent(input.type, r.content, z);
    if (seen.has(content)) bad(`Duplicate value: ${r.content}`);
    seen.add(content);
    return { content, disabled: !!r.disabled };
  });
  return { name: withDot(name), type: input.type, ttl, records };
}
