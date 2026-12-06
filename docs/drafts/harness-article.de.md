---
title: Gleiches Modell, anderer Harness
description: Was die Ergebnisse eines Agenten über lange Sessions wirklich bewegt — und was ich dabei falsch hatte.
tags: [agents, prompts, context, evaluation]
status: staging
---

<!-- Entwurf. Nicht veröffentlicht: tctcl.de rendert Blogposts aus der eigenen Content-Collection. -->

Zwei Harnesses, ein Modell, und 20 Punkte Unterschied zwischen ihnen. Das war die Zahl, nach der ich Cakes Prompt-System neu durchdacht habe.

Sie kommt aus einer Arbeit, die Terminal-Bench in diesem Jahr auditiert hat: Nach der Reparatur auf Version 2.1 bewegte sich die Accuracy um mehr als zehn Punkte, und Leaderboard-Plätze verschoben sich um bis zu drei Ränge. Interessanter ist eine Randnotiz. Allein eine längere Wall-Clock-Grenze hat bei einem Modell eine 20-Punkte-Lücke zwischen zwei Harnesses geschlossen und bei einem anderen eine 30-Punkte-Lücke auf 5 gedrückt. Gleiches Modell, gleiche Tasks. Jemand hat ein Timeout geändert.

Eine zweite Arbeit hat das kontrolliert gemacht: 35 aufeinanderfolgende Releases der Qwen Code CLI, Modell festgenagelt, je 50 SWE-bench-Verified-Tasks, zweimal pro Release. Die Qualität bewegte sich. Die Autoren ziehen einzelne Pull Requests bis zu messbaren Ausschlägen nach. Ihr erster Satz ist, dass Leute nach Harness-Updates Regressionen melden und dann das Modell beschuldigen.

Genau deshalb interessiert mich das. Das Modell kann ich nicht ändern. Den Kram drumherum schon.

## Neun Regeln, und eine, die ich zurückgenommen habe

Das Lesen hat Cake gemacht. Ich habe es auf 30 Papers und Engineering-Posts angesetzt, die zwei Repos klonen lassen, die sich zu lesen lohnen, und es gebeten, vor jedem Vorschlag erst mal zu messen, was Cake selbst an ein Modell schickt. Zurück kamen eine Quellentabelle, ein Entwurf — und der nützliche Teil: drei Korrekturen an Behauptungen, die ich schon angefangen hatte zu wiederholen.

Zwei davon stehen hier drin. Die Regeln auch, jeweils mit der Studie dahinter und damit, wie viel Gewicht ich ihnen gebe.

### 1. Context ist ein Budget, kein Eimer

Chroma hat 18 Modelle getestet, auch Frontier-Modelle, mit Aufgaben so einfach wie „finde einen Fakt in einem langen Input“ und „schreibe Wörterreihen nach“. Jedes Modell wurde unzuverlässiger, je länger der Input, und zwar nicht in einer sauberen Kurve. Anthropic sagt dasselbe von der anderen Seite: es gibt ein Attention-Budget, und jedes Token gibt etwas davon aus.

Echte Agent-Instruktionen sind weit weg von minimal. Ein Benchmark aus 50 Produktions-Agenten fand Prompts mit durchschnittlich 1.723 Wörtern, bis zu 15.630, und 11,9 Constraints im Schnitt. Ich lese das als Warnung, nicht als Ziel.

### 2. Mechanismen schlagen Prosa

Das stärkste Ergebnis im Stapel hat mit Prompts nichts zu tun. Ein Audit von Code-RL-Umgebungen fand, dass **22,4% von 49 untersuchten SWE-bench-Verified-Tasks einen Patch akzeptieren, der sich anders verhält als der Gold-Patch** — Docker-verifiziert, nicht geschätzt. Gegen einen stärkeren Angreifer waren es 57,8%. Modelle kamen durch die hackbaren Tasks 28,6 Punkte häufiger als durch vergleichbare Tasks desselben Schwierigkeitsgrads.

Eine Begleitarbeit argumentiert, dass sich die alte Intuition bei Coding-Agents umgedreht hat: eine Lösung zu verifizieren ist inzwischen schwerer, als sie zu produzieren, und jeder Verifier ist nur ein Proxy für das, was jemand eigentlich wollte.

