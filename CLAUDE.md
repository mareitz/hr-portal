# hr-portal

Zwei unabhängige Anwendungen in einem **öffentlichen** Repo, ohne Build-Schritt und ohne Paketmanager:

| | Personalportal | Feedbackgespräche |
|---|---|---|
| Zweck | Ferien, Kalender, Wochenplan, Zeiten | halbjährliche Gespräche per persönlichem Link |
| Frontend | `docs/portal/` (Vanilla JS, ES-Modul) | `docs/index.html`, `docs/hr.html`, `docs/common.js` |
| Backend | Supabase: `supabase/*.sql`, `supabase/functions/` | Cloudflare Worker: `worker/worker.js` → Notion |
| Details | `ANLEITUNG-Portal.md` | `ANLEITUNG.md` |

- `docs/style.css` gilt für beide, `docs/portal/portal.css` nur fürs Portal.
- `docs/fragen.json` ist die einzige Quelle für Fragen, Skalen und Gewichte (Formular und Worker).
- `index.html` im Root ist die erste Version (claude.ai-Artifact), wird nicht mehr gebraucht. Nicht mitändern.
- `KONZEPT-Personalportal.md` ist der Stand vom 10.12.2026. Bei Widersprüchen gelten Code und `ANLEITUNG-Portal.md`.

## Deployment

- **Frontend:** Ein Push auf `main` stellt `docs/` über GitHub Pages sofort live (https://mareitz.github.io/hr-portal/). Nur auf Auftrag pushen.
- **SQL, Edge Functions und Worker** spielt der Benutzer von Hand im jeweiligen Dashboard ein. Am Schluss immer sagen, welche Dateien einzuspielen sind und ob das vor dem Push passieren muss.

## SQL-Dateien

Reihenfolge: `portal` → `portal-ferien` → `portal-approom` → `portal-kalender` → `portal-regeln` → `portal-zeiten` → `portal-wochenansicht` → `portal-planregeln` → `portal-monatsplan`

- **Spätere Dateien überschreiben Funktionen aus früheren** (z.B. `kalender`, `_ferien_konto`, `zeit_monat`). Vor einer Änderung mit `grep -n "function public.<name>" supabase/*.sql` die letzte Definition suchen und dort ändern.
- Wird eine frühere Datei erneut ausgeführt, müssen danach alle späteren auch nochmals laufen, sonst gelten alte Funktionen.
- Jede Datei muss mehrfach ausführbar sein und bestehende Daten erhalten.
- Berechtigungen gehören in die Datenbank (RLS, Guards). Prüfungen im Browser sind nur Komfort.

## portal.js

- Routen in `route()` (Hash-URLs), je Seite eine `…View()`-Funktion. Dialoge über `dialogAuf()`.
- Supabase-Aufrufe mit `must(await sb…)`, Fehlertexte für Benutzer in `fehler()`.
- Werte in HTML-Vorlagen immer mit `esc()` ausgeben. Vorhandene Helfer für Datum und Stunden nutzen (`ds`, `pd`, `fd`, `hm`).
- Ferien-, Soll- und Saldoregeln stehen in `ANLEITUNG-Portal.md` (Abschnitte 4 und 10). Vor Änderungen an der Rechenlogik lesen.

## Testen

- Vorschau: `web-demo` aus `.claude/launch.json` (Port 8765, Root ist `docs/`; das Portal liegt unter `/portal/`).
- **Das Portal hat keinen Demo-Modus:** Auch lokal arbeitet es mit der echten Datenbank. Zum Testen keine echten Daten anlegen oder ändern, sondern Supabase in einer Kopie im Scratchpad durch Testdaten ersetzen.
- Auch die Feedback-Formulare sprechen lokal mit dem echten Worker. Demo-Modus: in einer Kopie `apiUrl` in `config.js` leeren.
- Automatische Tests gibt es nicht. Rechenlogik mit konkreten Beispielen prüfen, UI auch in Handybreite.

## Regeln

- **Datenschutz:** Keine Namen, privaten Adressen, Personendaten oder Secrets ins Repo, auch nicht in Beispielen oder Commits. Im Browser nur der Supabase-«publishable»-Key.
- **Texte:** Deutsch mit Schweizer Schreibweise (ss statt ß, «Guillemets»). Das Portal duzt.
- **Feriensperre** (1.3.–30.6.) ist nur ein Hinweis. In der Oberfläche keine Ausnahmeregel erwähnen.
- **Commits:** deutsch, mit Präfix des Bereichs, z.B. `Portal: …`. GitHub-noreply-Adresse als Autor.
- Ändert sich das Verhalten, die passende Anleitung im selben Commit nachführen.
