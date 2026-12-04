#!/usr/bin/env bash
#
# Installs or updates one Cake instance on a host that already runs Docker.
#
# What this script is: a convenience wrapper around `docker compose` that generates the secrets
# exactly once, provisions the secrets store, creates the first admin account and starts the stack.
# What it is not: a host provisioner. It installs no packages, touches no firewall and no systemd
# unit, and does not care where the files live.
#
#   sudo ./install.sh --domain chat.example.com --with-proxy --acme-email you@example.com
#   sudo ./install.sh --version 0.2.0
#   ./install.sh --dry-run --with-proxy --domain chat.example.com
#
# Everything it writes lands in .env under the state directory and is never rewritten once it
# exists: the secrets in it are the deployment. Docker Engine and the Compose v2 plugin are
# requirements — docs/deployment.md says which versions and what a workspace costs.
#
set -euo pipefail

REPO="Tctcl/cake-harness"
INSTALL_DIR="${CAKE_INSTALL_DIR:-/opt/cake-harness}"
STATE_DIR="${CAKE_STATE_DIR:-/var/lib/cake-harness}"

DRY_RUN=false
VERSION="latest"
# Which release channel this install follows. `production` pins a released version; `staging` tracks the moving
# `staging` tag, which every merge to main overwrites. A `dev` install is a checkout and `pnpm dev`, not this script.
# Empty means "what this install already follows" (CAKE_CHANNEL in .env), and production for a first install: re-running
# the script without --channel must not quietly move a staging install onto releases.
CHANNEL=""
IMAGE=""
WORKSPACE_IMAGE=""
CIPHERGATE_IMAGE=""
DOMAIN="${CAKE_DOMAIN:-}"
SSH_HOST="${CAKE_SSH_HOST:-}"
SSH_PORT_RANGE="${CAKE_SSH_PORT_RANGE:-}"
ACME_EMAIL=""
ADMIN_USER="admin"
# Whether the bundled Traefik is part of the stack. Empty means "what this install already does"
# (CAKE_PROXY in .env), and no for a first install: a host that already runs a reverse proxy should
# not have a second one binding 80 and 443.
PROXY=""
PROFILE_ARGS=()

log() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}
step() { printf '\n== %s\n' "$*"; }

# Sets KEY=value in a file, replacing the line when it exists and appending it when it does not.
set_env() {
  local file=$1 key=$2 value=$3
  if grep -q "^$key=" "$file"; then
    sed -i "s|^$key=.*|$key=$value|" "$file"
  else
    printf '%s=%s\n' "$key" "$value" >>"$file"
  fi
}

# Everything that changes the host goes through this, so --dry-run is honest
# about the whole list instead of the parts a human remembered to guard.
run() {
  if [ "$DRY_RUN" = true ]; then
    printf '   would: %s\n' "$*"
  else
    "$@"
  fi
}

usage() {
  cat <<'EOF'
Installs or updates one Cake instance on a host that already runs Docker.

  --version X.Y.Z      release to install (default: latest)
  --channel NAME       production or staging (default: what the install already follows, else production)
  --with-proxy         also run the bundled Traefik on 80/443 with a Let's Encrypt certificate
  --no-proxy           leave the bundled proxy out, even if this install already runs it
  --domain HOST        hostname to serve; required with --with-proxy
  --acme-email ADDR    Let's Encrypt contact (default: admin@HOST)
  --admin-user NAME    username of the first admin, created once (default: admin)
  --ssh-host HOST      public hostname for workspace SSH (default: --domain, else DOMAIN from .env)
  --ssh-port-range N-M host ports for workspace SSH (default: 22000-22999)
  --dry-run            print the changes instead of making them
  -h, --help           this text
EOF
}

parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
    --version)
      VERSION="${2:-}"
      shift 2
      ;;
    --channel)
      CHANNEL="${2:-}"
      shift 2
      ;;
    --with-proxy)
      PROXY=true
      shift
      ;;
    --no-proxy)
      PROXY=false
      shift
      ;;
    --domain)
      DOMAIN="${2:-}"
      shift 2
      ;;
    --ssh-host)
      SSH_HOST="${2:-}"
      shift 2
      ;;
    --ssh-port-range)
      SSH_PORT_RANGE="${2:-}"
      shift 2
      ;;
    --acme-email)
      ACME_EMAIL="${2:-}"
      shift 2
      ;;
    --admin-user)
      ADMIN_USER="${2:-}"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) die "unknown argument: $1 (try --help)" ;;
    esac
  done
}

# Reads KEY's value from the install's .env, or nothing on a fresh host. A missing file has to be an empty answer: under
# `set -euo pipefail` a failing sed inside $( ) would otherwise end the whole script silently with its exit status.
env_value() {
  [ -f "$STATE_DIR/.env" ] || return 0
  sed -n "s/^$1=//p" "$STATE_DIR/.env" | tail -n1
}

is_hostname() {
  [[ $1 =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]
}

validate() {
  DOMAIN="${DOMAIN:-$(env_value DOMAIN)}"
  SSH_HOST="${SSH_HOST:-$(env_value CAKE_SSH_HOST)}"
  SSH_PORT_RANGE="${SSH_PORT_RANGE:-$(env_value CAKE_SSH_PORT_RANGE)}"
  ACME_EMAIL="${ACME_EMAIL:-$(env_value ACME_EMAIL)}"
  SSH_PORT_RANGE="${SSH_PORT_RANGE:-22000-22999}"
  SSH_HOST="${SSH_HOST:-$DOMAIN}"
  PUBLIC_URL="${PUBLIC_URL:-$(env_value PUBLIC_URL)}"

  if [ -z "$PROXY" ]; then
    PROXY="$(env_value CAKE_PROXY)"
    PROXY="${PROXY:-false}"
  fi

  if [ -z "$CHANNEL" ]; then
    CHANNEL="$(env_value CAKE_CHANNEL)"
    CHANNEL="${CHANNEL:-production}"
  fi

  case "$CHANNEL" in
  production | staging) ;;
  dev)
    die "a dev install is a checkout and \`pnpm dev\`; there is no container to install"
    ;;
  *) die "--channel must be production or staging, got: $CHANNEL" ;;
  esac

  # Staging is a moving tag, so a version would be a claim the channel cannot keep.
  if [ "$CHANNEL" = staging ] && [ "$VERSION" != latest ]; then
    die "--version does not apply to --channel staging, which follows the staging tag"
  fi

  [[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || $VERSION == latest ]] ||
    die "--version must be X.Y.Z or latest, got: $VERSION"

  if [ "$PROXY" = true ]; then
    [ -n "$DOMAIN" ] || die "--domain is required with --with-proxy: it is the hostname Traefik serves"
    is_hostname "$DOMAIN" ||
      die "--domain must be a bare hostname like chat.example.com, got: $DOMAIN"
    ACME_EMAIL="${ACME_EMAIL:-admin@$DOMAIN}"
  elif [ -n "$DOMAIN" ] && ! is_hostname "$DOMAIN"; then
    die "--domain must be a bare hostname like chat.example.com, got: $DOMAIN"
  fi

  if [ "$PROXY" = true ]; then
    PROFILE_ARGS=(--profile proxy)
  else
    PROFILE_ARGS=()
  fi

  [ -n "$SSH_HOST" ] || die "--ssh-host (or --domain) is required: it is the hostname workspace SSH answers on"
  is_hostname "$SSH_HOST" ||
    die "--ssh-host must be a bare hostname like chat.example.com, got: $SSH_HOST"
  [[ $SSH_PORT_RANGE =~ ^([0-9]{1,5})-([0-9]{1,5})$ ]] ||
    die "--ssh-port-range must be FIRST-LAST, got: $SSH_PORT_RANGE"
  local ssh_first="${BASH_REMATCH[1]}" ssh_last="${BASH_REMATCH[2]}"
  (( ssh_first >= 1 && ssh_last <= 65535 && ssh_first <= ssh_last )) ||
    die "--ssh-port-range must satisfy 1 <= FIRST <= LAST <= 65535, got: $SSH_PORT_RANGE"

  case "$(uname -m)" in
  x86_64 | amd64) ;;
  *) die "only linux/amd64 is published; this host reports $(uname -m)" ;;
  esac

  if [ "$DRY_RUN" = false ] && [ "$(id -u)" -ne 0 ]; then
    die "run as root: sudo $0 $*"
  fi
}