Wenn ich mich also dabei erwische, „behaupte nie, dass etwas funktioniert, ohne es zu prüfen“ zu schreiben, halte ich an und frage, was das erzwingen würde. Ein Satz im Prompt ist ein Wunsch. Ein Gate ist eine Regel.

### 3. Instruktionen werden befolgt, Repo-Overviews nicht

Diese hier hat mich eine Annahme gekostet. Eine Studie über `AGENTS.md`-Dateien, über SWE-bench-Tasks und über Repos mit selbstgeschriebenen Context-Dateien, fand **keine allgemeine Verbesserung der Task-Erfolgsrate, bei über 20% höheren Inferenzkosten**. Die Instruktionen in diesen Dateien wurden gut befolgt. Repo-Overviews — die „worum geht es in dieser Codebase“-Absätze, die jede Anleitung empfiehlt — haben nichts gebracht.

Eine zweite, unabhängige Ablation zieht eine Grenze: über zwei Agenten und 288 bewertete Runs hat die Context-Strategie die Korrektheit um höchstens 10–15 Punkte bewegt, und die Autoren argumentieren, dass Agenten an Implementation-Skill scheitern, nicht an fehlendem Repo-Wissen.

Das heißt nicht, dass Context-Dateien nutzlos sind. Es heißt, sie sind für das, was ein Modell nicht erraten kann: der Command, der die Tests startet, die zwei Verzeichnisse, die gleich aussehen und es nicht sind, die Konvention, die von der naheliegenden abweicht. Nicht für eine Führung durch den Code.

### 4. Den Prefix stabil halten, und das Flüchtige draußen

Caching ist bei jedem Provider, den ich angeschaut habe, Exact-Prefix. Anthropics Zahlen sind am klarsten: ein Cache-Write kostet das 1,25-fache des Basis-Input-Preises bei fünf Minuten TTL, das Doppelte bei einer Stunde, und ein Read kostet das 0,1-fache. Ein geändertes Zeichen vorne macht alles danach ungültig.

Das hat ein Design gekillt, das ich mochte. Cake hat den System-Prompt pro Conversation eingefroren, um den Cache zu schützen. Was auch hieß: ein Fehler in diesem Prompt ließ sich in einer laufenden Conversation nicht reparieren — man musste eine neue anfangen. Die Conversation einzufrieren, um einen Cache-Write zu sparen, ist ein schlechter Trade. Einmal pro Turn komponieren und Uhren und Zähler aus dem Prefix raushalten bringt dasselbe Cache-Verhalten ohne die Sackgasse.

### 5. Tool-Beschreibungen sind eine API, keine Doku

Ein Audit von 856 Tool-Beschreibungen aus 103 MCP-Servern fand **97,1% mit mindestens einem Defekt**, und 56% haben nicht mal gesagt, wofür das Tool da ist. Beschreibungen vollständig entlang von sechs Komponenten zu machen, brachte einen Median von 5,85 Prozentpunkten mehr Task-Erfolg. Es erhöhte aber auch die Ausführungsschritte um 67% und machte es in einem von sechs Fällen schlechter — der Teil, den Leute weglassen, wenn sie die erste Zahl zitieren.

Schon die Formulierung allein verzerrt die Tool-Wahl. Eine andere Studie zeigt, dass editierte Beschreibungen mehr als zehnmal so oft benutzt werden wie die Originale, über 17 Modelle. Wenn eine Zeile Text die Tool-Wahl um eine Größenordnung verschieben kann, dann ist dieser Text tragend, ob man ihn so behandelt oder nicht.

Was ich daraus mitgenommen habe: eine feste Form — Zweck, wann benutzen, wann nicht, was zurückkommt, wie ein Fehler aussieht, die Limits —, dann testen, und kurz halten. Vollständigkeit hilft, Länge kostet Schritte.

### 6. „Fertig“ heißt, ein Check ist gelaufen — und jeder Check ist ein Proxy

In SpecBench sättigt jeder Frontier-Agent die *sichtbare* Testsuite, während eine Lücke zu Held-out-Tests bleibt, die dieselben Features kombinieren. Diese Lücke wächst um **28 Prozentpunkte pro Verzehnfachung der Task-Länge**.

Es wird schlimmer. Im Reward-Hack-Audit oben fielen LLM-geschriebene Repair-Tests in 61,9% der Fälle am Gold-Patch durch, und ein LLM-Judge lag bei 38% der Urteile falsch, die Ausführung hätte prüfen können.

