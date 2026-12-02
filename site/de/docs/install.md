---
title: Cake installieren
description: Cake aus einem Release installieren oder dem Staging-Channel mit einem Installer-Skript folgen.
sidebar:
  order: 3
  label: Installation
---

Dasselbe Skript installiert und aktualisiert Cake. Eine Production-Installation löst ein Release auf und pinnt es. Eine Staging-Installation folgt dem beweglichen Image-Tag, das aus jedem Push auf `main` gebaut wird.

## Production

Für die schnellste Installation ersetzt du den Beispiel-Hostnamen und führst aus:

```bash
curl -fsSL https://github.com/Tctcl/cake-harness/releases/latest/download/install.sh | sudo bash -s -- --domain cake.example.com
```

Wenn du das Skript ansehen willst, bevor du es als root ausführst, lade es zuerst herunter:

```bash
curl -fsSL https://github.com/Tctcl/cake-harness/releases/latest/download/install.sh -o install.sh
less install.sh
sudo bash install.sh --domain cake.example.com --acme-email you@example.com
```

`--acme-email` ist standardmäßig `admin@` gefolgt von deiner Domain. Die Standardversion ist `latest`, die der Installer zu einem konkreten Release `X.Y.Z` auflöst, bevor er die Image-Konfiguration schreibt.

## Staging

Für Staging gibt es kein getaggtes Release-Bundle. Führe den Installer aus einem Checkout von `main` aus:

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness
sudo bash deploy/install.sh --channel staging --domain staging.example.com --acme-email you@example.com
```

Der Installer baut dasselbe flache Installationsverzeichnis aus `deploy/` und `infrastructure/` zusammen, das ein Release-Bundle liefert. Die Staging-App des Projekts läuft unter `https://cake.tctcl.de`; für eine eigene Installation nimmst du deinen eigenen Hostnamen.

Development ist kein Installations-Channel. Ein Checkout nutzt stattdessen die Development-Befehle des Repositories, und `--channel dev` wird abgelehnt.

## Flags des Installers

| Flag | Bedeutung |
| --- | --- |
| `--version X.Y.Z` | Release, das installiert wird. Standard ist `latest`; `X.Y.Z` und `latest` werden akzeptiert. Nicht zusammen mit `--channel staging` gültig. |
| `--channel production\|staging` | Channel, dem gefolgt wird. Standard ist der bereits in `.env` eingetragene Channel, bei einer Erstinstallation `production`. |
| `--domain HOST` | Nackter Hostname, unter dem Cake erreichbar ist. Bei einer Erstinstallation erforderlich. |
| `--acme-email ADDR` | Kontaktadresse für Let's Encrypt. Standard ist `admin@HOST`, wenn eine Domain angegeben ist. |
| `--admin-user NAME` | Benutzername für das erste Owner-Konto. Standard ist `admin`; wird nur einmal angelegt. |
| `--dry-run` | Gibt die Änderungen aus, ohne sie vorzunehmen. Braucht kein root. |
| `-h`, `--help` | Gibt die Nutzung aus. |

Wenn du den Installer ohne `--channel` erneut ausführst, bleibt der vorhandene Channel erhalten. Eine Staging-Installation wechselt also nicht stillschweigend zu Production.

## Was der Installer macht

Jeder Schritt ist idempotent:

1. Channel, Version, Domain, Architektur und Rechte prüfen.
2. Release sowie Produkt-, Workspace- und Secrets-Store-Image auflösen.
3. Docker aus dem apt-Repository von Docker installieren, wenn Compose nicht verfügbar ist.
4. Das Deployment-Bundle nach `/opt/cake-harness` legen.
5. `/var/lib/cake-harness` mit den Verzeichnissen `traefik`, `workspaces` und `backups` anlegen.
6. Die Gruppe `cake-updater` mit gid `1001` und das Laufzeitverzeichnis `/run/cake` anlegen.
7. `/var/lib/cake-harness/.env` einmalig schreiben, mit generierten Secrets für Datenbank und Verschlüsselung. Bei späteren Läufen nur die Einstellungen für Channel, Version und Images aktualisieren.
8. Das Keyfile des Secrets-Store erzeugen, seine Datenbank initialisieren und den Reader-Consumer `cake-backend` anlegen.
9. Die Images ziehen und Compose mit `--remove-orphans` starten.
10. Bis zu zwei Minuten auf den Endpunkt `/health` der App warten und dann das erste Owner-Konto mit generiertem Passwort anlegen.
11. Die systemd-Unit `cake-updater.socket` installieren und aktivieren.
12. Installierte Version, Pfade, Ort der Zugangsdaten und URL ausgeben.

## Zugangsdaten beim ersten Start

Die Datei `/var/lib/cake-harness/first-run-credentials`, die nur root lesen kann, enthält Benutzername und Passwort des ersten Owners sowie den Admin-API-Key des Secrets-Store:

```bash
sudo cat /var/lib/cake-harness/first-run-credentials
```

Übernimm diese Werte in einen Passwort-Manager und lösche die Datei. Ein erneuter Lauf des Installers setzt kein vorhandenes Owner-Passwort zurück, rotiert das Datenbankpasswort nicht und erzeugt keine Verschlüsselungsschlüssel neu.

Sichere `/var/lib/cake-harness/ciphergate/gateway.key` getrennt von der zugehörigen Datenbank. Mit dem Keyfile lässt sich jeder Wert im Secrets-Store entschlüsseln.

## Netzwerk fertig einrichten

Richte den A/AAAA-Eintrag der Domain auf den Server und erlaube `80/tcp` und `443/tcp` (bei Bedarf zusätzlich `22/tcp`). Sobald Traefik das Zertifikat hat, öffnest du `https://deine-domain` und machst mit den [Ersten Schritten](../first-steps/) weiter.
