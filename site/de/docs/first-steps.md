# Erste Schritte

Sobald dein Hub läuft, richtest du in wenigen Minuten deinen Admin-Zugang ein, hinterlegst Modelle, koppelst deinen PC per Klick und startest die ersten Projekt-Audits.

---

## 1. Admin-Account anlegen (Bootstrap)

Öffne die URL deines Hubs (z. B. `https://cake.example.com` oder `http://127.0.0.1:3100`).

Solange noch kein Nutzer in der Datenbank existiert, zeigt Cake automatisch den Bootstrap-Dialog:

1. Wähle einen Admin-Benutzernamen (2–64 Zeichen: Buchstaben, Ziffern, `_`, `.`, `-`) und ein starkes Passwort (mindestens 8 Zeichen).
2. Nach dem Absenden wird der erste Nutzer (`isAdmin: true`) angelegt und direkt über ein HTTPS-Session-Cookie angemeldet.

Freunde oder Teammitglieder lädst du später unter **Settings -> Account -> Invites** per Einladungslink ein.

---

## 2. Modelle einbinden: OpenCode Go, API-Keys oder lokales Ollama

In Cake lassen sich Flatrate-Coding-Abos, Pay-as-you-go-API-Keys und kostenlose lokale Endpunkte frei kombinieren. Öffne dazu **Settings**:

- **API-Keys (`Settings -> API keys`):** Hinterlege Keys für **Anthropic**, **OpenAI**, **Google (Gemini)**, **OpenRouter** oder **OpenCode Go**. Jeder Key wird pro Nutzer mit HKDF + AES-256-GCM verschlüsselt gespeichert und erscheint niemals im Klartext in Logs oder Transkripten.
- **OpenCode Go (`opencode-go`):** Für Flatrate-Pools offener Coding-Modelle (DeepSeek V4.1 Flash, GLM-5.3, Kimi, Qwen, MiniMax) hinterlegst du deinen OpenCode-Go-Key unter **API keys** oder nutzt `opencode acp` auf einem gekoppelten PC-Worker. Kontingent und Gegenwert siehst du unter **Learning -> Subscriptions**.
- **Lokales Ollama / `llama.cpp` / vLLM (`Settings -> Endpoints`):** Wähle eines der integrierten Presets wie **Ollama** (`http://127.0.0.1:11434/v1`), **llama.cpp** (`http://127.0.0.1:8080/v1`) oder **vLLM** (`http://127.0.0.1:8000/v1`). Lokale Endpunkte benötigen keinen API-Key und erfassen `$0` direkte Kosten.

---

## 3. PC-Kopplung mit einem Klick in Electron

Wenn du die **Cake Desktop**-App (`@cake/desktop`) nutzt, brauchst du keinen CLI-Befehl zum Koppeln:

1. Öffne in Cake Desktop den Bereich **Environments**.
2. Klicke auf **Pair this PC**.
3. Die Desktop-App zieht automatisch einen Einmal-Code vom Hub, tauscht Ed25519-Schlüssel über ausgehendes `wss://` aus, pinnt den Public Key des Hubs und verbindet den eingebetteten PC-Worker.

In der Rechtematrix der Umgebung kannst du anschließend `Read`, `Write`, `Shell`, `Browser (CDP)`, `Desktop (GUI)`, `Network` und `MCP` gezielt freischalten – oder den Worker jederzeit mit **Revoke** entziehen.

---

## 4. Empfohlene MCP-Presets verbinden

Cake unterstützt sowohl **Remote-HTTP-MCP-Server** (pro Nutzer unter **Settings -> MCP Servers**) als auch **über den Worker gebrückte Localhost-MCP-Server** (wie Ghosthands auf `127.0.0.1`).

Unter **Settings -> Linked MCP Servers** füllst du die Felder mit einem Klick auf **Use preset** direkt über die **Recommended MCP**-Vorlagen:

| Preset | Endpunkt | Zweck |
| --- | --- | --- |
| **Companion Dash (`cake-dash`)** | Konfiguriert via `CAKE_DASH_MCP_URL` (z. B. `https://dash.tctcl.de/mcp`) | Marken, Projekte, Commitments und Compose-Deployments (`Personal Dash` oder `Business Dash` je nach Instanzprofil). |
| **Context7** | `https://mcp.context7.com/mcp` | Immer aktuelle Framework- und Bibliotheksdokumentation. |
| **GitHub** | `https://api.githubcopilot.com/mcp/` | Repositories, Pull Requests, Issues und CI-Checks. |

Klicke auf **Use preset**, füge bei Bedarf das Bearer-Token des jeweiligen Servers ein, speichere und prüfe mit **Test** die erkannten Tools.

---

## 5. `/audit-projects` und `/verify` ausführen

Cake bringt zwei sofort einsatzbereite Slash-Workflows mit:

- **`/audit-projects`** *(Projekt-Triage am ersten Tag)*: Im **Plan**-Modus auf einem gekoppelten Worker-Root ausführen. Cake durchsucht Repositories (`git status`, letzte Commits, `README.md`, Build-Manifeste, `TODO`/`FIXME`), verteilt günstige parallele Subagenten-Audits, speichert Prioritäten (`p0`–`p3`, `archive`, `delete`) und Commitments per `cake_upsert_project` und erzeugt ein interaktives HTML-Artifact als **Project Triage & Commitments Board**.
- **`/verify`** *(4-stufige autonome QA)*: Vor jedem Release oder Deployment ausführen. Cake prüft Statik & Secret-Hygiene (Stufe 1), Unit-/Vertrags- und Sacred-Zone-Invarianten (Stufe 2), Live-App & Browser-E2E via NOCA/Playwright bei Desktop- (`1280×840`) und Mobile-Viewport (`390×844`) (Stufe 3) sowie parallele Multi-Persona-Reviews inklusive interaktivem HTML-**QA Scorecard Artifact** (Stufe 4).

---

## Nächste Schritte

- Überblick über die [5 Screens und die Architektur](architecture.md)
- Lies [Sicherheit & Die 4 Sacred Zones](security.md), bevor du `Browser`, `Desktop` oder `Shell` freigibst
