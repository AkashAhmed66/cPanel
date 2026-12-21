# Performance

What was measured, what it found, what was changed, and how to measure your own server.

## Method

`perf/load.mjs` signs in once and then, for each read endpoint in turn, runs N concurrent clients flat out for a few seconds and prints requests per second and latency percentiles through the real front door (nginx). It only reads. `perf/seed.mjs` creates a realistic volume of records (applications, domains, users, all named `perf-*`) and removes exactly those again with `--clean`; it creates database rows only, no containers.

```
node perf/seed.mjs --apps 300 --domains 300 --users 40      # optional: data at scale
node perf/load.mjs --seconds 8 --concurrency 10             # or --only apps,domains --json
node perf/seed.mjs --clean
```

**Where these numbers come from:** one development machine (Docker Desktop on Windows, 32 CPUs, 27 GB), the whole stack running, the load generator on the same machine. Absolute numbers on a small server will be lower; the before/after comparisons are what matter. Run the same commands on your own hardware.

## What it found, and what was done about it

| Finding | Evidence | Change |
| --- | --- | --- |
| **The proxy ran out of local ports under a burst and answered 502.** nginx opens a new connection to the API for every request; each closed connection sits in TIME_WAIT for 60 s, and the default range gives about 28,000 ports. | After roughly 40–65 thousand requests in a minute, endpoints that had been fine returned 502; nginx logged `connect() failed (99: Cannot assign requested address)` hundreds of times a second. | `docker-compose.yml`: the nginx service uses the whole port range and reuses closed ports (`net.ipv4.ip_local_port_range`, `tcp_tw_reuse`). Afterwards about 200,000 requests at 30 concurrent clients (13 endpoints) produced no errors. |
| **Server metrics took 250 ms per call** because every request made the agent sleep 250 ms to sample the CPU, so a few open dashboards piled up: 41 requests/s, p50 239 ms. | Load test; the agent code. | The agent keeps one reading for a second and shares it between callers, and later readings measure the CPU since the previous reading without waiting. Now ~1,700 requests/s, p50 6 ms. |
| **The container list took ~200 ms** (Docker's own cost) and every concurrent caller paid it separately. | 42–55 requests/s, p50 180–230 ms. | Requests for the container list or metrics that arrive while one is already on its way share that one answer (never an old one later). p50 about 50 ms under load. |
| **The applications list did two things per application:** one query each for *all* of the application's deployments, including their build logs and environment snapshots, just to find the one that is running. | 300 applications: 197 requests/s, p50 48 ms, and growing with deployment history. | Two queries however many applications there are, selecting only the five fields the list shows. 300 applications: ~280 requests/s, p50 34 ms, independent of build-log size. |
| **The domains list did two queries per domain** (its application, its certificate). | 300 domains: 191 requests/s, p50 51 ms. | One query for applications and one for certificates, matched in memory. ~330 requests/s, p50 29 ms. |
| **API responses were not compressed** by the panel's own proxy site. | The applications list is 152 KB of JSON at 300 applications. | gzip for JSON, text and scripts on the panel's own site: 152 KB became 11.3 KB on the wire. (Generated sites already compress by default.) |
| **Creating several applications at once in a new project failed with 500** for the ones that lost the race to create the project. | Found by the seed script: 5 of 12 simultaneous creates failed. | The loser now uses the project the winner created. A test reproduces the race and fails without the fix. |

## Results (10 concurrent clients, after the changes)

| Endpoint | requests/s | p50 | p95 |
| --- | --- | --- | --- |
| health | ~4,500 | 2 ms | 4 ms |
| current user | ~2,200 | 4 ms | 6 ms |
| server metrics | ~1,700 | 6 ms | 8 ms |
| databases, users, backups, mail status | 1,600–1,900 | 5–6 ms | 7–8 ms |
| applications (300 records) | ~280 | 34 ms | 59 ms |
| domains (300 records) | ~330 | 29 ms | 38 ms |
| containers (19 running) | ~190–500 | ~50 ms | ~65 ms |
| update status | ~410 | 21 ms | 40 ms |
| web pages (login, dashboard shell) | ~1,900 | 5 ms | 7 ms |

A person using the panel makes a handful of requests a second at most, so the panel has two to three orders of magnitude of headroom on this machine; the numbers matter for many open tabs and for scripts using API tokens (which have their own per-token rate limit).

## Memory and disk of the idle stack

Measured with `docker stats` after the tests above (cleaned up): nginx 28 MiB, PowerDNS 52, web 187, api 170, worker 84, agent 14, redis 19, postgres 81: **about 635 MiB** for the eight always-on containers, with an 11 MB panel database. Container images take roughly 2.5 GB on disk (the API, worker and web share their layers). Applications, databases, mail and builds are on top of that: a build can use 1–2 GB of memory while it runs, a mail server a few hundred MB, each database 100–500 MB. Hence the installer's 2 GB / 20 GB minimum and the 4 GB / 40 GB advice. **Not measured:** an actual 2 GB server.

## Web interface

`next build` output: 103 kB of JavaScript shared by every page, 105–135 kB for most pages on first load; the dashboard is the heaviest at 227 kB (it carries the charting library) and the pipelines pages 157–165 kB. Nothing was changed: these are small enough that the network, not parsing, dominates, and the dashboard is the page everyone lands on anyway.

## Known limits

- The proxy still opens a new connection to the API and web server for every request (the proxy resolves them by name on each request so that recreated containers are found without a reload). Keep-alive pooling would need fixed upstream addresses and a reload after every update; the port settings above remove the practical limit instead.
- The containers list costs what Docker charges for it (~50–200 ms with 20–40 containers); it is shared between concurrent callers but not cached after it completes, so that a start or stop is visible at once.
- The audit log has no list endpoint or page yet (the `audit:view` permission exists), so there is nothing to measure there.