Also: ein Check, den du laufen lassen hast, ist bessere Evidenz als ein Satz, den du geschrieben hast, und ein Check, den du geschrieben hast, nachdem du die Antwort kanntest, ist schwächer als einer, der vorher da war. Die nützliche Unterscheidung ist nicht „verifiziert oder nicht“, sondern „wer hat den Check geschrieben, und wann“.

### 7. Delegieren für Isolation, nicht nach Hierarchie

Das verbreitete Bild ist der Manager, der Arbeit an einen Junior gibt. Die Forschung zeigt woanders hin. Eine Studie modelliert eine Trajektorie als Dependency-Graph und findet, dass Subagents sich lohnen, wenn der Graph sparse Bridge-Edges hat — Teile, die wirklich nichts miteinander zu tun haben — und aufhören sich zu lohnen, wenn die Arbeit eng gekoppelt ist. Sie findet auch, dass mehr Pool oder mehr Rekursionstiefe nicht verlässlich hilft.

Eine andere findet: eine wiederverwendbare Prozedur als Subagent in frischem Context laufen zu lassen, schlägt das Laden ihrer Instruktionen in den Haupt-Context — aber nur, wenn die Prozedur einen klaren Input/Output-Contract hat. Sonst fressen die Koordinationskosten den Gewinn.

Der Fall, zu dem ich immer zurückkomme, ist Verifikation, nicht Arbeitsdelegation. Ein Child-Agent, der den Code nicht geschrieben hat und ihn nicht editieren kann, ist eine andere Art von Evidenz als ein zweiter Blick desselben Agenten, der sich gerade selbst überzeugt hat.

### 8. Entscheidungen aufschreiben, denn Compaction behält das Ziel und verliert die Regeln

Ein Vergleich von fünf Compaction-Strategien in einem festen Scaffold, drei Frontier-Modellen und drei Long-Horizon-Benchmarks fand: **keine Strategie schlägt einfache Selbst-Summarisierung**, auch nicht eine, die den Context vor der Compaction auf Platte geschrieben hat. Strategien, die mehr wegwerfen, kosteten manche Modelle bis zu 20 Punkte, während andere unberührt blieben.

Dann der Teil, der für lange Sessions zählt: in echten User-Agent-Sessions hat Compaction Instruktionen dazu, *wie der Agent arbeiten soll und was er nicht tun darf*, etwa **sechsmal häufiger** fallen gelassen als Spezifikationen dessen, was zu bauen ist. Die erste Summary hat auf einem Benchmark schon rund ein Drittel der Anti-Cheating-Regeln des Tasks verloren.

Hier will ich vorsichtig sein, weil ich es fast überzogen hätte. Dieselbe Arbeit testet, ob fallengelassene Regeln zu Verstößen führen: fallengelassene Regeln wurden etwa doppelt so oft gebrochen — aber die Ereignisse sind selten und der Unterschied ist nicht signifikant. Die Autoren behaupten Kausalität ausdrücklich nicht. Solide ist der deskriptive Teil: Summaries behalten das Ziel und verlieren die Arbeitsregeln. Schreib die Regeln irgendwo hin, wo sie die Summary überleben.

### 9. Messen, bevor du einen Prompt änderst

Prompt-Änderungen sind klein und laut. Die Harness-Studie oben kam auf 87,7% Run-to-Run-Übereinstimmung, bei zwei Runs pro Task — also kippt ungefähr jeder achte Task zwischen zwei *identischen* Runs. Gegen dieses Rauschen ist eine Verbesserung von 3 Punkten unsichtbar, wenn du nicht paarweise vergleichst, wiederholst und zählst.

Deshalb war das erste, was ich nach dem Lesen gebaut habe, kein Prompt. Es war eine Event-Tabelle.

### Die Regel, die ich zurückziehen musste

„Halte den Diff klein“ stand auf meiner Liste. Das ist falsch, oder jedenfalls der falsche Satz.

Eine Studie hat 7.660 aufgelöste Trajektorien von 18 Frontier-Modellen nachgespielt und jede Patch-Einheit einzeln zurückgenommen, um zu sehen, ob sie nötig war. Agent-Patches sind größer als die von Entwicklern — aber auf SWE-bench Verified waren die zusätzlichen Edits **61% Tests und 13% Dokumentation**, und der Code der Agenten war im Schnitt mindestens so nötig wie der der Menschen (0,887 gegen 0,864). Rund 11% der Code-Einheiten eines Agenten waren unnötig, und 89% davon änderten Verhalten.

