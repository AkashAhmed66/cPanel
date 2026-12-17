# Dev/test helpers

`pebble.compose.yml` adds a local ACME test CA (Pebble) wired to the panel's own PowerDNS:

    docker compose -f docker-compose.yml -f deploy/dev/pebble.compose.yml up -d

1. In the panel, create a DNS zone for a test domain (for example `acme-demo.test`) and add an `A` record pointing at the
   nginx container (`docker inspect cpanel-nginx-1` -> IP on `cpanel_panel`).
2. Add the domain under Domains and mark it verified (the panel's TXT ownership check uses the system resolver, so for this
   local test set `status='verified'` in the database).
3. Issue a certificate: HTTP-01 for the name, or DNS-01 / wildcard (the agent publishes the TXT record in PowerDNS).

Do not use this file in production.
