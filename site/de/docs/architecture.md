---
title: Architektur
description: Referenz für die Compose-Dienste, Docker-Netze, den Tool-Pfad im Workspace, Images und den Zustand auf der Platte.
sidebar:
  order: 17
  label: Architektur
---

Eine Cake-Installation ist ein Host, eine Domain und ein Compose-Projekt. Traefik beendet TLS; die Cake-App liefert Browser-Oberfläche und API unter derselben Origin aus. Environment-Container legt das Backend dynamisch an, sie stehen nicht als Compose-Dienste in der Datei.

## Anfrage- und Dienstübersicht

```text
                              :80 / :443
                                  |
                            +-----------+
internet ------------------>|  Traefik  |
                            +-----------+
                                  | cake-edge
                                  v
                         Cake app, port 8080
                       Fastify + browser interface
                       /       |         \
             cake_db   /        |          \  cake_secrets (internal)
          (internal)  /         |           \
                     v          |            v
                 Postgres       |        Secrets store
                                |        REST on 8400; UI off
                 +--------------+--------------+
                 |                             |
          cake_api-rw                    cake-workspaces
                 |                             |
       read-write socket proxy          workspace containers
                 |                        pi-env tool daemon
                 v                        browser terminals
       /var/run/docker.sock

Traefik -> read-only socket proxy -> /var/run/docker.sock
```

Postgres speichert den Zustand der Plattform und die pi-durable-Unterhaltungen. Die App nutzt den Proxy mit Schreibrechten, um Environment-Container anzulegen und Terminals zu verbinden. Tools in einer Unterhaltung, die in einem Environment läuft, laufen über dessen pi-env-Daemon; sie laufen nicht im Backend und brauchen keine veröffentlichten Container-Ports.

## Compose-Dienste

| Dienst | Image | Rolle |
| --- | --- | --- |
| `traefik` | `traefik:v3.8` | Veröffentlicht 80/443, leitet auf HTTPS um, holt Let's-Encrypt-Zertifikate |
| `socket-proxy-ro` | `tecnativa/docker-socket-proxy` | Rein lesende Sicht auf containers/networks/info/events für Traefik; `POST` deaktiviert |
| `socket-proxy-rw` | `tecnativa/docker-socket-proxy` | Begrenzter Zugriff des Backends auf Container, exec, Images, Volumes und Netze |
| `postgres` | `postgres:19-alpine` | Dauerhafte Unterhaltungen und Tabellen der Plattform |
| `ciphergate` | `${CAKE_CIPHERGATE_IMAGE}` | Verschlüsselter Secrets-Store in einem internen Netz |
| `app` | `${CAKE_IMAGE}` | Fastify und die kompilierte Browser-Oberfläche des Produkts unter einer Origin |

Die App braucht kein CORS und keine zweite Routing-Tabelle, weil Browser-Oberfläche und API dieselbe Origin nutzen. Die Dokumentation liegt im Verzeichnis `site/` des Repositories und wird von tctcl.de gerendert; sie gehört weder zu diesem Compose-Stack noch zum Produkt-Image.

## Netze

| Compose-Netz | Docker-Name | Mitglieder und Zweck |
| --- | --- | --- |
| `edge` | `cake-edge` | Traefik und App; die einzige eingehende Web-Route |
| `db` | `cake_db` | App und Postgres; `internal: true` |
| `api-ro` | `cake_api-ro` | Traefik und sein rein lesender Docker-Proxy |
| `api-rw` | `cake_api-rw` | App und ihr Docker-Proxy mit Schreibrechten |
| `workspaces` | `cake-workspaces` | App und dynamisch angelegte Workspace-Container |
| `secrets` | `cake_secrets` | App und Secrets-Store; `internal: true` |

Ein Workspace tritt `cake-workspaces` bei und erreicht dort die App. Weder `db` noch eines der Docker-API-Netze oder `secrets` kommt hinzu.