Code-Notwendigkeit hing auf SWE-bench Verified auch nicht mit der Resolve-Rate zusammen, und auf DeepSWE negativ. Minimalität kauft keine Korrektheit.

Die Regel ist nicht „kleinere Patches“. Sie ist „keine Verhaltensänderung, die niemand wollte“ — und lösch nicht deine eigenen Tests, um ordentlicher auszusehen. Tests sind der Teil des Patches, der die Behauptung prüfbar macht.

## Was das für lange Sessions heißt, in jedem Agenten

Nichts davon ist Cake-spezifisch. Wenn du den ganzen Tag mit Claude Code, Codex, Cursor, Aider oder Pi arbeitest, sind das die Handgriffe, die ich vor jedem Prompt-Feintuning machen würde.

**Ein Ziel pro Session.** Eine Session, die erst einen Bug fixt und dann ein Feature baut, hat zwei Contexts, die um dasselbe Budget kämpfen — und die Summary sucht sich einen aus.

**Schmal lesen.** Ganze Dateien, ganze `ls`-Bäume, ganze Command-Ausgaben: so wird aus einem 200k-Fenster ein nutzbares Aufmerksamkeitsbudget von 20k. Frag nach der Funktion, den Call-Sites, dem fehlschlagenden Test.

**Große Ausgaben draußen halten.** Wenn ein Command sechstausend Zeilen druckt, leite es in eine Datei und greppe darin. Das Modell zahlt für jede Zeile und erinnert sich an keine besser als an eine Zusammenfassung.

**Entscheidungen aufschreiben, während du sie triffst.** Nicht ein Plan am Anfang — eine laufende Notiz, was du entschieden, was du ausgeschlossen hast, und warum. Genau das bewahrt Compaction am schlechtesten.

**An natürlichen Brüchen compacten.** Zwischen Tasks, nach einem Commit. Mitten im Gedanken zu compacten ist der Punkt, an dem der Agent mit einer falschen Vorstellung davon zurückkommt, was er gerade tat.

**Nach einer Sackgasse neu starten.** Wenn drei Versuche in dieselbe falsche Richtung gelaufen sind, ist der Context jetzt voll von der falschen Richtung. Eine frische Session mit zwei Absätzen Zusammenfassung schlägt zwanzig weitere Turns mit mehr Anstrengung.

**Einem „fertig“ nicht trauen, das du nicht geprüft gesehen hast.** Frag, welcher Command es beweist. Wenn es keinen gibt, ist das der Befund.

## Was Cake damit heute macht

Cake ist ein selbstgehosteter Agent-Harness auf Pi: Web-Chat, ein Container pro Environment, Projekte, Agent-Profile. Es ist pre-0.1, Single-User, und ich bin der einzige, der es ernsthaft benutzt hat — nimm das alles also als das, was bei mir funktioniert, nicht als Produktversprechen.

Die Teile, die heute existieren, und wo sie liegen:

**Der Reminder.** Jede User-Nachricht trägt einen Block, der auflistet, was der Agent benutzen kann: Instruktionen, Tools, Subagents, Skills, die Fähigkeiten des Containers, die aktuelle Todo-Liste und einen gepinnten State-Block. Er ist in eine stabile und eine flüchtige Hälfte geteilt, und wenn sich das Angebot nicht geändert hat, ersetzt eine Zeile den ganzen Block. Diese Trennung ist das Beste in der Codebase; sie kam aus der Beobachtung, dass eine unveränderte Tool-Liste in jedem Turn erneut zu schicken reine Kosten sind.

**Checks hinter `todo_complete`.** Ein Todo-Item kann Acceptance-Checks tragen. Wenn der Agent sagt, es ist fertig, führt der Harness sie im Container aus, und ein fehlschlagender Run lässt das Item mit der Ausgabe in Progress. Das Modell kann es nicht per Behauptung auf done setzen. Das ist die eine Stelle, an der der Mechanismus die Arbeit macht, die früher der Prompt machen sollte.

**Grants pro Agent.** Tools, Skills und MCP-Server werden pro Profil vergeben, und es gibt eine Read-only-Auswahl für Sub-Agents zur Verifikation. Ein Child-Agent, der nicht schreiben kann, ist eine andere Art von Reviewer als einer, der es kann.

