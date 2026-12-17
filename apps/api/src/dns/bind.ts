import { RECORD_TYPES, relativeName, stripDot, unquoteTxt, type RRSet, type RecordType } from './dns.validation';

export interface ParsedRecord { name: string; type: RecordType; ttl?: number; content: string; line: number }
export class BindParseError extends Error { constructor(m: string, public line: number) { super(`Line ${line}: ${m}`); } }

/** Splits one logical line into tokens, honouring "quoted strings" (with \" escapes), ; comments and ( ) grouping done by the caller. */
function tokens(line: string, n: number): { toks: string[]; quoted: boolean[] } {
  const toks: string[] = []; const quoted: boolean[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === ';') break;
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '"') {
      let j = i + 1; let s = '"';
      while (j < line.length && line[j] !== '"') { if (line[j] === '\\' && j + 1 < line.length) { s += line[j] + line[j + 1]; j += 2; } else s += line[j++]; }
      if (j >= line.length) throw new BindParseError('unterminated quoted string', n);
      toks.push(s + '"'); quoted.push(true); i = j + 1; continue;
    }
    let j = i; while (j < line.length && !/[\s;"]/.test(line[j])) j++;
    toks.push(line.slice(i, j)); quoted.push(false); i = j;
  }
  return { toks, quoted };
}

/** Joins lines inside ( ... ) into one logical line, remembering the first physical line number. */
function logicalLines(text: string): { text: string; line: number; startsBlank: boolean }[] {
  const out: { text: string; line: number; startsBlank: boolean }[] = [];
  let buf = ''; let start = 0; let depth = 0; let startsBlank = false;
  text.split(/\r?\n/).forEach((raw, idx) => {
    const n = idx + 1;
    // strip comments outside quotes
    let clean = ''; let inQ = false;
    for (let i = 0; i < raw.length; i++) { const ch = raw[i]; if (ch === '"' && raw[i - 1] !== '\\') inQ = !inQ; if (ch === ';' && !inQ) break; clean += ch; }
    if (depth === 0) { if (!clean.trim()) return; start = n; startsBlank = /^\s/.test(clean); buf = ''; }
    let inQ2 = false;
    for (let i = 0; i < clean.length; i++) { const ch = clean[i]; if (ch === '"' && clean[i - 1] !== '\\') inQ2 = !inQ2; if (!inQ2 && ch === '(') depth++; if (!inQ2 && ch === ')') depth--; }
    buf += ' ' + clean.replace(/[()]/g, ' ');
    if (depth <= 0) { out.push({ text: buf, line: start, startsBlank }); depth = 0; }
  });
  if (depth > 0) throw new BindParseError('unclosed parenthesis', start);
  return out;
}

