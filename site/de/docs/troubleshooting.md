---
title: Fehlersuche
description: Start, Zertifikate, Provider, Tools, Terminals, Secrets und Upgrades von Cake diagnostizieren.
sidebar:
  order: 16
  label: Fehlersuche
---

Die meisten Prüfungen nutzen denselben Compose-Aufruf. Die ersten beiden lesen nur:

```bash
docker compose --env-file /var/lib/cake-harness/.env \
  -f /opt/cake-harness/compose.yaml ps

docker compose --env-file /var/lib/cake-harness/.env \
  -f /opt/cake-harness/compose.yaml logs app
```

Lass `--env-file` nicht weg: Erforderliche Werte wie `DOMAIN`, `STATE_DIR`, `POSTGRES_PASSWORD`, die Image-Referenzen und `CIPHERGATE_TOKEN` haben keine brauchbaren Compose-Standardwerte.

## Die App antwortet nicht

1. Prüfe mit `ps`, ob `app` läuft und `postgres` gesund ist.
2. Suche in `logs app` nach `Invalid environment configuration:`. Die Startvalidierung listet jeden fehlerhaften oder fehlenden Wert auf.
3. Prüfe `logs postgres` und `logs ciphergate`, wenn deren Abhängigkeiten noch nicht bereit sind.
4. Frage die öffentliche Health-Route aus dem App-Container heraus ab:

```bash
docker compose --env-file /var/lib/cake-harness/.env \
  -f /opt/cake-harness/compose.yaml exec -T app \
  node -e "fetch('http://127.0.0.1:8080/health').then(r => r.text().then(t => console.log(r.status, t)))"
```

Der Installer wartet beim ersten Start zwei Minuten auf denselben Endpunkt.

## Zertifikate werden nicht ausgestellt

- Prüfe, ob der A/AAAA-Eintrag der Domain auf diesen Server zeigt und `DOMAIN` nur diesen nackten Hostnamen enthält.
- Prüfe, ob Port 443 Traefik erreicht. Die Ausstellung per TLS-ALPN braucht 443; Port 80 übernimmt die HTTP-Umleitung.
- Suche in `logs traefik` nach dem Fehler des Certificate Resolvers.
- Prüfe `/var/lib/cake-harness/traefik/acme.json`. Traefik schreibt die Datei mit Modus `0600` und lehnt einen weiteren Modus ab. Lege sie nicht vorher mit großzügigen Rechten an.

Wenn du `acme.json` löschst, sind die Zertifikate von Traefik weg und müssen neu ausgestellt werden. Das ist kein erster Diagnoseschritt.

## Ein Agent hat keinen Provider-Zugang

Wenn kein Konto ein Modell bezahlen kann, antwortet Cake in den Worten von Settings → Providers:

1. Füge unter **Settings → Providers** ein Konto hinzu. Ein Key wird vor dem Speichern validiert; ein Provider ohne Lesezugriff, der einen Key beweisen kann, wird ungeprüft gespeichert.
2. Prüfe, ob das Modell im Tab **Models** erscheint und nicht deaktiviert ist, und ob seine Route mindestens ein Konto nennt.
3. Prüfe das Agent-Profil und den Modell-Override der Unterhaltung: ein unbekanntes Modell wird abgelehnt, nicht stillschweigend ersetzt.

Verwandte Fehler:

| Code | Bedeutung |
| --- | --- |
| `MODEL_NO_ACCOUNT` | Kein verbundenes Konto bietet das gewählte Modell mehr an |
| `MODEL_UNKNOWN` | Die Modellliste der Installation kennt das gewählte Modell nicht |
| `MODEL_DEACTIVATED` | Das Modell ist unter Settings → Providers → Models deaktiviert |
| `CAPABILITY_NOT_ALLOWED` | Ein Agent nennt einen Skill oder MCP-Server, den dieser Workspace nicht verknüpft |

## Ein Agent kann ein Tool nicht nutzen

Ein neuer Workspace braucht keinen Sync: Der Katalog wird beim Start aus der Registry gefüllt, und das globale **Build** startet mit allen Tools, die dort laufen können, wo die Unterhaltung läuft, während das globale **Plan** mit seinen rein lesenden Grants startet. Prüfe die Grants des Profils unter **Agents**: entweder ist **All tools available here** an, oder die einzelnen Tools sind angehakt.

