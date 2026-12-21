#!/usr/bin/env node
// Fills a panel with realistic volumes of data (apps, domains, users), all named perf-*, so list endpoints can be measured at scale;
// `--clean` removes exactly those. It creates records only: no containers, no nginx sites.
//   node perf/seed.mjs [--apps 300] [--domains 300] [--users 60]      node perf/seed.mjs --clean
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? Number(process.argv[i + 1]) : d; };
const BASE = (process.env.E2E_BASE_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const l = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ email: process.env.E2E_ADMIN_EMAIL ?? 'admin@example.com', password: process.env.E2E_ADMIN_PASSWORD ?? 'Admin@Panel2026' }) });
const cookie = l.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const call = async (m, p, b) => { const r = await fetch(BASE + '/api' + p, { method: m, headers: { 'content-type': 'application/json', origin: BASE, cookie }, body: b ? JSON.stringify(b) : undefined }); const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : null }; };
const pool = async (items, fn, n = 8) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const x = items[i++]; await fn(x); } })); };

if (process.argv.includes('--clean')) {
  const apps = (await call('GET', '/apps')).body.filter((a) => a.name.startsWith('perf-')); await pool(apps, (a) => call('DELETE', `/apps/${a.id}`));
  const doms = (await call('GET', '/domains')).body.filter((d) => d.name.startsWith('perf-')); await pool(doms, (d) => call('DELETE', `/domains/${d.id}`));
  const users = (await call('GET', '/users')).body.filter((u) => u.email.startsWith('perf-')); await pool(users, (u) => call('DELETE', `/users/${u.id}`));
  console.log(`removed ${apps.length} apps, ${doms.length} domains, ${users.length} users`); process.exit(0);
}
const A = arg('apps', 300), D = arg('domains', 300), U = arg('users', 60); const idx = (n) => Array.from({ length: n }, (_, i) => i);
const t0 = Date.now();
await pool(idx(A), (i) => call('POST', '/apps', { name: `perf-app-${i}`, projectName: 'Perf', sourceType: 'image', image: 'nginx:alpine', port: 80 }));
await pool(idx(D), (i) => call('POST', '/domains', { name: `perf-${i}.localhost` }));
await pool(idx(U), (i) => call('POST', '/users', { email: `perf-${i}@example.test`, password: 'Perf-Passw0rd!x', role: 'viewer' }), 4);
console.log(`seeded ${A} apps, ${D} domains, ${U} users in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
