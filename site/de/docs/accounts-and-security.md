---
title: Konten und Sicherheit
description: Anmeldung mit einem Owner, Sessions, TOTP, verschlüsselte Provider-Konten und Docker-Zugriff in Cake betreiben.
sidebar:
  order: 14
  label: Konten und Sicherheit
---

Cake installiert sich als System mit genau einem Owner. Der Installer legt das Owner-Konto an, aktiviert die Anmeldung per Passwort und schreibt die generierten Zugangsdaten in die First-Run-Datei, die nur root lesen kann. Eine Mehrbenutzer-Betriebsart, Rollen und eine Admin-Seite gibt es nicht: Der Owner ist das einzige Konto, und jede Route braucht seine Session.

## Passwörter und Sessions

Passwörter haben 12 bis 200 Zeichen und werden mit `scrypt` gehasht, mit einem Salt pro Passwort und einem zeitkonstanten Vergleich. Unbekannte Benutzernamen und falsche Passwörter führen zur selben Fehlermeldung bei der Anmeldung.

Das Session-Cookie heißt `cake_session` und ist `HttpOnly`, `SameSite=Lax` und auf `/` beschränkt. Das Compose-Setup für Production setzt `TRUST_PROXY=true`, deshalb bekommen HTTPS-Anfragen hinter Traefik ein `Secure`-Cookie.

Session-Tokens sind 32 zufällige Bytes in base64url; gespeichert wird nur ihr SHA-256-Hash. Sessions gelten 30 Tage und verlängern sich bei Aktivität. Abmelden, Passwortänderungen und Änderungen an der Kontosicherheit beenden die betroffenen Sessions.

## Anmelde-Drosselung

Zehn fehlgeschlagene Anmeldungen von derselben aufgelösten Client-Adresse innerhalb von 15 Minuten ergeben `429 auth.too_many_attempts` mit einer `Retry-After`-Antwort. Der Zähler liegt im Speicher: Der einzelne Backend-Prozess setzt ihn durch, ein Neustart des Backends löscht ihn.

`TRUST_PROXY=true` ist hinter Traefik wichtig. Ohne diesen Wert werden weitergeleitete Client-Adressen nicht vertraut, und mehrere Clients teilen sich einen Zähler.

## Zwei-Faktor-Authentifizierung per TOTP

TOTP aktivierst du unter **Settings → Account**:

1. Füge die angezeigte URI `otpauth://` in einem Authenticator hinzu.
2. Gib einen aktuellen sechsstelligen Code zurück, um die Einrichtung zu bestätigen.
3. Halte den Authenticator für künftige Anmeldungen bereit.

Cake nutzt TOTP nach RFC 6238 mit einer Periode von 30 Sekunden und einem Schritt akzeptierter Abweichung. Das Konto ist erst geschützt, wenn der Bestätigungscode stimmt. Zum Abschalten des zweiten Faktors ist das Passwort nötig.

TOTP-Secrets sind mit AES-256-GCM verschlüsselt, mit dem aus `SECRET_KEY` abgeleiteten Key. Ein Datenbank-Dump allein gibt den zweiten Faktor deshalb nicht preis. Halte `SECRET_KEY` stabil; ersetzt du ihn, werden vorhandene Einrichtungen unlesbar.

Ob jede Anmeldung einen zweiten Faktor braucht, ist ein Schalter unter **Settings → Account** ("Require two-factor sign-in"). Er lässt sich jederzeit einschalten, ohne jemanden auszusperren: Ein Konto ohne Authenticator wird bei der nächsten Anmeldung zuerst zur Einrichtung geführt und kommt vorher an nichts anderes heran.

## Provider-Konten

Provider-Secrets werden vor dem Speichern validiert und im Ruhezustand verschlüsselt. Konten gelten für die ganze Installation: eines, das du unter **Settings → Providers** hinzufügst, kann einen Aufruf in jedem Projekt bezahlen, und die Route jedes Modells entscheidet, welches Konto zahlt. In einen Projekt oder ein Profil wird nichts kopiert. GitHub-, MCP- und Web-Search-Keys sind etwas anderes und liegen unter **Settings → Keys**.

Derselbe `SECRET_KEY` schützt die gespeicherten Provider-Secrets. Geht er verloren oder rotierst du ihn ohne Migration, werden sie unlesbar. Sichere die Umgebungsdatei der Installation und beschränke den Zugriff darauf.

## Secrets-Store

Der Compose-Stack betreibt einen Secrets-Store in einem internen Docker-Netz. Nur das Backend tritt diesem Netz bei; es wird kein Host-Port veröffentlicht, und der Listener für seine Browser-Oberfläche ist deaktiviert.

Zwei verschiedene Keys sind wichtig:

- `/var/lib/cake-harness/ciphergate/gateway.key` ist die Vertrauenswurzel für die Werte im Store. Sichere es **getrennt** von `gateway.db`.
- `CIPHERGATE_TOKEN` in `/var/lib/cake-harness/.env` ist der Bootstrap-Key des Reader-Consumers für das Backend.

Der Admin-Key des Store wird nur bei der Initialisierung ausgegeben und in `first-run-credentials` festgehalten. Übernimm ihn in einen Passwort-Manager und lösche die Datei.

Den Reader-Key des Backends rotierst du mit:

```bash
docker compose --env-file /var/lib/cake-harness/.env \
  -f /opt/cake-harness/compose.yaml exec ciphergate \
  gateway consumer rotate-key cake-backend
```

Schreibe den erhaltenen Wert als `CIPHERGATE_TOKEN` in die `.env` und starte dann `app` neu.

## Docker-Zugriff ist gleichwertig zu root

Nur die beiden Socket-Proxies mounten `/var/run/docker.sock`. Traefik bekommt eine rein lesende Sicht; das Backend bekommt die Container-, Exec-, Image-, Volume- und Netzwerk-Operationen, die es braucht, um Projekte bereitzustellen. Keiner der beiden Proxies tritt dem öffentlichen Edge-Netz oder das Projekt-Netzen bei.

Das verringert versehentliche und unpassende API-Nutzung. Es ist **keine** Isolationsgrenze zum Host: Das Backend kann bewusst Container anlegen, und das Anlegen von Docker-Containern ist gleichwertig zu root. Projekt-Container erreichen die Proxies über ihre normalen Netze nicht, aber wer den Docker-API-Zugriff des Backends steuert, kann den Host beeinflussen. Rootless Docker gehört nicht zu dieser Installation.