const TTL_RE = /^\d+[smhdw]?$/i;
const ttlOf = (s: string, n: number) => {
  const m = /^(\d+)([smhdw]?)$/i.exec(s); if (!m) throw new BindParseError(`bad TTL "${s}"`, n);
  const mult = { '': 1, s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[m[2].toLowerCase() as '' | 's'] ?? 1;
  return Number(m[1]) * mult;
};
const TYPE_SET = new Set<string>(RECORD_TYPES);

/** Parses master-file text for one zone. Unsupported record types are reported, not silently dropped. */
export function parseBind(text: string, zone: string): { records: ParsedRecord[]; skipped: { line: number; reason: string }[] } {
  const z = stripDot(zone.toLowerCase());
  let origin = z; let defaultTtl: number | undefined; let lastOwner = z;
  const records: ParsedRecord[] = []; const skipped: { line: number; reason: string }[] = [];
  const absolute = (n: string): string => {
    if (n === '@') return origin;
    if (n.endsWith('.')) return stripDot(n.toLowerCase());
    return `${n.toLowerCase()}.${origin}`;
  };
  for (const l of logicalLines(text)) {
    const { toks, quoted } = tokens(l.text, l.line);
    if (!toks.length) continue;
    if (toks[0].startsWith('$')) {
      const d = toks[0].toUpperCase();
      if (d === '$ORIGIN') { if (!toks[1]) throw new BindParseError('$ORIGIN needs a name', l.line); origin = stripDot(absolute(toks[1])); }
      else if (d === '$TTL') { if (!toks[1] || !TTL_RE.test(toks[1])) throw new BindParseError('$TTL needs a time', l.line); defaultTtl = ttlOf(toks[1], l.line); }
      else throw new BindParseError(`${toks[0]} is not supported`, l.line);
      continue;
    }
    let i = 0; let owner = lastOwner;
    if (!l.startsBlank) { owner = absolute(toks[0]); i = 1; }
    lastOwner = owner;
    let ttl: number | undefined;
    for (let k = 0; k < 2 && i < toks.length; k++) {
      if (!quoted[i] && TTL_RE.test(toks[i]) && !TYPE_SET.has(toks[i].toUpperCase())) { ttl = ttlOf(toks[i], l.line); i++; }
      else if (toks[i].toUpperCase() === 'IN') i++;
    }
    const type = (toks[i] ?? '').toUpperCase(); i++;
    const rest = toks.slice(i);
    if (!type) throw new BindParseError('missing record type', l.line);
    if (!TYPE_SET.has(type)) { skipped.push({ line: l.line, reason: `record type ${type} is not supported` }); continue; }
    if (!rest.length) throw new BindParseError(`${type} record has no data`, l.line);
    if (owner !== z && !owner.endsWith('.' + z)) { skipped.push({ line: l.line, reason: `${owner} is outside the zone ${z}` }); continue; }
    let content: string;
    if (type === 'TXT') content = unquoteTxt(rest.map((t, k) => (quoted[i + k] ? t : `"${t}"`)).join(' '));
    else if (type === 'CAA') content = rest.map((t) => t.replace(/^"|"$/g, '')).reduce((a, t, k) => (k < 2 ? `${a}${a ? ' ' : ''}${t}` : `${a} "${t}"`), '');
    else {
      // In master files a host name without a trailing dot is relative to $ORIGIN ("@" is the origin itself).
      const host = (t: string) => (t === '@' ? `${origin}.` : t.endsWith('.') ? t.toLowerCase() : `${t.toLowerCase()}.${origin}.`);
      const parts = rest.map((t) => t.replace(/^"|"$/g, ''));
      if (type === 'CNAME' || type === 'NS' || type === 'PTR') parts[0] = host(parts[0]);
      else if (type === 'MX' || type === 'SRV') parts[parts.length - 1] = host(parts[parts.length - 1]);
      else if (type === 'SOA') { parts[0] = host(parts[0]); if (parts[1]) parts[1] = host(parts[1]); }
      content = parts.join(' ');
    }
    records.push({ name: owner, type: type as RecordType, ttl: ttl ?? defaultTtl, content, line: l.line });
  }
  return { records, skipped };
}

/** Groups parsed records into rrsets (one TTL per set: the lowest wins, as PowerDNS has one TTL per set). */
export function groupRRSets(records: ParsedRecord[]): { name: string; type: RecordType; ttl?: number; contents: string[] }[] {
  const m = new Map<string, { name: string; type: RecordType; ttl?: number; contents: string[] }>();
  for (const r of records) {
    const k = `${r.name}|${r.type}`; const g = m.get(k) ?? { name: r.name, type: r.type, ttl: undefined, contents: [] };
    if (r.ttl !== undefined) g.ttl = g.ttl === undefined ? r.ttl : Math.min(g.ttl, r.ttl);
    g.contents.push(r.content); m.set(k, g);
  }
  return [...m.values()];
}

const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** Writes rrsets as a BIND master file that this parser (and BIND/PowerDNS tools) read back. */
export function exportBind(zone: string, rrsets: RRSet[]): string {
  const z = stripDot(zone);
  const order = (t: string) => (t === 'SOA' ? 0 : t === 'NS' ? 1 : 2);
  const sorted = [...rrsets].sort((a, b) => (stripDot(a.name) === z ? 0 : 1) - (stripDot(b.name) === z ? 0 : 1) || order(a.type) - order(b.type) || a.name.localeCompare(b.name) || a.type.localeCompare(b.type));
  const lines = [`; Zone ${z} exported by the panel`, `$ORIGIN ${z}.`, '$TTL 3600'];
  for (const s of sorted) {
    for (const r of s.records) {
      if (r.disabled) continue;
      let data = r.content;
      if (s.type === 'TXT') data = [...r.content.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => `"${m[1]}"`).join(' ') || q(r.content);
      lines.push(`${relativeName(s.name, z).padEnd(24)} ${String(s.ttl).padEnd(7)} IN ${s.type.padEnd(6)} ${data}`);
    }
  }
  return lines.join('\n') + '\n';
}
