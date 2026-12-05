---
title: Provider
description: Ein Konto für jeden von pi-ai unterstützten Modell-Provider hinzufügen, seine Modelle in einer Liste zusammenführen und sehen, welche Secrets vor dem Speichern geprüft werden.
sidebar:
  order: 6
  label: Provider
---

Cake spricht über `@earendil-works/pi-ai` mit Modell-Providern und bietet jeden Provider an, den diese Bibliothek mitbringt. Du fügst ein Konto einmal unter **Settings → Providers** hinzu — einen Key oder eine Anmeldung —, und seine Modelle landen in der einen Liste der Installation. Welches Konto einen Aufruf bezahlt, entscheidet die Route des Modells, nicht ein Projekt.

## Was hinzugefügt werden kann

Die meisten Provider laufen über einen API-Key: Anthropic, OpenAI, Google, OpenRouter, DeepSeek, Groq, Mistral, xAI, Together, Fireworks, Cerebras, Moonshot, Z.AI, Qwens Token-Pläne, MiniMax, Xiaomi, Cloudflare, Amazon Bedrock, Google Vertex, Azure, OpenCode und weitere. Die Liste im Tab **Accounts** entsteht aus der installierten pi-ai-Version, ein Upgrade kann also Provider mitbringen, ohne dass Cake sich ändert. Zwei Provider kennen gar keinen API-Key — **OpenAI Codex** und **GitHub Copilot** funktionieren nur per Anmeldung —, und der Tab startet diesen Ablauf für dich.

## Welche Einstellungen ein Provider braucht

Ein Login besteht aus einem Namen, dem Key und — nur wo der Provider es verlangt — nicht-geheimen Einstellungen:

| Einstellung | Provider | Bedeutung |
| --- | --- | --- |
| Base URL | alle, bei Azure Pflicht | Anfragen dieses Logins an ein Gateway, einen Proxy oder einen regionalen Endpunkt schicken statt an die Adresse des Providers |
| Region | Amazon Bedrock | Die AWS-Region, aus der die Modelle kommen |
| Projekt, Location | Google Vertex | Google-Cloud-Projekt und Region |
| Account ID | Cloudflare Workers AI und AI Gateway | Das Cloudflare-Konto |
| Gateway ID | Cloudflare AI Gateway | Das AI Gateway, über das Anfragen laufen |
| Deployment | Azure | Der Deployment-Name, wenn die Ressource für alle Modelle einen nutzt |

Die Einstellungen werden beim Speichern des Kontos validiert: Eine Base URL muss `http(s)` sein, ohne Zugangsdaten, Query oder Fragment, und reines `http` ist nur für eine Loopback-Adresse erlaubt. Ein Secret wird nie wieder angezeigt: Es wird mit dem Secret-Box-Key der Installation verschlüsselt und von keiner Route zurückgegeben.

## Wie ein Key geprüft wird

Cake prüft einen Key gegen seinen Provider, bevor es ihn speichert, und nutzt dafür den günstigsten Lesezugriff, der genauso authentifiziert wie die Modelle — eine Modellliste bei OpenAI- und Anthropic-kompatiblen APIs, einen Key- oder Konto-Endpunkt bei OpenCode, OpenRouter und Hugging Face. Ein abgelehnter Key, ein Key ohne Abdeckung durch den Plan und ein nicht erreichbarer Provider werden unterschiedlich gemeldet, denn nur zwei davon liegen bei dir.

Wo es keinen solchen Lesezugriff gibt — Bedrocks Bearer-Token, Azures Deployment, ein Copilot-Token — wird der Key **ungeprüft** gespeichert statt abgelehnt. Das ist Absicht: Eine falsche Vermutung über einen Endpunkt darf niemals einen Key ablehnen, den der Provider akzeptiert.

## Modelle