Wenn du `read`, `write`, `edit` oder `bash` erwartest, prüfe zuerst, ob die Unterhaltung überhaupt in einem Environment läuft — ein Chat, der mit **Run in → Nowhere** gestartet wurde oder unter einem Projekt ohne Environment liegt, bietet nur die Tools ohne Umgebung. Nutze ein Projekt, das ein Environment nennt, oder starte die Unterhaltung auf einem. Der Agent von General hat keine Shell- und Datei-Tools, obwohl sein Environment existiert; URLs mit privaten Adressen lehnt `web_fetch` dort und überall sonst ab.

Tool-Aufrufe erscheinen im Transcript. Sieh dir den fehlgeschlagenen Aufruf an, statt seinen Ort aus der endgültigen Antwort zu schließen.

## Probleme bei der Anmeldung

- `429 auth.too_many_attempts`: zehn Fehlschläge von einer aufgelösten Adresse innerhalb von 15 Minuten. Warte auf `Retry-After`; ein Neustart von `app` löscht den Zähler im Speicher ebenfalls.
- `400 auth.invalid_password`: Nutze ein Passwort mit 12 bis 200 Zeichen.
- `401 auth.pending`: Schließe den ausstehenden Anmeldeschritt ab, etwa die TOTP-Prüfung.
- Kein Anmeldebildschirm: Prüfe, ob der Schritt zum ersten Owner im Installer durchgelaufen ist, und sieh dir seine Ausgabe und den Umgang mit `first-run-credentials` an.

Führe das Konto-Bootstrap nicht als Passwort-Reset aus: Ein Owner, der bereits ein Passwort hat, bleibt unverändert.

## Ein Terminal öffnet sich nicht

| Symptom | Ursache |
| --- | --- |
| `409 ENVIRONMENT_STOPPED` | Der Container des Environments läuft nicht |
| `409 TERMINAL_LIMIT_REACHED` | Der Container hat bereits `TERMINAL_MAX_SESSIONS` Sessions (Standard 8) |
| `409 TERMINAL_BUSY` oder Close-Code `4409` | Ein anderer Client ist mit dieser Session verbunden |
| Close-Code `4404` | Die Session ist weg, meist weil das Backend neu gestartet ist |
| Keine Umgebung für General verbunden | Starte das Backend neu, damit der Start die Umgebung von General repariert |

Öffne für einen zweiten Browser-Tab eine weitere Session. Verbinde dich erneut, um den aufbewahrten Scrollback wieder auszugeben. Dauerhafte Chats bedeuten keine dauerhaften Terminal-Sessions.

## Fehler im Secrets-Store

- Ein Startfehler des Backends zu CipherGate kann bedeuten, dass `CIPHERGATE_URL` und `CIPHERGATE_TOKEN` nicht beide gesetzt sind. Compose setzt beide in einer normalen Installation.
- Wenn der Store seinen Zustand nicht schreiben kann, prüfe die Besitzrechte von `/var/lib/cake-harness/ciphergate`. Der Dienst läuft als `1000:1000`, passend zu den Rechten, die der Installer setzt.
- Wenn sich ein gespeichertes Secret nicht entschlüsseln lässt, passt `gateway.key` möglicherweise nicht zu `gateway.db`. Stelle das passende Keyfile wieder her; eine Rotation verschlüsselt die Datenbank nicht neu.
- Nach dem Rotieren des Consumer-Keys `cake-backend` schreibst du das neue Token als `CIPHERGATE_TOKEN` in die `.env` und startest `app` neu.

Wenn Provider-Keys und TOTP-Einrichtungen nach einer Konfigurationsänderung unlesbar werden, deutet das auf einen geänderten `SECRET_KEY` hin. Stelle den ursprünglichen Wert aus einem sicheren Backup wieder her.

## Updates und Docker-Fehler

Eine Staging-Installation hat keine feste Version, ein Vergleich mit dem neuesten Release ergibt dort also keinen Sinn. Prüfe in Production `CAKE_VERSION`, `CAKE_CHANNEL` und `UPDATE_CHECK_INTERVAL_MS`. Ein Release-Hinweis spielt kein Update ein; nutze [Upgrade](../upgrading/).

Für die Diagnose des Update-Sockets auf dem Host:

```bash
systemctl status cake-updater.socket
journalctl -u 'cake-updater@*'
```

Das Backend erreicht Docker über `socket-proxy-rw`. Ein `403` von diesem Proxy heißt, dass ein Endpunkt deaktiviert ist. Container, exec, Images, Volumes, Netze, info und events sind aktiviert, nicht zusammenhängende administrative Endpunkte nicht.

Ein `504` von Traefik nach einer Netzwerkänderung kann heißen, dass sein Docker-Provider ein nicht erreichbares Netz gewählt hat. Compose pinnt den Provider auf `cake-edge`, um diese Abweichung zu vermeiden.