Compose setzt sowohl `WORKSPACE_NETWORK=cake-workspaces` als auch `WORKSPACE_BACKEND_URL=http://app:8080`. Das Backend lehnt eine Konfiguration mit nur einem von beiden ab. Der Workspace nutzt diese Verbindung für seinen Backend-Dokumentfluss; die Ausführung von Tools passiert weiterhin lokal über pi-env.

Der Docker-Provider von Traefik ist ausdrücklich auf `cake-edge` gepinnt. Container-Labels nehmen Dienste ins Routing auf, und die Regel der App passt auf `Host(${DOMAIN})` am HTTPS-Einstiegspunkt.

## Umfang des Docker-Sockets

Der rein lesende Proxy erlaubt nur die Zugriffe, die Traefik braucht. Der Proxy mit Schreibrechten aktiviert containers, exec, images, volumes, networks, info, events, `POST` und start/stop/restart. Swarm, secrets, configs, plugins, nodes, sessions und system bleiben aus.

Keiner der beiden Socket-Proxies liegt in `edge` oder `cake-workspaces`. So bleibt der Docker-API-Zugriff von den Workspace-Containern fern. Die Fähigkeit zum Schreiben ist auf dem Host trotzdem gleichwertig zu root; das Filtern von Endpunkten ersetzt weder Rootless Docker noch eine Isolationsgrenze für privilegierte Container.

## Zustand und Code auf dem Host

```text
/opt/cake-harness/                 deployment code, replaced by upgrades
  compose.yaml
  install.sh
  updater.sh
  cake-updater.socket
  cake-updater@.service
  .env.example

/var/lib/cake-harness/             state, preserved by upgrades
  .env                             generated once, mode 0600
  traefik/acme.json                Let's Encrypt state, mode 0600
  ciphergate/gateway.db            secrets-store database
  ciphergate/gateway.key           root of trust for stored secrets
  workspaces/<id>/                 workspace container state
  backups/
  updater.log                      update helper output
  first-run-credentials            remove after saving the generated credentials

/run/cake/updater.sock             root:cake-updater, mode 0660
```

Postgres ist die Ausnahme beim bind-gemounteten Zustand. Sein benanntes Volume heißt `cake_postgres-data` und ist nach `/var/lib/postgresql` gemountet; nutze `pg_dump` für logische Backups, keine Kopie eines laufenden Verzeichnisses.

Der Secrets-Store läuft als uid/gid `1000:1000`. Sein `gateway.key` verschlüsselt die Werte in `gateway.db`; sichere das Keyfile getrennt von der Datenbank.

## Update-Socket

Der Installer aktiviert `cake-updater.socket`. Systemd nimmt eine Verbindung an und startet `cake-updater@.service`, der den Update-Helper auf dem Host ausführt. Versionen werden als strenge semantische Versionen validiert, bevor der Installer läuft, und die Ausgabe wird an `updater.log` angehängt.

Der Socket nimmt eine Anfrage `UPDATE X.Y.Z` an und liefert Start- und Fortschrittsmeldungen sowie Erfolgs- oder Fehlerausgaben. Das Backend steuert diesen Socket derzeit nicht; Upgrades sind ausdrückliche Läufe des Installers auf dem Host.

## Images und Channels

Drei eigene Images werden für `linux/amd64` veröffentlicht:

```text
ghcr.io/tctcl/cake-harness             product: Fastify + product browser interface
ghcr.io/tctcl/cake-harness/workspace   workspace tools and pi-env environment
ghcr.io/tctcl/cake-harness/ciphergate  secrets store
```

| Channel | Tags | Quelle |
| --- | --- | --- |
| Production | `X.Y.Z`, `X.Y` und das bewegliche `latest` | Veröffentlichtes Release |
| Staging | Bewegliches `staging` | Jeder Push auf `main` |
| Development | Kein veröffentlichtes Install-Tag | Lokaler Checkout |

Der Installer löst das `latest` in Production zu einem konkreten `X.Y.Z` auf und hält diese Version fest. Staging hat bewusst keine feste `CAKE_VERSION`.
