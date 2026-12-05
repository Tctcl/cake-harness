# Deployment

How one Cake instance is installed, configured, updated and backed up, and what this
repository does and does not do about it.

Cake 0.1.0 runs in two documented ways:

| | `deploy/compose.yaml` | `deploy/coolify/compose.yaml` |
| --- | --- | --- |
| For | any Docker host you control | a server already running [Coolify](https://coolify.io) |
| Edge | yours, or the bundled Traefik behind `--profile proxy` | Coolify's proxy, told a domain in the UI |
| Compose file | customise freely; every value is an env var | one Coolify "Docker Compose" resource from this repository |
| Installer | `deploy/install.sh`, optional | none: the Coolify UI |
| Deployment mode | `CAKE_DEPLOYMENT=compose` | `CAKE_DEPLOYMENT=coolify` |

Both are the same stack — the product image, Postgres, the CipherGate secrets store
and one Docker socket proxy — and in **both** the backend creates its environment
containers itself, through that proxy. There is no Coolify API client: Coolify
deploys the stack, and Cake deploys its environments.

## Requirements

- Linux on `amd64` (the images are published `linux/amd64` only).
- Docker Engine **27 or newer** with the Compose v2 plugin: `docker compose version`
  has to work. The files use the top-level `name:`, `profiles` and
  `depends_on: condition: service_healthy`, so Compose 2.20 or newer is a safe floor.
- A hostname that resolves to the server, if it is reachable from anywhere but your
  own machine.
- Outbound HTTPS to `ghcr.io`, `github.com` and `api.github.com` (images, releases),
  Docker Hub (Postgres, Traefik and the socket proxy are upstream images), the model
  providers an environment spends, and whatever an environment installs from the network.

Sizing: 2 vCPU, 4 GB RAM and 20 GB of disk is the floor for the stack plus one
environment. Each further environment adds roughly 1–2 GB of RAM (the agent process, the
tools in the environment image) and a few GB of disk for its home volume. Postgres and
the secrets store are small; the containers are what grows.

Ports, all inbound:

| port | when | what |
| --- | --- | --- |
| 80, 443 | bundled proxy only | Traefik and the ACME challenge |
| one HTTP port, 8080 by default | no bundled proxy | the app, addressed by `CAKE_BIND:CAKE_HTTP_PORT` |
| 22000–22999/tcp | always, if you want environment SSH | one host port per environment, published by Docker directly |

In Coolify mode the app takes no host port at all: Coolify's proxy reaches it on the
compose network. The SSH range still applies, because those ports are published by
the Docker daemon, not by Coolify.

## The socket is root

**Read this before installing either mode.** Giving Cake the Docker socket — even
through the proxy, which by design allows creating containers, exec'ing into them and
removing them — is effectively root on that host. The proxy is an endpoint filter
that keeps accidental and unrelated API use out of reach; it is **not** an isolation
boundary. A container created with `--privileged` (or with the socket mounted) is
host root, and the proxy allows `POST /containers/create` because that is the
product.

What that means in practice:

- **Compose, on your own host:** anyone who can reach Cake's HTTP API can, if they
  get it to run the wrong command, read and change everything on that host. Treat
  access to Cake as access to the machine.
- **Coolify, on a shared server:** the same, plus everything else on it. Every other
  application, database and volume on that Docker daemon is reachable by a
  compromised Cake — an environment can be created with any image and any bind mount.
  If that is not acceptable, give Cake its own server (and its own Coolify, or no
  Coolify at all), or do not run it.

Rootless Docker would change the answer; it is not in scope for 0.1.0, and the
compose files assume a rootful daemon.

The same reasoning applies to the other credentials: `SECRET_KEY` seals the stored
second factors, and the CipherGate keyfile decrypts every stored secret. Details in
[Secrets](#secrets).

## Way 1: Docker Compose

### What runs

`deploy/compose.yaml` starts five services, plus two when the bundled proxy is on:

| service | job |
| --- | --- |
| `app` | the product image: Fastify serving the API and the built SPA from one origin |
| `postgres` | the durable log and Cake's tables; a named volume, `pg_dump` is the copy of record |
| `ciphergate` | the secrets store; a bind mount under `STATE_DIR` because its keyfile must be copyable |
| `socket-proxy-rw` | the only path from the backend to the Docker API |
| `traefik` *(profile `proxy`)* | TLS, Let's Encrypt and routing by label |
| `socket-proxy-ro` *(profile `proxy`)* | what Traefik may read, and nothing else |

Networks are private and narrow: Postgres and the store are on `internal` networks,
each proxy is on a network only its one consumer joins, and environment containers are
on `cake-workspaces` with the backend and nothing else.

### Install with the installer

`deploy/install.sh` is a convenience wrapper, not a host provisioner. It installs no
packages, touches no firewall and no systemd unit, and assumes Docker is already
there.

```bash
# from a checkout, or from the released bundle:
curl -fsSL https://github.com/Tctcl/cake-harness/releases/download/v0.1.0/install.sh -o install.sh
less install.sh
sudo bash install.sh --with-proxy --domain chat.example.com --acme-email you@example.com
```

What it does, in order: checks Docker, resolves the release it was asked for, copies
`compose.yaml` and `.env.example` to `/opt/cake-harness`, creates the state directory
(`/var/lib/cake-harness`), writes `.env` with generated `POSTGRES_PASSWORD` and
`SECRET_KEY`, generates the store's keyfile, initialises the store and creates the
backend's reader consumer (its key goes into `.env`), runs `docker compose pull &&
docker compose up -d`, waits for `/health`, and sets the owner account's password. The
password and the CipherGate admin key are written to
`/var/lib/cake-harness/first-run-credentials`, root only:

```bash
sudo cat /var/lib/cake-harness/first-run-credentials
```

Every step is idempotent and an existing `.env` is never rewritten: the secrets in it
are the deployment. `--dry-run` prints the whole list of changes instead, which is
the only honest way to inspect a script that runs as root. `--help` lists the flags:

```text
--version X.Y.Z     --channel NAME      --with-proxy / --no-proxy
--domain HOST       --acme-email ADDR   --admin-user NAME
--ssh-host HOST     --ssh-port-range N-M --dry-run
```

`CAKE_INSTALL_DIR` and `CAKE_STATE_DIR` override the two directories; the defaults
are the ones older installs already have.

Without `--with-proxy` the stack comes up with the app on `127.0.0.1:8080` and no
public port, which is the right starting point when a reverse proxy already runs on
the host ([Put a reverse proxy in front](#put-a-reverse-proxy-in-front)).

### Install by hand

The installer writes the same `.env` this section describes, so doing it by hand is
supported and is what to do when you want a different layout.

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness/deploy
cp .env.example .env
```

Set three values in `.env` and leave the rest at their defaults:

```bash
POSTGRES_PASSWORD=$(openssl rand -hex 32)
SECRET_KEY=$(openssl rand -hex 32)
# after the store is initialised, below:
CIPHERGATE_TOKEN=...
```

Then create the store's keyfile and its reader consumer. The keyfile is the root of
trust for every secret, so it is generated once and never rotated:

```bash
mkdir -p state/ciphergate
sudo chown 1000:1000 state/ciphergate          # CAKE_STATE_UID/CAKE_STATE_GID
head -c 32 /dev/urandom | base64 | sudo tee state/ciphergate/gateway.key >/dev/null
sudo chown 1000:1000 state/ciphergate/gateway.key
sudo chmod 0600 state/ciphergate/gateway.key

docker compose run --rm --no-deps --entrypoint gateway ciphergate init
# prints the admin API key once; it is not stored anywhere
docker compose run --rm --no-deps --entrypoint gateway ciphergate consumer add cake-backend
# take the key it prints and put it in .env as CIPHERGATE_TOKEN
```

Finally start it and create the first account:

```bash
docker compose up -d
docker compose exec -T app node dist/bootstrap-admin.js admin   # reads the password on stdin
```

`bootstrap-admin.js` prints `created`, `exists` or an error, and the password is
whatever you feed it — nothing is generated for you here, so use a password manager.

### Put a reverse proxy in front

Without `--profile proxy` nothing but the app's own port is published, and the app
listens inside the stack on 8080. Publish it where your proxy can reach it and tell
the backend it is behind one:

```bash
CAKE_BIND=127.0.0.1     # default: proxy on the same host
CAKE_BIND=0.0.0.0       # proxy elsewhere; firewall the port yourself
TRUST_PROXY=true        # a proxy terminates TLS and sets X-Forwarded-Proto
```

`TRUST_PROXY=true` is what makes the session cookie `Secure` and what makes the
client's protocol `https`. Leave it `false` when you address the app directly over
plain HTTP.

Terminals are WebSocket connections and the live activity feed is server-sent
events, so the proxy must not buffer and must not cut a long-lived connection:

Caddy, on the Docker host:

```caddyfile
chat.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

nginx:

```nginx
server {
    listen 443 ssl;
    server_name chat.example.com;
    # ssl_certificate, ssl_certificate_key: your usual setup

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }
}
```

Traefik of your own: `app` already carries the labels the bundled proxy reads, so put
`app` on your proxy's Docker network and change `traefik.http.routers.app.entrypoints`
and `...tls.certresolver` to the names your Traefik uses. Alternatively drop the
labels and route by URL — the rule is `Host(host)`, the service port is `8080`.

### The bundled proxy

`--profile proxy` adds Traefik and its read-only socket proxy. It takes 80 and 443,
redirects 80 to 443, gets a certificate over TLS-ALPN, and routes whatever `DOMAIN`
names to `app:8080`:

```bash
sudo bash install.sh --with-proxy --domain chat.example.com --acme-email you@example.com
# or by hand, with DOMAIN and ACME_EMAIL set in .env:
docker compose --profile proxy up -d
```

`ACME_EMAIL` may be empty — Let's Encrypt registration does not require a contact
address, you just get no expiry notices. `install.sh` remembers the choice as
`CAKE_PROXY=true` in `.env` and adds the flag itself; `CAKE_PROXY` is the installer's
bookkeeping, not a compose variable, so a hand-run `docker compose up -d` always
means "no proxy". `CAKE_PROXY_HTTP_PORT` and
`CAKE_PROXY_HTTPS_PORT` move the host's ports if 80 or 443 are taken.

The app's own port stays published on `127.0.0.1:8080` in this mode; it is handy for
`curl localhost:8080/health` and unreachable from outside the host.

## Way 2: Coolify

One Coolify **Docker Compose resource** holds the whole stack. Not three separate
resources, and not a Coolify-managed Postgres: one resource means one deploy button,
one `.env`, one rollback unit, and internal hostnames (`cake-postgres`, `cake-ciphergate`,
`cake-socket-proxy`) that never need to be configured. They carry a `cake-` prefix
because `app` is also on Coolify's network, where Coolify's own database already
answers to `postgres`.

Environment containers join the stack's own network, `cake-workspaces`, not Coolify's
`coolify` network: a container reaches `app` and nothing else on the server. See
[Workspace network](#workspace-network) for why that network has a fixed name.

### Step by step

1. **Check the host.** Coolify 4 or newer on Docker Engine 27+ with Compose v2, and
   enough disk for the environments (`/var/lib/docker` grows by a few GB per
   environment). The stack is one compose resource; nothing here uses Coolify's API.
2. **Create the secrets store's directory and keyfile** on the Coolify server. The
   store refuses to start without its keyfile, and the directory has to exist before
   the first deploy because it is a bind mount:

   ```bash
   sudo install -d -m 0700 -o 1000 -g 1000 /data/cake/ciphergate
   sudo sh -c 'head -c 32 /dev/urandom | base64 > /data/cake/ciphergate/gateway.key'
   sudo chown 1000:1000 /data/cake/ciphergate/gateway.key
   sudo chmod 0600 /data/cake/ciphergate/gateway.key
   ```

   (`/data/cake` is `CAKE_STATE_DIR`; `1000` is `CAKE_STATE_UID:CAKE_STATE_GID`.)

3. **Initialise the store and create the backend's reader key**, using the ciphergate
   image directly — no compose project yet:

   ```bash
   IMAGE=ghcr.io/tctcl/cake-harness/ciphergate:0.1.0
   docker run --rm --entrypoint gateway -u 1000:1000 \
     -v /data/cake/ciphergate:/data \
     -e GATEWAY_DB_PATH=/data/gateway.db -e GATEWAY_KEYFILE=/data/gateway.key \
     "$IMAGE" init
   # prints the admin API key once — put it in a password manager, it is not stored
   docker run --rm --entrypoint gateway -u 1000:1000 \
     -v /data/cake/ciphergate:/data \
     -e GATEWAY_DB_PATH=/data/gateway.db -e GATEWAY_KEYFILE=/data/gateway.key \
     "$IMAGE" consumer add cake-backend
   # prints the reader key once — that is CIPHERGATE_TOKEN below
   ```

4. **Create the resource.** In the project and environment you want, add a resource of
   type **Docker Compose**, connected to this repository through a GitHub App (or a
   public repository), branch `main` (or the branch you deploy), and compose location:

   ```text
   deploy/coolify/compose.yaml
   ```

   No build pack, no Dockerfile; Coolify deploys the file as written.

5. **Set the resource's environment variables** (Coolify's "Environment Variables"
   tab; mark the three secrets as *Locked* so the UI never shows them again):

   | variable | value |
   | --- | --- |
   | `CAKE_VERSION` | the release, e.g. `0.1.0` |
   | `CAKE_CHANNEL` | `production` (`staging` if this resource tracks `main`) |
   | `POSTGRES_PASSWORD` | `openssl rand -hex 32` |
   | `SECRET_KEY` | `openssl rand -hex 32`, and never again |
   | `CIPHERGATE_TOKEN` | the reader key from step 3 |
   | `CAKE_SSH_HOST` | the hostname or IP environments are SSHed into |
   | `CAKE_DOCKER_NETWORK` | only if Coolify's destination network is not `coolify` |
   | `CAKE_STATE_DIR` | only if the store is not under `/data/cake` |

   Do not set `SERVICE_FQDN_APP_8080` or `SERVICE_URL_APP_8080` by hand: Coolify writes
   them when you assign the domain, and overwrites them on every deploy. `PUBLIC_URL` is
   left unset too: the stack takes it from the domain you assign in step 6. Set it only when
   people reach Cake at an address other than that domain.

6. **Assign the domain.** Open the resource, find the `app` service, and set its domain
   for port `8080` (the service `expose`s it, which is what makes the port selectable).
   Coolify writes `SERVICE_FQDN_APP_8080=https://your.host`, injects the Traefik labels
   with its own entrypoint and certificate resolver, and routes the domain to
   `app:8080`. If you set a domain by hand instead, use Coolify's variable rather than
   copying Cake's own labels: the bundled proxy uses entrypoints `websecure` and a
   resolver named `le`, while Coolify uses `http`/`https` and `letsencrypt`, so Cake's
   labels in a Coolify-managed stack produce a 404.

7. **Deploy.** `app` waits for Postgres and the store to report healthy, then runs the
   schema migrations on start. The build log should end with the resource running;
   `GET https://your.host/health` answers `{"status":"ok"}`.

8. **Create the first environment** and check three things in order: the container appears
   (`docker ps --filter label=cake.managed=true`), a terminal attaches in the UI, and
   `bash` runs inside it. If the container is up and the terminal fails, the exec path
   through the socket proxy is the thing to look at.

9. **Firewall:** allow the environment SSH range (22000–22999 by default) if you use SSH.
   Those ports are published by the Docker daemon, not proxied by Coolify, so they
   work unchanged — and Coolify knows nothing about them, which is why there is no
   button for them in its UI.

### Coolify's Docker cleanup settings

Coolify's server settings include a scheduled "Docker cleanup": it stops and recreates
what it manages, removes stopped containers, and prunes images, volumes and networks
depending on three switches. Cake's environment containers and volumes are **not**
Coolify resources — they are created by the backend through the API, carry
`cake.managed=true` and no `coolify.*` labels — so the settings to think about are the
ones that reach past Coolify's own resources. In Coolify's API these are
`delete_unused_volumes`, `delete_unused_networks`, `disable_application_image_retention`,
`docker_cleanup_frequency`, `docker_cleanup_threshold` and `force_docker_cleanup`
(`GET /api/v1/servers/{uuid}/docker-cleanup`).

- **`delete_unused_networks`: leave it off.** A cleanup runs `docker network prune`,
  which removes `cake-workspaces` as soon as no environment container is attached to it.
  The backend passes that network name to Docker when it creates a container and never
  creates the network itself, so the next environment start fails with *network
  cake-workspaces not found*. If it happens anyway, redeploying the resource recreates
  the network.
- **`delete_unused_volumes`: leave it off.** Cake's environment data lives in named
  volumes (`cake-env-<id>-home`, `cake-env-<id>-ssh`). `docker volume prune` on Docker
  23 and newer removes only *anonymous* volumes, so a named one survives — but the
  setting exists to reclaim space, and turning it on with an older engine, or with
  anything else on that host that stores data anonymously, is how a cleanup deletes
  data nobody meant to delete. If you need the disk back, prune deliberately:
  `docker volume rm cake-env-<id>-home` after deleting that environment in Cake.
- **Container pruning:** Cake creates environment containers with
  `restart: unless-stopped` and never stops them itself, so a stopped Cake container
  only exists after a crash or a manual stop; a cleanup takes it away, and the volume
  remains for the next start. Nothing to do here.
- **`disable_application_image_retention`:** leave it at its default. Retention prunes
  old *application* images, which Cake's environment image is not. If any prune does
  remove the environment image, the next start pulls it again — the backend
  pulls on a 404 at create (`apps/backend/src/environments/container-runtime.ts`).
- **`force_docker_cleanup` / `docker_cleanup_threshold`:** these decide *when* a cleanup
  runs (threshold: disk usage percent, forced: regardless). On a shared server the
  default is reasonable; if you set a low threshold, make sure both switches above are
  off first.

## Configuration reference

Everything below belongs in `deploy/.env` for the Compose mode and in the resource's
environment variables for Coolify. Only three values are required.

### Required

| variable | meaning |
| --- | --- |
| `POSTGRES_PASSWORD` | the `cake` database user's password |
| `SECRET_KEY` | seals the second factors and stored provider keys; regenerating it makes every enrolled authenticator unreadable |
| `CIPHERGATE_TOKEN` | the backend's reader key into the secrets store |

### Release

| variable | default | meaning |
| --- | --- | --- |
| `CAKE_VERSION` | none (`latest` for the image tag) | the release this install runs; also what the update check compares against. Empty on a staging install, which follows a moving tag |
| `CAKE_CHANNEL` | `production` | `production` or `staging`; decides whether the update check compares anything |
| `CAKE_IMAGE` | `ghcr.io/tctcl/cake-harness:$CAKE_VERSION` | the product image |
| `CAKE_WORKSPACE_IMAGE` | `ghcr.io/tctcl/cake-harness/workspace:$CAKE_VERSION` | what a new environment container is created from |
| `CAKE_CIPHERGATE_IMAGE` | `ghcr.io/tctcl/cake-harness/ciphergate:$CAKE_VERSION` | the secrets store |
| `CAKE_DEPLOYMENT` | `compose` | `compose` or `coolify`; the compose files set it, and nothing but the update notice's wording reads it |
| `UPDATE_CHECK_INTERVAL_MS` | `900000` | how often to ask GitHub for the latest release; `0` turns the check off |

### Networking

| variable | default | meaning |
| --- | --- | --- |
| `DOMAIN` | none | the hostname the **bundled proxy** serves; ignored without `--profile proxy` |
| `CAKE_BIND` | `127.0.0.1` | host address the app is published on; `0.0.0.0` when nothing local proxies it |
| `CAKE_HTTP_PORT` | `8080` | host port the app is published on |
| `TRUST_PROXY` | `false` | `true` when something in front terminates TLS; makes the session cookie `Secure` |
| `PUBLIC_URL` | `https://DOMAIN`, else `http://127.0.0.1:8080` | the origin a browser reaches this install at. An MCP sign-in returns to `<PUBLIC_URL>/settings/mcp`, so it must be reachable from the browser, not from inside the stack |
| `ACME_EMAIL` | none | Let's Encrypt contact for the bundled proxy; optional |
| `CAKE_PROXY_HTTP_PORT` / `CAKE_PROXY_HTTPS_PORT` | `80` / `443` | host ports for the bundled proxy |
| `CAKE_STACK_NAME` | `cake` | compose project name, so two stacks on one host keep their networks and volumes apart |
| `CAKE_EDGE_NETWORK` | `cake-edge` | Docker name of the network the bundled proxy uses |
| `CAKE_WORKSPACE_NETWORK` | `cake-workspaces` | Docker name of the network environment containers join; the backend passes it to Docker |
| `CAKE_DOCKER_NETWORK` | `coolify` | Coolify only: the destination network its proxy routes over |

### State and storage

| variable | default | meaning |
| --- | --- | --- |
| `STATE_DIR` | `./state` (Compose) | the host directory holding Traefik's certificate and the secrets store; relative paths are relative to the compose file |
| `CAKE_STATE_DIR` | `/data/cake` (Coolify) | the same directory in Coolify mode |
| `CAKE_STATE_UID` / `CAKE_STATE_GID` | `1000` / `1000` | the uid the secrets store runs as, and therefore must own its directory |
| `POSTGRES_DB` / `POSTGRES_USER` | `cake` / `cake` | database and role names |

### Workspace SSH

| variable | default | meaning |
| --- | --- | --- |
| `CAKE_SSH_HOST` | `DOMAIN`, else the Docker API host | the hostname an environment's SSH port is reached on. Set it: with `DOCKER_HOST` pointing at the socket proxy, that fallback is the proxy's hostname, which nothing outside the stack can resolve |
| `CAKE_SSH_PORT_RANGE` | `22000-22999` | host ports available to environments, one permanently each |

## Updating

Migrations run at backend start (`apps/backend/src/storage/postgres/database.ts` calls
`migrate()` before the app serves), so there is no separate migration step and no
downgrade path: `MIGRATIONS[n]` only moves forward. Which is why the first step of an
update is always a backup.

**Compose, with the installer:**

```bash
sudo /opt/cake-harness/install.sh --version 0.2.0
```

It rewrites `CAKE_VERSION` and the image tags in `.env`, pulls, and runs
`compose up -d`. By hand, the same thing:

```bash
docker compose --env-file /var/lib/cake-harness/.env -f /opt/cake-harness/compose.yaml \
  exec -T postgres pg_dump -U cake cake > cake-$(date +%F).sql
# set CAKE_VERSION=0.2.0 in .env
docker compose pull && docker compose up -d
```

**Coolify:** change `CAKE_VERSION` in the resource's environment and press
**Redeploy**. Coolify pulls and recreates the stack; the migrations run on start. A
rollback is the same in reverse *only if no migration ran* — once one has, restore the
dump instead of redeploying an older version.

If the update notice in the sidebar is what prompted this, it says the same thing in
one line, in the wording of the deployment mode the backend detected.

## Backup and restore

Two things have to survive a rebuilt host, and one of them is not enough without the
other:

```bash
# the database: a dump, not a copy of the data directory
docker compose exec -T postgres pg_dump -U cake cake > cake-$(date +%F).sql

# the secrets store: the database *and* the keyfile, backed up separately
STATE=/var/lib/cake-harness
sudo cp "$STATE/ciphergate/gateway.db" cake-ciphergate-$(date +%F).db
sudo cp "$STATE/ciphergate/gateway.key" /somewhere/else/cake-gateway.key
```

- A bind-mounted Postgres directory is not a backup: copying a live data directory
  gives a torn snapshot that may not start. The dump is the unit of restore.
- `gateway.db` is worthless without `gateway.key`, and the keyfile is worthless as a
  backup in the same place as the database — one leak then reads every credential.
  Keep them apart, and treat the keyfile as the thing that has to survive.
- Environment files live in the named volumes `cake-env-<id>-home`. They are not part of
  an install's state: an environment is disposable, its repository is wherever you pushed
  it from. Copy them with `docker run --rm -v cake-env-<id>-home:/data -v "$PWD":/out
  alpine tar czf /out/home.tgz -C /data .` if you want them anyway.

In Coolify mode the same commands work with `docker compose` run inside the resource's
directory via Coolify's terminal, or with `docker exec` against the Postgres container.

## Secrets

Every credential the stack needs at run time — the GitHub token an environment's `gh`
uses, an npm publish token, the Model Context Protocol API keys, each environment's
`CAKE_ENV_*` values — comes out of a CipherGate instance instead of out of `.env`.
`.env` keeps the bootstrap only: the Postgres password and the reader key that opens
the store.

```text
provisioning   install.sh (or the Coolify steps above) generates the keyfile, runs
               `gateway init` (which prints the admin key once and stores nothing),
               creates the backend's reader consumer and writes its key into .env
network        the `secrets` network is `internal: true`, and only the backend and
               the store are on it: a container cannot reach the store even if it
               learns the address
port           nothing is published on the host; the UI listener stays off and
               the REST API answers on the docker network alone
```

- **The keyfile is the root of trust.** It encrypts the database, so whoever reads
  `gateway.key` reads every secret in it. Rotating it does not re-encrypt anything,
  which is why nothing rotates it automatically.
- **The store keeps no copy of its admin key.** The install writes it next to the first
  admin password in `first-run-credentials`, root only. Move both to a password manager
  and delete the file. If the key is lost, it is a key rotation problem, not a
  reinstall problem.

## Docker access

Nothing mounts `/var/run/docker.sock` except the proxies, each on a private network
that only its one consumer joins:

| proxy | consumer | allowed | in |
| --- | --- | --- | --- |
| `socket-proxy-ro` | Traefik | `GET` on containers, networks, info, events; `POST` off | bundled proxy only |
| `socket-proxy-rw` | the backend | containers, exec, images, volumes, networks, info, events; `POST` on; start/stop/restart | always |

Swarm, secrets, configs, plugins, nodes and the system endpoints are off on both.
Neither proxy is on the `edge` network, so an environment container cannot reach the
Docker API even if it learns the address. Both proxies are version-pinned
(`tecnativa/docker-socket-proxy:v0.5.0`); the floating tag is not used.

This is the setting that makes the warning at the top of this page true. It is also
not optional: without container creation Cake cannot create an environment.

## Workspace network

An environment container is created by the backend, not by compose, so its network is
passed to Docker as a name: `WORKSPACE_NETWORK` in the backend's environment, and
`networks.workspaces.name` in the compose file pinned to the same string
(`cake-workspaces` by default). The backend also passes `WORKSPACE_BACKEND_URL`
(`http://app:8080`), from which the container derives its manifest and report URLs.
Both variables are set together or not at all: a container without them boots on the
image's floor and is never told anything, which is the intended state for a deployment
that has not wired one.

On `cake-workspaces` a container reaches `app` and nothing else. It is not on `db`,
`api-rw`, `secrets` or `coolify`, so the database, the Docker API, the store and the
rest of a shared Coolify server stay out of reach even though the manifest the backend
serves is derived from all three.

In Coolify mode the network is defined by the stack itself with a fixed Docker name
rather than joining Coolify's `coolify` network, because that network has the proxy and
every other resource on it. The cost is that the name is global to the daemon: two Cake
resources on one Coolify server would share one workspace network. Give the second one
its own `CAKE_WORKSPACE_NETWORK`, or run one Cake per server.

## Images and channels

Three images, published to GHCR by `.github/workflows/images.yml`, `linux/amd64` only:

```text
ghcr.io/tctcl/cake-harness               the product image: Fastify serving the built SPA
ghcr.io/tctcl/cake-harness/workspace     the environment image apps/agent/Dockerfile builds
ghcr.io/tctcl/cake-harness/ciphergate    the secrets store, built from a pinned upstream commit
```

The product image serves the frontend and the API from one origin, so there is no
reverse proxy required for correctness, no CORS configuration, and no second route
table to keep in step with Fastify's.

| channel | tag | built from | what it is |
| --- | --- | --- | --- |
| production | `X.Y.Z`, `X.Y`, `latest` | the release tag, after gates | stable |
| staging | `staging` | every push to `main` | the head of main |
| dev | none | your checkout | `pnpm dev`, no container |

`CAKE_VERSION=X.Y.Z` pins all three images; the channel only decides whether the
update check compares versions. A staging install sets `CAKE_CHANNEL=staging` and
leaves `CAKE_VERSION` empty, because a moving tag has no version to compare — and then
"update" means "redeploy the head of main", not "install a release".

### The deployment bundle

`.github/workflows/bundle.yml` publishes `cake-deploy-vX.Y.Z.tar.gz` beside every
release: `install.sh`, `compose.yaml`, `.env.example`. `install.sh` downloads it when
it is run outside a checkout. It is fetched over TLS and built from the release tag,
but there is no signature and no checksum file yet.

## The update check

The backend asks GitHub for `releases/latest` every fifteen minutes
(`UPDATE_CHECK_INTERVAL_MS`, `0` turns it off) and records the answer: what the
install runs from `CAKE_VERSION`, what the newest release is, whether the first is
behind the second, and how to apply it here. `GET /updates` returns the last answer
without touching the network; `POST /updates` forces a check, behind
`updates.manage`.

Two cases report `available: null` instead of guessing. A staging install tracks a
moving tag, so every merge would look like an update. A checkout has no `CAKE_VERSION`
to compare against. Both still record when they last checked.

Applying it is not something the backend does. The answer carries the sentence the
sidebar notice shows:

| `CAKE_DEPLOYMENT` | `instructions` |
| --- | --- |
| `compose` | back up the database, then `docker compose pull && docker compose up -d` on the host |
| `coolify` | redeploy the resource in Coolify: it pulls the new image and runs the migrations on start |

## What is not here

- Any way for the backend to apply an update itself. The 0.1.0 contract is a notice
  that tells the operator what to run; a host-side helper would be a privileged
  component with its own attack surface, and in Coolify mode the update path is a
  redeploy.
- Automated backups, restore, or the schema-migration policy that would make in-place
  rollback safe.
- Signature or checksum verification for the release bundle.
- Rootless Docker, or any isolation between Cake and the host it runs on beyond the
  socket proxy (see [The socket is root](#the-socket-is-root)).
- Multiple hosts, orchestration or rolling deploys. One host, one stack, per instance.
