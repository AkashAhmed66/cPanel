# Server install

On a fresh Ubuntu 22.04+ or Debian 12+ server (x86-64, 2 GB RAM and 20 GB disk at least; 4 GB and 40 GB advised), as root, from a checkout of this repository:

```
sudo ./deploy/install.sh              # guided: asks only what it needs to
```

The installer:

1. **Checks the server** and lists every problem at once: system and version, CPU, memory, disk, clock, route to Docker's registry, and the ports (HTTP, HTTPS, DNS 53, and the mail ports as a warning). Nothing is changed until all checks pass.
2. **Asks before it changes the host.** Each of these needs your approval (a "y" in guided mode, or a flag):
   - installing Docker Engine and Compose from Docker's own apt repository (`--install-docker`),
   - turning off the systemd-resolved stub listener that holds port 53 (`--fix-resolved`),
   - raising `vm.max_map_count` for Elasticsearch/OpenSearch databases (`--fix-sysctl`),
   - allowing the panel's ports through `ufw` when it is active (`--open-firewall`; `--yes` does not include this one).
3. **Generates secrets** (database, session, master key, agent and DNS tokens, admin password) into `.env`, readable by root only. An existing `.env` is never overwritten.
4. **Starts the stack** with `docker compose up -d --build` and waits until the API is healthy and the panel answers through the proxy.
5. **Prints the address and the one-time admin password** to the terminal only. `install.log` records what was done but never the password.

Useful forms:

```
./deploy/install.sh --check                       # only check this server
./deploy/install.sh --dry-run --yes ...           # print every step, change nothing
sudo ./deploy/install.sh --yes --install-docker --admin-email you@example.com --acme-email you@example.com
sudo ./deploy/install.sh --yes --http-port 8080 --https-port 8443 --dns-port 5353 --mail-port-offset 10000
```

`./deploy/install.sh --help` lists every option. Re-running is safe: secrets and settings in `.env` are kept and the stack is rebuilt and restarted (this is also how you update after `git pull`). The panel can also update itself from Settings → Updates; see `docs/updates.md`.

After installing: sign in, change the password, **keep a copy of `MASTER_KEY` off the server** (see `docs/backups.md`), add the panel's own domain and its certificate, then set `COOKIE_SECURE=true` in `.env` and run `docker compose up -d`.

Mail (Stalwart) and webmail are installed later from the panel, not by this script. The agent is the only container with the Docker socket. Inside a container it reports container-visible metrics, so the disk list is empty until it is run natively (systemd unit in `agent/deploy/`).

## How it was tested

`./deploy/test-install.sh` runs `install.sh` inside a throwaway Ubuntu container with the system tools (`ss`, `docker`, `curl`, ...) replaced by mocks, and checks 51 behaviours: bad arguments, unsupported systems, busy ports, the port-53 and sysctl approvals, Docker install only as a plan in a dry run, a full run with a generated `.env` of mode 600, the password kept out of the log, a re-run that keeps secrets, and an unhealthy API stopping the install. It needs Docker and changes nothing on your machine.

**Not tested:** the real `apt` Docker install, `ufw`, `systemd-resolved` and a first image build on a clean VM; the mocks cannot show those work. Run `--check` and then a real install on a throwaway VM before relying on it, and report what differs.

Requirements, the ports and what each exposes, firewall advice, secret rotation and runbooks (locked out, disk full, failed update, moving servers) are in `docs/operations.md`.

For local development just run `docker compose up --build` in the repo root (see `credentials.md`).
