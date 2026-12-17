# Dev/test helpers

`pebble.compose.yml` adds a local ACME test CA (Pebble) so Let's Encrypt issuance can be exercised end to end:

    docker compose -f docker-compose.yml -f deploy/dev/pebble.compose.yml up -d

Then make the test domain resolve (inside Docker) to the nginx container and mark it verified:

    NGINX_IP=$(docker inspect cpanel-nginx-1 --format '{{(index .NetworkSettings.Networks "cpanel_panel").IPAddress}}')
    docker compose exec -T challtestsrv sh -c "echo skip"   # challtestsrv management API is on :8055
    curl -d "{\"host\":\"acme-demo.example.org\",\"addresses\":[\"$NGINX_IP\"]}" http://<challtestsrv-ip>:8055/add-a

The panel's own TXT ownership check uses the system resolver, so for this local test set the domain's status to `verified`
directly in the database. Do not use this file in production.