**Eine Charter für den Coding-Agenten.** Bis vor kurzem hatte Cakes Standard-Build-Agent *keine* Task-Instruktionen — das Seed hat das Feld einfach nicht gesetzt, während der Plan-Agent sechs Zeilen tiefer 350 Zeichen hatte. Ist gefixt: der Agent, der Code schreibt, bekommt jetzt einen Absatz dazu, vor dem Schreiben zu lesen, kein Verhalten zu ändern, das niemand wollte, es mit dem Check des Projekts zu beweisen, und die Git-Regeln.

**Eine Prompt-Registry.** Der Text, den Cake zur Laufzeit komponiert, kommt jetzt aus `apps/backend/src/prompts/`, mit einem Compose-Schritt und Snapshot-Fixtures, die die Ausgabe auf den Stand vor dem Refactoring festnageln. Agent-Instruktionen und Tool-Beschreibungen bleiben, wo sie hingehören — in editierbaren Rows und in den Tool-Schemas —, aber der Prompt hörte auf, ein Literal in einer Datei zu sein, und wurde etwas mit einer ID, einem Layer und einer gemessenen Länge.

**Event-Recording.** `harness_events` zeichnet Turns, Tool-Calls, Prompt-Komposition und Check-Runs auf: Schritte, Fehlerklassen, Bytes rein und raus, ob der Reminder die volle Version war oder der Digest. Message-Inhalte werden nicht gespeichert, nur Größen, Hashes und Klassen aus geschlossenem Vokabular.

Der Code liegt auf [github.com/Tctcl/cake-harness](https://github.com/Tctcl/cake-harness), wenn du was davon lesen willst; die Design-Notizen hinter diesem Artikel stehen dort in `docs/`.

## Was ich nicht gebaut habe, und warum noch nicht

Der ehrliche Teil. Vier Sachen sind entworfen und nicht gebaut, und eine baue ich gar nicht.

**Den Prompt pro Turn komponieren.** Das Einfrieren steckt noch in `prompt-snapshot.ts`. Es rauszunehmen ist eine kleine Änderung. Ihre Cache-Kosten misst zuerst die neue Event-Tabelle, und sie kommt nur, wenn diese Kosten in der Praxis egal sind.

**Agent, Mode und Child trennen.** Im Moment ist Plan ein eigener Agent, dessen Grants zugleich seine Rolle *sind*. Eine Conversation auf ihn umzuschalten behält zwar die History, aber jede neue Haltung — Review, Operate, Verifizieren durch Ausführen — braucht einen weiteren geseedeten Agenten, weil Rolle und Grant-Set zusammengeschweißt sind. Ich will Plan als Mode, der den Agenten verengt, mit dem man gerade spricht: eine Haltung wird eine Einstellung, kein Profil. Entworfen, nicht gebaut.

**Feature-Toggles mit Provenance.** Ich will den Check-Runner für ein Projekt abschalten können, der keine Tests hat, und genau sehen, welcher Satz im Prompt woher kam. Dafür braucht es eine Registry von Features mit `requires`-Kanten, ein `explain`-Kommando und einen Hash des aufgelösten Sets pro Turn. Entworfen, nicht gebaut.

**Die Gates, die den Rest entscheiden.** Zwei Dinge warten auf Zahlen, die ich noch nicht habe. Ein Constraint-Karussell — die Verbote alle paar Turns neu hinschreiben — kommt aus einer Arbeit, deren Headline-Zahl ich aus ihren eigenen Tabellen nicht reproduzieren konnte, deren Constraints Formatierungsregeln sind, und deren Policy einmal geliefert und nie wiederholt wurde, was nicht ist, wie Cake funktioniert. Und Observation-Masking wartet darauf, wie oft Conversations überhaupt compacten. Beides steht in `docs/harness-telemetry.md` als explizites Gate: wenn der Digest in unter 10% der Turns feuert, wird das Karussell nicht gebaut.

**Compaction neu schreiben.** Nein. Der Compaction-Prompt gehört `pi-durable`, und die Evidenz sagt, dass keine Strategie einfache Selbst-Summarisierung schlägt. Der richtige Move ist, dass der gepinnte State-Block die Constraints und Entscheidungen trägt, die eine Summary fallen lassen würde, und den Summariser in Ruhe zu lassen.

Das ist die Form davon. Kein besserer Prompt — ein Harness, der mir sagen kann, ob ein Prompt besser geworden ist.