# Docker is a requirement, not something this script installs: distributing a package-manager
# repository for every distribution is a different job, and getting it wrong on a host somebody is
# logged into is worse than asking for it up front.
require_docker() {
  step "Docker"
  if docker compose version >/dev/null 2>&1; then
    log "found $(docker --version) with $(docker compose version --short)"
    return
  fi
  die "Docker Engine with the Compose v2 plugin is required: see https://docs.docker.com/engine/install/"
}

resolve_version() {
  if [ "$CHANNEL" = staging ]; then
    VERSION=staging
    return
  fi

  if [ "$VERSION" != latest ]; then
    return
  fi

  local resolved
  resolved="$(curl -fsSLI -o /dev/null -w '%{url_effective}' \
    "https://github.com/$REPO/releases/latest" 2>/dev/null)" ||
    die "cannot reach github.com to resolve the latest release; pass --version X.Y.Z"
  VERSION="${resolved##*/tag/v}"

  [[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
    die "could not read a version from $resolved; pass --version X.Y.Z"
}

# The three images this channel pulls. GHCR paths are lowercase; the GitHub slug is not.
resolve_images() {
  local registry tag
  registry="ghcr.io/${REPO,,}"
  tag="$VERSION"
  [ "$CHANNEL" = staging ] && tag=staging

  IMAGE="$registry:$tag"
  WORKSPACE_IMAGE="$registry/workspace:$tag"
  CIPHERGATE_IMAGE="$registry/ciphergate:$tag"
}

# The compose file goes next to the installer and stays there across upgrades; the state directory
# holds everything that must survive one. Both are configurable, and the defaults are the layout
# earlier installs already have.
fetch_bundle() {
  step "Files"

  local here
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

  run mkdir -p "$INSTALL_DIR"

  # A checkout of main has the files beside the script, and that is the only way a staging install
  # gets them: nothing tags a staging commit, so there is no bundle to download.
  if [ -f "$here/compose.yaml" ]; then
    log "using the compose file beside this script ($here)"
    if [ "$here" != "$INSTALL_DIR" ]; then
      run install -m 0755 "$here/install.sh" "$INSTALL_DIR/install.sh"
      run install -m 0644 "$here/compose.yaml" "$INSTALL_DIR/compose.yaml"
      run install -m 0644 "$here/.env.example" "$INSTALL_DIR/.env.example"
    fi
    return
  fi

  if [ "$CHANNEL" = staging ]; then
    die "a staging install has no bundle to download: run this from a checkout of main"
  fi

  local url="https://github.com/$REPO/releases/download/v$VERSION/cake-deploy-v$VERSION.tar.gz"
  log "downloading $url"
  if [ "$DRY_RUN" = true ]; then
    printf '   would: download and unpack into %s\n' "$INSTALL_DIR"
    return
  fi

  local tmp
  tmp="$(mktemp -d)"
  curl -fsSL "$url" -o "$tmp/bundle.tar.gz" || {
    rm -rf "$tmp"
    die "cannot download $url"
  }
  tar -xzf "$tmp/bundle.tar.gz" -C "$INSTALL_DIR" --no-same-owner
  rm -rf "$tmp"
  chmod 0755 "$INSTALL_DIR/install.sh"
}

prepare_state() {
  step "State directory"
  log "$STATE_DIR"
  run mkdir -p "$STATE_DIR/traefik" "$STATE_DIR/workspaces" "$STATE_DIR/backups"
  run chmod 0750 "$STATE_DIR"
}

# What .env records as the running version: the release, or nothing for staging, which follows a moving tag and has no
# version to compare against. The backend refuses anything that is not X.Y.Z, so "staging" must not reach it.
env_version() {
  if [ "$CHANNEL" = staging ]; then printf ''; else printf '%s' "$VERSION"; fi
}

write_env() {
  step "Environment"
  local env_file="$STATE_DIR/.env"

  if [ -f "$env_file" ]; then
    log "keeping the existing $env_file (secrets are never regenerated)"
  else
    log "writing $env_file"
    if [ "$DRY_RUN" = false ]; then
      local password secret_key trust_proxy=false
      password="$(openssl rand -hex 32)"
      secret_key="$(openssl rand -hex 32)"
      [ "$PROXY" = true ] && trust_proxy=true
      (
        umask 077
        cat >"$env_file" <<EOF
INSTALL_DIR=$INSTALL_DIR
STATE_DIR=$STATE_DIR
DOMAIN=$DOMAIN
CAKE_PROXY=$PROXY
CAKE_SSH_HOST=$SSH_HOST
CAKE_SSH_PORT_RANGE=$SSH_PORT_RANGE
# Where a browser reaches this install; unset, it falls back to https://$DOMAIN. An MCP sign-in returns here.
PUBLIC_URL=$PUBLIC_URL
ACME_EMAIL=$ACME_EMAIL
CAKE_BIND=127.0.0.1
CAKE_HTTP_PORT=8080
POSTGRES_DB=cake
POSTGRES_USER=cake
POSTGRES_PASSWORD=$password
CAKE_VERSION=$(env_version)
CAKE_CHANNEL=$CHANNEL
CAKE_IMAGE=$IMAGE
CAKE_WORKSPACE_IMAGE=$WORKSPACE_IMAGE
CAKE_CIPHERGATE_IMAGE=$CIPHERGATE_IMAGE
# True when something in front terminates TLS. Set by the first install and left alone after that.
TRUST_PROXY=$trust_proxy
# Seals the second-factor secrets. Regenerating it makes every enrolled authenticator unreadable.
SECRET_KEY=$secret_key
EOF
      )
    fi
  fi

  # Rewritten every run, so re-running with --channel or --with-proxy switches what the stack runs. An .env from
  # before these keys existed gains them here.
  if [ "$DRY_RUN" = false ]; then
    set_env "$env_file" CAKE_VERSION "$(env_version)"
    set_env "$env_file" CAKE_CHANNEL "$CHANNEL"
    set_env "$env_file" CAKE_IMAGE "$IMAGE"
    set_env "$env_file" CAKE_WORKSPACE_IMAGE "$WORKSPACE_IMAGE"
    set_env "$env_file" CAKE_CIPHERGATE_IMAGE "$CIPHERGATE_IMAGE"
    set_env "$env_file" CAKE_PROXY "$PROXY"
    set_env "$env_file" CAKE_SSH_HOST "$SSH_HOST"
    set_env "$env_file" CAKE_SSH_PORT_RANGE "$SSH_PORT_RANGE"
    [ -n "$DOMAIN" ] && set_env "$env_file" DOMAIN "$DOMAIN"
    [ -n "$ACME_EMAIL" ] && set_env "$env_file" ACME_EMAIL "$ACME_EMAIL"
    # Traefik terminates TLS, so the bundled proxy always implies TRUST_PROXY=true. The other direction is left alone:
    # a reverse proxy of your own also needs it, and this script cannot tell whether one is there.
    if [ "$PROXY" = true ]; then
      set_env "$env_file" TRUST_PROXY true
    fi
  fi
}

# Secrets that exist exactly once (the first admin password, the CipherGate admin key), root-only. Appended, never
# rewritten, so a later run cannot erase what an earlier one recorded.
CREDENTIALS_FILE="$STATE_DIR/first-run-credentials"

record_credential() {
  (
    umask 077
    printf '%s: %s\n' "$1" "$2" >>"$CREDENTIALS_FILE"
  )
}

# Every compose call goes through here, including the ones --dry-run only describes, so the printed command is the one
# that would have run.
compose() {
  if [ "$DRY_RUN" = true ]; then
    printf '   would: docker compose --env-file %s -f %s %s %s
'       "$STATE_DIR/.env" "$INSTALL_DIR/compose.yaml" "${PROFILE_ARGS[*]:-}" "$*"
    return 0
  fi

  docker compose --env-file "$STATE_DIR/.env" -f "$INSTALL_DIR/compose.yaml" "${PROFILE_ARGS[@]}" "$@"
}

# The secrets store. Nothing about it is pre-required: the keyfile is generated here, `init` creates the
# database and the admin consumer, and a reader consumer is created for the backend. The admin key is
# printed once and never stored; the reader key goes into .env, which is why the whole stack needs exactly
# one bootstrap secret of its own.
#
# The keyfile is the root of trust for every value in the store: whoever can read it can read every
# secret. It is generated once and never rotated by this script, because rotating it does not re-encrypt
# anything.
provision_secrets() {
  step "Secrets store"
  local data_dir="$STATE_DIR/ciphergate"
  local env_file="$STATE_DIR/.env"
  local consumer="cake-backend"
  # Compose interpolates the whole file before it runs a single service, and the app service requires
  # CIPHERGATE_TOKEN with `:?`. Until the consumer below exists there is no real key, so these two CLI
  # calls carry a placeholder in the environment, which takes precedence over the env file.
  local pending_token="not-created-yet"

  run mkdir -p "$data_dir"
  run chown 1000:1000 "$data_dir"
  run chmod 0700 "$data_dir"

  if [ -f "$data_dir/gateway.key" ]; then
    log "keeping the existing $data_dir/gateway.key"
  else
    log "generating $data_dir/gateway.key — back it up separately from the database"
    if [ "$DRY_RUN" = false ]; then
      (
        umask 077
        head -c 32 /dev/urandom | base64 >"$data_dir/gateway.key"
      )
      chown 1000:1000 "$data_dir/gateway.key"
      chmod 0600 "$data_dir/gateway.key"
    fi
  fi

  if [ -f "$data_dir/gateway.db" ]; then
    log "keeping the existing $data_dir/gateway.db"
  else
    log "initialising the database"
    if [ "$DRY_RUN" = false ]; then
      local admin_key
      admin_key="$(CIPHERGATE_TOKEN="$pending_token" compose run --rm --no-deps --entrypoint gateway ciphergate init | tail -n1)"
      # The store keeps no copy, so this is the only one. It goes into the root-only credentials file next to the first
      # admin password, for the operator to move into a password manager and then delete.
      record_credential "CipherGate admin API key" "$admin_key"
      log "admin API key written to $CREDENTIALS_FILE (move it somewhere safe, then delete the file)"
    fi
  fi

  if grep -q '^CIPHERGATE_TOKEN=' "$env_file" 2>/dev/null; then
    log "keeping the existing backend consumer key"
  else
    log "creating the backend reader consumer ($consumer)"
    if [ "$DRY_RUN" = false ]; then
      local token
      if ! token="$(CIPHERGATE_TOKEN="$pending_token" compose run --rm --no-deps --entrypoint gateway ciphergate consumer add "$consumer" | tail -n1)"; then
        die "could not create the '$consumer' consumer — if it already exists, rotate it with 'docker compose exec ciphergate gateway consumer rotate-key $consumer' and write the key into $env_file as CIPHERGATE_TOKEN"
      fi
      (
        umask 077
        set_env "$env_file" CIPHERGATE_TOKEN "$token"
      )
    fi
  fi
}

start_stack() {
  step "Stack"
  if [ "$PROXY" = true ]; then
    log "with the bundled proxy: https://$DOMAIN (once DNS points here and 443 is open)"
  else
    log "without the bundled proxy: the app is published on what CAKE_BIND:CAKE_HTTP_PORT says in $STATE_DIR/.env"
  fi
  compose pull --quiet
  compose up -d --remove-orphans
}

# Two minutes: the first boot runs every schema migration, and Postgres and the secrets store come up before the app.
wait_for_app() {
  local _
  for _ in $(seq 1 60); do
    if compose exec -T app node -e "fetch('http://127.0.0.1:8080/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))" >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  die "the app did not answer /health within two minutes; see: docker compose -f $INSTALL_DIR/compose.yaml logs app"
}

# The one account. Cake is single-user, so without this row nobody can sign in at all. The password is generated here
# and handed to the app on stdin; it is written only to the root-only credentials file. An owner that already has a
# password is left alone.
bootstrap_admin() {
  step "First admin"
  if [ "$DRY_RUN" = true ]; then
    printf '   would: create the admin account %s and write its password to %s\n' "$ADMIN_USER" "$CREDENTIALS_FILE"
    return
  fi

  wait_for_app

  local password outcome
  password="$(openssl rand -base64 33 | tr -d '/+=\n' | cut -c1-28)"
  outcome="$(printf '%s\n' "$password" | compose exec -T app node dist/bootstrap-admin.js "$ADMIN_USER")" ||
    die "could not create the admin account: $outcome"

  case "$outcome" in
  created)
    record_credential "Admin username" "$ADMIN_USER"
    record_credential "Admin password" "$password"
    log "created the admin account '$ADMIN_USER'; its password is in $CREDENTIALS_FILE"
    ;;
  exists) log "the admin account already has a password; nothing changed" ;;
  *) die "unexpected answer from bootstrap-admin: $outcome" ;;
  esac
}

