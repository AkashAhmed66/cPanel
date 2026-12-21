#!/usr/bin/env node
// A small load generator for the panel's API: signs in once, then hits each read endpoint with N concurrent clients for a few seconds and
// reports throughput and latency percentiles. Reads only; it never changes anything.
//   node perf/load.mjs [--base http://localhost:8080] [--seconds 8] [--concurrency 10] [--only apps,databases]
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', process.env.E2E_BASE_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const SECONDS = Number(arg('seconds', 8)), CONC = Number(arg('concurrency', 10)), ONLY = arg('only', '').split(',').filter(Boolean);
const EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'admin@example.com', PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'Admin@Panel2026';

const login = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
if (!login.ok) { console.error('login failed', login.status); process.exit(1); }
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

const ENDPOINTS = [
  ['health', '/api/health', false], ['me', '/api/auth/me'], ['server metrics', '/api/server/metrics'], ['audit', '/api/audit?limit=50'], ['apps', '/api/apps'], ['databases', '/api/databases'],
  ['domains', '/api/domains'], ['containers', '/api/docker/containers'], ['users', '/api/users'], ['backups runs', '/api/backups/runs'],
  ['mail status', '/api/mail/status'], ['updates', '/api/updates'], ['web: login page', '/login', false, true], ['web: dashboard shell', '/', false, true],
].filter(([n]) => !ONLY.length || ONLY.some((o) => n.includes(o)));

const pct = (a, p) => a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
async function hit(path, auth, web) {
  const t0 = performance.now();
  try { const r = await fetch(BASE + path, { headers: auth === false ? {} : { cookie }, redirect: 'manual' }); await r.arrayBuffer(); return [performance.now() - t0, r.status]; }
  catch { return [performance.now() - t0, 0]; }
}
console.log(`base ${BASE}, ${CONC} concurrent clients, ${SECONDS}s per endpoint\n`);
console.log('endpoint'.padEnd(22), 'rps'.padStart(7), 'p50'.padStart(7), 'p95'.padStart(7), 'p99'.padStart(7), 'max'.padStart(7), '  status');
const rows = [];
for (const [name, path, auth, web] of ENDPOINTS) {
  const lat = [], codes = {}; const end = Date.now() + SECONDS * 1000; const t0 = Date.now();
  await Promise.all(Array.from({ length: CONC }, async () => { while (Date.now() < end) { const [ms, st] = await hit(path, auth, web); lat.push(ms); codes[st] = (codes[st] ?? 0) + 1; } }));
  lat.sort((a, b) => a - b); const rps = lat.length / ((Date.now() - t0) / 1000);
  const r = { name, rps, p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99), max: lat[lat.length - 1], codes }; rows.push(r);
  console.log(name.padEnd(22), rps.toFixed(0).padStart(7), r.p50.toFixed(0).padStart(7), r.p95.toFixed(0).padStart(7), r.p99.toFixed(0).padStart(7), r.max.toFixed(0).padStart(7), ' ', JSON.stringify(codes));
}
if (process.argv.includes('--json')) console.log(JSON.stringify(rows));
