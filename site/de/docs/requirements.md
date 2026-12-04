---
title: Voraussetzungen
description: Server, Architektur, DNS-Einträge und Ports, die eine Cake-Installation braucht.
sidebar:
  order: 2
  label: Voraussetzungen
---

Cake ist für einen frischen Server mit einem Cake-Stack ausgelegt. Es ist kein Cluster, kein Multi-Tenant-Dienst und kein Zusatz zu einem vorhandenen Reverse Proxy.

## Host

| Punkt | Anforderung |
| --- | --- |
| Betriebssystem | Ein frisch installierter Ubuntu-Server |
| Architektur | `linux/amd64`; veröffentlichte Images gibt es nur für amd64 |
| Docker | Wird vom Installer installiert, wenn `docker compose version` noch nicht funktioniert |
| Zugriff | Root über `sudo` für Installation und Upgrades |
| Provider | Ein API-Key für einen von `pi-ai` unterstützten Provider, z. B. OpenCode Go, Anthropic oder OpenAI |

Der Installer prüft `uname -m` und lehnt andere Architekturen als amd64 ab. Er liest `/etc/os-release` und warnt bei anderen Distributionen als Ubuntu; diese Systeme brauchen unter Umständen ein anderes Docker-Repository.

Eine feste Mindestgröße für die Platte gibt es nicht. Rechne mit Platz für die drei eigenen Images, Workspace-Dateien, Postgres, Secrets und Logs. Der Code liegt in `/opt/cake-harness`, veränderlicher Zustand in `/var/lib/cake-harness` und Postgres im benannten Volume `cake_postgres-data`.

## Domain und DNS

Wähle einen nackten Hostnamen wie `cake.example.com`. Lege einen A- oder AAAA-Eintrag an, der auf den Server zeigt, bevor du ein Zertifikat anforderst. Traefik fordert ein Zertifikat für den Hostnamen in `DOMAIN` an; DNS richtet es nicht für dich ein.

## Ports

| Port | Zweck |
| --- | --- |
| `22/tcp` | SSH-Administration, falls du sie nutzt |
| `80/tcp` | HTTP, auf HTTPS umgeleitet |
| `443/tcp` | HTTPS und Let's-Encrypt-Validierung per TLS-ALPN |
| `22000-22999/tcp` | SSH in Environments, standardmäßig; der konfigurierte `CAKE_SSH_PORT_RANGE`, falls geändert |

Nur Traefik veröffentlicht die Web-Ports. Jeder Environment-Container veröffentlicht einen festen Host-Port aus dem konfigurierten Bereich für SSH; Ports von Development-Servern werden nicht einzeln veröffentlicht. Postgres und der Secrets-Store veröffentlichen keine Host-Ports. Agent-Tools sprechen mit dem pi-env-Daemon im Container des Environments, ohne dass für jedes Tool ein Port geöffnet wird.

Die Zertifikatsausstellung nutzt **TLS-ALPN**, Port 443 muss also Traefik erreichen. Port 80 wird weiterhin für die übliche Umleitung von HTTP auf HTTPS gebraucht. Öffne den gesamten konfigurierten SSH-Portbereich in der Firewall des Servers und erlaube Clients, `CAKE_SSH_HOST` auf diesen Ports zu erreichen.

## Bewusst manuelle Schritte

Der Installer ändert weder `sshd_config` noch deine Firewall. Härte SSH selbst und gib dann die Ports frei, die du brauchst. Ein Skript, das die SSH-Einstellungen auf der Maschine ändert, an der du gerade arbeitest, kann dich aussperren.

Mitgliedschaft in der Gruppe `docker` ist gleichwertig zu root. Ein normales Konto mit `sudo` ist für Dateibesitz und einen Audit-Trail nützlich, aber es ist keine Sicherheitsgrenze für Docker.