summary() {
  step "Done"
  log "channel:   $CHANNEL"
  log "version:   $VERSION"
  log "files:     $INSTALL_DIR (compose.yaml, install.sh)"
  log "state:     $STATE_DIR (.env, ciphergate/, workspaces/, backups/)"
  log "secrets:   $STATE_DIR/ciphergate — back gateway.key up separately from gateway.db"
  if [ -f "$CREDENTIALS_FILE" ]; then
    log "sign-in:   $CREDENTIALS_FILE (root only; move its contents to a password manager, then delete it)"
  fi
  if [ "$PROXY" = true ]; then
    log "url:       https://$DOMAIN (once DNS points here and 80/443 are open)"
  else
    log "url:       http://127.0.0.1:8080 from this host; put a reverse proxy in front for anything else"
  fi
  log "ssh:       $SSH_HOST, TCP ports $SSH_PORT_RANGE"
  cat <<EOF

Next:
  - back up the database before the first update:
      docker compose --env-file $STATE_DIR/.env -f $INSTALL_DIR/compose.yaml \\
        exec -T postgres pg_dump -U cake cake > cake-\$(date +%F).sql
  - copy the secrets keyfile somewhere safe, away from the database: without it the store's
    contents cannot be decrypted, and a copy beside the database is one leak away from
    handing over every credential
  - update: $INSTALL_DIR/install.sh --version X.Y.Z  (the same command with an older version
    is not a rollback once a migration has run; restore the dump instead)
EOF
  if [ "$PROXY" = true ]; then
    cat <<EOF
  - allow 80/tcp and 443/tcp inbound for the bundled proxy
EOF
  fi
  cat <<EOF
  - allow TCP $SSH_PORT_RANGE inbound for workspace SSH
EOF
}

main() {
  parse_args "$@"
  validate "$@"
  log "installing Cake $CHANNEL $VERSION into $INSTALL_DIR"
  require_docker
  resolve_version
  resolve_images
  fetch_bundle
  prepare_state
  write_env
  provision_secrets
  start_stack
  bootstrap_admin
  summary
}

main "$@"
