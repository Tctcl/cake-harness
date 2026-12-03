---
title: Provider
description: Einen Key für jeden von pi-ai unterstützten Modell-Provider hinzufügen, seine Modelle für einen Workspace freigeben und sehen, welche Keys vor dem Speichern geprüft werden.
sidebar:
  order: 6
  label: Provider
---

Cake spricht über `@earendil-works/pi-ai` mit Modell-Providern und bietet jeden Provider an, den diese Bibliothek mitbringt. Du fügst einen Key einmal unter **Settings → Credentials** hinzu; ein Workspace wählt danach, welche dieser Logins er ausgeben darf.

## Was hinzugefügt werden kann

Die meisten Provider laufen über einen API-Key: Anthropic, OpenAI, Google, OpenRouter, DeepSeek, Groq, Mistral, xAI, Together, Fireworks, Cerebras, Moonshot, Z.AI, Qwens Token-Pläne, MiniMax, Xiaomi, Cloudflare, Amazon Bedrock, Google Vertex, Azure, OpenCode und weitere. Die Liste auf der Credentials-Seite entsteht aus der installierten pi-ai-Version, ein Upgrade kann also Provider mitbringen, ohne dass Cake sich ändert.

Zwei Provider werden mit Begründung aufgeführt und lassen sich noch nicht hinzufügen:

- **OpenAI Codex** funktioniert nur per Anmeldung; pi-ai bietet dafür keinen API-Key.
- **TypeSafe** liefert in pi-ai strukturierte Classifier, keine Chat-Modelle für einen Agent.

## Welche Einstellungen ein Provider braucht

Ein Login besteht aus einem Namen, dem Key und — nur wo der Provider es verlangt — nicht-geheimen Einstellungen:

| Einstellung | Provider | Bedeutung |
| --- | --- | --- |
| Base URL | alle, bei Azure Pflicht | Anfragen dieses Logins an ein Gateway, einen Proxy oder einen regionalen Endpunkt schicken statt an die Adresse des Providers |
| Region | Amazon Bedrock | Die AWS-Region, aus der die Modelle kommen |
| Project, Location | Google Vertex | Google-Cloud-Projekt und Region |
| Account ID | Cloudflare Workers AI und AI Gateway | Das Cloudflare-Konto |
| Gateway ID | Cloudflare AI Gateway | Das AI Gateway, über das Anfragen laufen |
| Deployment | Azure | Der Deployment-Name, wenn die Ressource für alle Modelle einen nutzt |

Die Einstellungen werden beim Speichern validiert: Eine Base URL muss `http(s)` sein, ohne Zugangsdaten, Query oder Fragment, und reines `http` ist nur für eine Loopback-Adresse erlaubt. Ein Key wird nie wieder angezeigt: Er wird mit dem Secret-Box-Key der Installation verschlüsselt und von keiner Route zurückgegeben.

## Wie ein Key geprüft wird

Cake prüft einen Key gegen seinen Provider, bevor es ihn speichert, und nutzt dafür den günstigsten Lesezugriff, der genauso authentifiziert wie die Modelle — eine Modellliste bei OpenAI- und Anthropic-kompatiblen APIs, einen Key- oder Konto-Endpunkt bei OpenCode, OpenRouter und Hugging Face. Ein abgelehnter Key, ein Key ohne Abdeckung durch den Plan und ein nicht erreichbarer Provider werden unterschiedlich gemeldet, denn nur zwei davon liegen bei dir.

Wo es keinen solchen Lesezugriff gibt — Bedrocks Bearer-Token, Azures Deployment, ein Copilot-Token — wird der Key **ungeprüft** gespeichert statt abgelehnt. Das ist Absicht: Eine falsche Vermutung über einen Endpunkt darf niemals einen Key ablehnen, den der Provider akzeptiert.

## Modelle

Ein hinzugefügter Key lädt die Modelle, die sein Provider anbietet, aus dem installierten pi-ai-Katalog: Kontextfenster, Output-Limit, Preise pro Million Token und ob das Modell denkt. Der Tab **Providers** eines Workspace erlaubt die Modelle, die seine Agents wählen dürfen, oder alle Modelle. **Refresh from providers** liest den Katalog neu ein, sodass ein Modell oder Preis aus einem pi-ai-Upgrade ohne erneute Key-Eingabe erscheint.

Modell-IDs sind provider-qualifiziert (`anthropic/claude-sonnet-5`, `openrouter/anthropic/claude-sonnet-5`), damit zwei Provider mit gleichnamigem Modell auseinanderbleiben. Der Key eines Agent muss zum Provider seines Modells gehören; Cake lehnt die Kombination beim Speichern des Profils ab, statt bei der ersten Nachricht zu scheitern.

## Abos und OAuth

pi-ai kennt auch Abo-Anmeldungen — unter anderem Claude Pro/Max, ChatGPT, SuperGrok, GitHub Copilot, Kimi Code, OpenRouter und Radius. Cake startet sie noch nicht: Der Ablauf braucht eine wartende Login-Sitzung im Backend und einen Credential-Store, in den ein erneuerter Token zurückgeschrieben werden kann. Bis dahin werden diese Provider mit Begründung aufgeführt; ein API-Key ist der Weg, sie zu nutzen.

## Was die Usage-Anzeige zeigt

Die Usage-Anzeige listet eine Zeile pro Provider und Abrechnungsart. Zwei Keys auf einem Provider sind zwei Logins und teilen sich eine Zeile; ein Abo-Kontingent und ein Key pro Token teilen sich nie eine Zeile, denn die Dollar eines Plans und der Listenpreis eines Keys sind verschiedene Währungen. Die Zähler werden aus dem Usage-Ledger summiert, das einen Eintrag pro Modellaufruf festhält; bevor ein Workspace etwas ausgegeben hat, stehen sie auf null, und eine Null heißt „nicht erfasst“, nie „kostenlos“.
