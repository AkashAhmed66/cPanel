/**
 * Five-field cron (minute hour day-of-month month day-of-week), evaluated in UTC. Supports `*`, lists, ranges and `/step`.
 * When both day-of-month and day-of-week are restricted, a time matches if either does (standard cron behaviour).
 */
const RANGES: [number, number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
const NAMES = ['minute', 'hour', 'day of month', 'month', 'day of week'];

function parseField(src: string, [lo, hi]: [number, number], name: string, dow = false): Set<number> {
  const out = new Set<number>();
  for (const part of src.split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error(`Invalid ${name} field "${src}"`);
    const step = m[2] ? Number(m[2]) : 1;
    if (step < 1) throw new Error(`Invalid step in ${name} field`);
    let a = lo, b = hi;
    if (m[1] !== '*') { const [x, y] = m[1].split('-').map(Number); a = x; b = y ?? (m[2] ? hi : x); }
    if (dow && b === 7) b = 6 + 1;
    if (a < lo || (dow ? b > 7 : b > hi) || a > b) throw new Error(`${name} out of range in "${src}"`);
    for (let v = a; v <= b; v += step) out.add(dow && v === 7 ? 0 : v);
  }
  return out;
}

export interface CronSpec { fields: Set<number>[]; domStar: boolean; dowStar: boolean }
export function parseCron(expr: string): CronSpec {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('A schedule needs five fields: minute hour day-of-month month day-of-week');
  const fields = parts.map((p, i) => parseField(p, RANGES[i], NAMES[i], i === 4));
  return { fields, domStar: parts[2].startsWith('*'), dowStar: parts[4].startsWith('*') };
}

export function cronMatches(spec: CronSpec, d: Date): boolean {
  const [mi, h, dom, mo, dow] = spec.fields;
  if (!mi.has(d.getUTCMinutes()) || !h.has(d.getUTCHours()) || !mo.has(d.getUTCMonth() + 1)) return false;
  const domOk = dom.has(d.getUTCDate()), dowOk = dow.has(d.getUTCDay());
  if (spec.domStar && spec.dowStar) return true;
  if (spec.domStar) return dowOk;
  if (spec.dowStar) return domOk;
  return domOk || dowOk;
}

/** True when the schedule fires at any minute in (after, upTo]. Used so a tick that was late still triggers exactly once. */
export function firedBetween(spec: CronSpec, after: Date, upTo: Date): boolean {
  const start = Math.floor(after.getTime() / 60_000) + 1, end = Math.floor(upTo.getTime() / 60_000);
  for (let m = start; m <= end && m - start < 1500; m++) if (cronMatches(spec, new Date(m * 60_000))) return true;
  return false;
}
