---
title: Modell verbinden
description: Nutze den API-Key eines Anbieters, ein Modell auf deiner Hardware oder ein Coding-Tool, das du schon hast.
---

Es gibt drei Wege, und du kannst sie nebeneinander nutzen.

## Der API-Key eines Anbieters

Das klappt von jedem Gerät, auch wenn dein Computer aus ist.

1. Erstelle auf der Website deines Anbieters einen API-Key. Cake unterstützt Anthropic, OpenAI, Google, DeepSeek, OpenRouter und OpenCode Go.
2. Öffne in Cake **Settings** und dann **API keys**.
3. Wähle **Add key**, füge den Key ein und wähle **Test key**.
4. Wähle **Save key**.

![Die Seite für API-Keys in den Einstellungen](/docs/api-keys.png)

Der Key wird auf dem Server verschlüsselt. Nach dem Speichern zeigt Cake nur noch die letzten vier Zeichen.

:::note
Anbieter rechnen nach Verbrauch ab. Setz auf ihrer Website ein Ausgabenlimit, wenn es das gibt. Ein Chat-Abo wie ChatGPT Plus enthält meistens keinen API-Key.
:::

## Ein Modell auf deiner eigenen Hardware

Das ist der Weg für Ollama, llama.cpp, vLLM und alles andere, das wie die OpenAI-API funktioniert.

1. Öffne **Settings**, dann **API keys**, und geh nach unten zu den Endpoints.
2. Wähle **Add endpoint** und eine Vorlage wie **Ollama**.
3. Prüfe die Adresse und trag die Namen deiner Modelle ein.
4. Wähle **Save endpoint**.

:::caution
Diese Adresse öffnet der Cake-Server, nicht dein Computer. `127.0.0.1` klappt nur, wenn das Modell auf demselben Rechner läuft wie Cake und Cake nicht in Docker steckt. Sonst brauchst du eine Adresse, die der Server erreicht.
:::

## Ein Coding-Tool auf deinem Computer

Nutzt du schon ein Coding-Tool, kann Cake es für dich starten. Das Tool behält seine eigene Anmeldung, dein Abo gilt also weiter. Cake kennt OpenCode, Claude Code, Codex, Antigravity, GitHub Copilot, Grok und Gemini.

1. Installiere das Tool auf deinem Computer und melde dich dort einmal an.
2. [Verbinde den Computer](/de/docs/connect-computer/) mit Cake.
3. Wähle am Textfeld diesen Computer und dann das Tool aus.

Dein Computer muss dafür eingeschaltet sein.
