---
title: Troubleshooting
description: Diagnose Cake startup, certificates, providers, tools, terminals, secrets, and upgrades.
sidebar:
  order: 16
  label: Troubleshooting
---

Most checks use the same Compose invocation. These first two are read-only:

```bash
docker compose --env-file /var/lib/cake-harness/.env \
  -f /opt/cake-harness/compose.yaml ps

docker compose --env-file /var/lib/cake-harness/.env \
  -f /opt/cake-harness/compose.yaml logs app
```

Do not omit `--env-file`: required values such as `DOMAIN`, `STATE_DIR`, `POSTGRES_PASSWORD`, the image references, and `CIPHERGATE_TOKEN` do not have usable Compose defaults.

## The app does not answer

1. Check whether `app` is running and `postgres` is healthy with `ps`.
2. Inspect `logs app` for `Invalid environment configuration:`. Startup validation lists each bad or missing value.
3. Check `logs postgres` and `logs ciphergate` if their dependencies are not ready.
4. Query the public health route from inside the app container:

```bash
docker compose --env-file /var/lib/cake-harness/.env \
  -f /opt/cake-harness/compose.yaml exec -T app \
  node -e "fetch('http://127.0.0.1:8080/health').then(r => r.text().then(t => console.log(r.status, t)))"
```

The installer waits two minutes for this same endpoint on a first boot.

## Certificates do not issue

- Confirm the domain's A/AAAA record points to this server and `DOMAIN` contains only that bare hostname.
- Confirm port 443 reaches Traefik. TLS-ALPN issuance needs 443; port 80 handles the HTTP redirect.
- Inspect `logs traefik` for the certificate resolver error.
- Check `/var/lib/cake-harness/traefik/acme.json`. Traefik writes it with mode `0600` and refuses a wider mode. Do not pre-create it with permissive permissions.

Removing `acme.json` discards the certificates Traefik holds and forces re-issuance. Do not treat that as the first diagnostic step.

## An agent has no provider access

Cake answers in Settings → Providers's own words when no account can pay for a model:

1. Add an account under **Settings → Providers**. A key is validated before it is stored; a provider with no read that can prove a key is stored unverified.
2. Check that the model appears on the **Models** tab and is not deactivated, and that its route names at least one account.
3. Check the agent profile and the conversation's model override: an unknown model is refused, not silently replaced.

Related errors:

| Code | Meaning |
| --- | --- |
| `MODEL_NO_ACCOUNT` | No connected account offers the selected model any more |
| `MODEL_UNKNOWN` | The install's model list does not offer the selected model |
| `MODEL_DEACTIVATED` | The model is deactivated in Settings → Providers → Models |
| `CAPABILITY_NOT_ALLOWED` | An agent names a skill or MCP server this workspace does not link |

## An agent cannot use a tool

A new workspace needs no sync: the catalog is filled from the registry at startup, and the global **Build** starts with every tool that can run where the conversation runs, while the global **Plan** starts with its read-only grants. Check the profile's grants under **Agents**: either **All tools available here** is on, or the individual tools are ticked.

If `read`, `write`, `edit`, or `bash` is expected, check that the conversation runs in an environment at all — a chat started with **Run in → Nowhere**, or one filed under a project with no environment, offers only the environment-free tools. Use a project that names an environment, or start the conversation on one. General's agent has no shell or file tools even though its environment exists; private-address URLs are refused by `web_fetch` there and anywhere else.

Tool calls appear in the transcript. Inspect the failed call rather than inferring its location from the final response.

## Sign-in problems

- `429 auth.too_many_attempts`: ten failures from one resolved address within 15 minutes. Wait for `Retry-After`; restarting `app` also clears the in-memory counter.
- `400 auth.invalid_password`: use a password from 12 through 200 characters.
- `401 auth.pending`: finish the pending sign-in step, such as TOTP verification.
- No login screen: check whether the installer's first-owner step completed and inspect its output and `first-run-credentials` handling.

Do not re-run account bootstrap as a password reset: an owner that already has a password is left unchanged.

## A terminal will not open

| Symptom | Cause |
| --- | --- |
| `409 ENVIRONMENT_STOPPED` | The workspace container is not running |
| `409 TERMINAL_LIMIT_REACHED` | The container already has `TERMINAL_MAX_SESSIONS` sessions (default 8) |
| `409 TERMINAL_BUSY` or close code `4409` | Another client is attached to that session |
| Close code `4404` | The session is gone, commonly because the backend restarted |
| No environment attached for General | Restart the backend so startup repairs General's environment |

Create another session for a second browser tab. Reattach to replay retained scrollback. Chat durability does not imply terminal-session durability.

## Secrets-store failures

- A backend startup error about CipherGate can mean `CIPHERGATE_URL` and `CIPHERGATE_TOKEN` are not both set. Compose supplies both for a normal install.
- If the store cannot write its state, check ownership of `/var/lib/cake-harness/ciphergate`. The service runs as `1000:1000`, matching the installer's ownership.
- If a stored secret cannot be decrypted, `gateway.key` may not match `gateway.db`. Restore the matching keyfile; rotating it does not re-encrypt the database.
- After rotating the `cake-backend` consumer key, put the new token in `.env` as `CIPHERGATE_TOKEN` and restart `app`.

Provider keys and TOTP enrolments becoming unreadable after a configuration change points to a changed `SECRET_KEY`. Restore the original value from a secure backup.

## Updates and Docker errors

A staging install has no fixed version, so a newest-release comparison is not meaningful. On production, check `CAKE_VERSION`, `CAKE_CHANNEL`, and `UPDATE_CHECK_INTERVAL_MS`. A release notice does not apply an update; use [Upgrading](../upgrading/).

For host update-socket diagnostics:

```bash
systemctl status cake-updater.socket
journalctl -u 'cake-updater@*'
```

The backend reaches Docker through `socket-proxy-rw`. A `403` from that proxy means an endpoint is disabled. Containers, exec, images, volumes, networks, info, and events are enabled; unrelated administrative endpoints are not.

A Traefik `504` after a network change can mean its Docker provider selected an unreachable network. Compose pins the provider to `cake-edge` to avoid that mismatch.