Ein hinzugefügtes Konto lädt die Modelle, die sein Provider anbietet, aus dem installierten pi-ai-Katalog: Kontextfenster, Output-Limit, Preise pro Million Token und ob das Modell denkt. Die Modelle aller Konten werden zu einer installationsweiten Liste zusammengeführt — ein Modell, das zwei Konten anbieten, ist eine Zeile —, und der Tab **Models** sagt, welche Konten es bezahlen können und in welcher Reihenfolge. Ein Modell ohne Route wird einem Agent nicht angeboten.

Der Key eines Modells ist `vendor:slug`, damit zwei Provider mit gleichnamigem Modell auseinanderbleiben und Schreibweisen zwischen Katalogen zusammengeführt statt verdoppelt werden. Ein Agent nennt ein Modell aus dieser Liste; Cake lehnt ein unbekanntes Modell beim Speichern des Profils ab, statt bei der ersten Nachricht zu scheitern.

## Wenn ein Provider „warte“ sagt

Das **Rate Limit** eines Providers und das **aufgebrauchte Kontingent** eines Plans werden unterschiedlich behandelt, weil sie nicht dasselbe sind. Eine Antwort `Rate limit exceeded` mit einem Reset eine Minute später ist eine Pause: Cake wartet auf diesen Reset — mit etwas Jitter, damit gemeinsam gedrosselte Sessions nicht im Gleichschritt zurückkommen — und fragt erneut, bis zu fünf Minuten pro Aufruf. Ein aufgebrauchtes Kontingent, ein Usage-Limit-Fehler oder ein Reset Stunden später wird sofort abgelehnt, und der Satz sagt, welches von beiden es war: *rate-limited, retry in 45 s* oder *out of allowance*. Ein Run zu stoppen beendet das Warten sofort.

Sechs Sessions auf einem Key reichten, um den Unterschied zu zeigen: der erste Burst wurde 45 Sekunden gedrosselt, und vorher scheiterten alle mit „out of allowance“, obwohl im Plan noch reichlich übrig war.

## Abos und Anmeldungen

pi-ai kennt auch Abo-Anmeldungen — unter anderem Claude Pro/Max, ChatGPT, SuperGrok, GitHub Copilot, Kimi Code, OpenRouter und Radius. Cake startet die zwei Abläufe, die diese Provider brauchen: einen **Paste**-Ablauf (**Anthropic**, **OpenAI Codex**), bei dem die Seite die Authorize-URL zeigt und du den Code einfügst, den der Provider anzeigt, und einen **Device**-Ablauf (**GitHub Copilot**, **xAI**), bei dem die Seite einen Code für die Adresse des Providers zeigt und wartet, bis er antwortet. Ein Ablauf läuft nach fünfzehn Minuten ab und ist einmal verwendbar. Einen Token, den der Provider später nicht mehr akzeptiert, setzt das Konto auf **needs re-auth**; das Konto erneut hinzuzufügen räumt das auf.

## Umbenennen und Ausgaben

Der Name eines Kontos ist nur ein Name für dich: Der Stift auf seiner Zeile benennt es direkt um, und sonst ändert sich nichts — Key, Modelle und Route bleiben, wie sie sind.

Jede Zeile zeigt außerdem, was das Konto in diesem Monat gekostet hat, gelesen aus dem Usage-Ledger: die Summe und für wie viele Aufrufe sie steht. Wo die Kosten eines Abos der äquivalente API-Preis statt einer Rechnung sind, nennt die Zeile zusätzlich, wie viel dieser Summe geschätzt ist — ein exakter Betrag und eine Schätzung werden also nie als dieselbe Zahl dargestellt.

## Was die Usage-Anzeige zeigt

Die Usage-Anzeige listet eine Zeile pro Provider und Abrechnungsart. Zwei Keys auf einem Provider sind zwei Logins und teilen sich eine Zeile; ein Abo-Kontingent und ein Key pro Token teilen sich nie eine Zeile, denn die Dollar eines Plans und der Listenpreis eines Keys sind verschiedene Währungen. Die Zähler werden aus dem Usage-Ledger summiert, das einen Eintrag pro Modellaufruf festhält; bevor ein Projekt etwas ausgegeben hat, stehen sie auf null, und eine Null heißt „nicht erfasst“, nie „kostenlos“.
