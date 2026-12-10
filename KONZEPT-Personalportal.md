# Konzept: Personalportal (Ferien, Schichtplan, Arbeitszeit)

Stand: 10.12.2026 · freigegeben

Die Feedbackgespräche bleiben wie sie sind (Notion + Cloudflare Worker). Neu kommt ein **Personalportal** mit Login dazu, das auf **Supabase** läuft (bestehendes Projekt aus der ersten Version).

## Rollen

| Rolle | Darf |
|---|---|
| **Admin** (HR, du) | Personen anlegen, Pensum, Eintritt/Austritt, vorgesetzte Person zuweisen, Ferienkonto korrigieren, alles sehen |
| **Vorgesetzte** | Ferien ihres Teams genehmigen/ablehnen, Schichtplan ihres Teams anpassen, Zeiten und Saldi ihres Teams sehen |
| **Mitarbeitende** | eigene Ferien beantragen, eigene Arbeitszeit erfassen, eigenen Plan, eigenes Guthaben und eigenen Saldo sehen |

Vorgesetzte sind selbst auch Personen im Portal (mit Name und E-Mail, vom Admin festgelegt). Ihre eigenen Ferien genehmigt der Admin, ausser ihnen ist wiederum jemand vorgesetzt.

## Login

- **Magic Link:** E-Mail-Adresse eingeben → Mail mit Anmeldelink → eingeloggt (bleibt auf dem Gerät angemeldet).
- Nur Personen, die der Admin angelegt hat, können sich anmelden. Keine Selbstregistrierung.

## E-Mail-Versand über Microsoft 365

Microsoft schaltet den Versand mit Benutzername/Passwort (SMTP AUTH) **Ende Dezember 2026 standardmässig ab** und entfernt ihn später ganz. Deshalb nicht SMTP, sondern die offizielle **Microsoft Graph API**:

- Im Microsoft-365-Admin (Entra) wird eine App-Registrierung angelegt, die **nur aus einem bestimmten Postfach** senden darf (z. B. ein bestehendes oder ein neues freigegebenes Postfach `hr@…`).
- Supabase ruft für jede Mail (Magic Link, neuer Antrag, Entscheid) eine kleine Funktion auf, die über dieses Postfach versendet.
- Dafür braucht es einmalig jemanden mit M365-Adminrechten (ca. 15 Minuten, ich schreibe eine Schritt-für-Schritt-Anleitung).

Mails:
1. Anmeldelink
2. Neuer Ferienantrag → an die vorgesetzte Person (mit Link zur Genehmigungsseite)
3. Antrag genehmigt / abgelehnt → an die Person

## Etappe 1: Grundlage

- Login, Rollen, Personenverwaltung (Admin-Seite)
- Pro Person: Name, E-Mail, Rolle, vorgesetzte Person, Pensum, Eintritt, Austritt
- **Feiertage Thurgau** automatisch pro Jahr: Neujahr, Berchtoldstag, Karfreitag, Ostermontag, 1. Mai, Auffahrt, Pfingstmontag, 1. August, Weihnachten, Stephanstag
- **Wochenmuster** pro Person (Mo–Sa): an welchen Tagen und zu welchen Zeiten sie arbeitet, z. B. «Mo frei, Di–Sa 8:00–12:00 / 13:30–18:00». Mit Gültig-ab-Datum, damit Änderungen die Vergangenheit nicht verfälschen.

## Etappe 2: Ferien

- **Antrag:** Von–Bis, erster und letzter Tag wahlweise halbtags. Das Portal zeigt sofort, wie viele Ferientage der Antrag kostet: Es zählen nur Tage, an denen die Person laut Plan arbeitet. Feiertage und freie Tage zählen nicht.
- **Feriensperre:** Liegt ein Antrag ganz oder teilweise zwischen 1. März und 30. Juni, erscheint der Hinweis «Vom 1. März bis 30. Juni gilt Feriensperre (Hochsaison).» Der Antrag kann trotzdem abgeschickt werden. Die vorgesetzte Person entscheidet. Eine Ausnahmeregel wird nirgends erwähnt.
- **Genehmigung:** nur durch die vorgesetzte Person. Sie sieht offene Anträge, das Guthaben der Person und wer aus dem Team im gleichen Zeitraum schon frei hat.
- Offene Anträge kann die Person zurückziehen. Genehmigte Ferien kann nur die vorgesetzte Person oder der Admin stornieren.
- **Guthaben** pro Jahr: Anspruch + Übertrag + Korrektur − genehmigte − beantragte Tage.
- **Anteilig bei Ein-/Austritt:** Anspruch × (Monate bzw. Tage im Jahr ÷ 12 bzw. 365), auf halbe Tage gerundet.
- **Übertrag:** Resttage gehen ins neue Jahr, müssen aber bis **28./29. Februar** bezogen sein. Ferien im Januar/Februar verbrauchen zuerst den Übertrag. Was Ende Februar übrig ist, verfällt. Der Admin kann jederzeit korrigieren (mit Bemerkung).

## Etappe 3: Schichtplan und Arbeitszeit

- **Wochenübersicht** für Vorgesetzte: wer an welchem Tag da ist (aus Wochenmuster, Ausnahmen, Ferien, Feiertagen). Einzelne Tage können geändert werden (z. B. «diesen Samstag arbeitet Anna statt Beat»).
- **Zeiterfassung pro Tag:** Beginn, Ende, Pause. Vorausgefüllt aus dem Plan, nur bei Abweichung anpassen und bestätigen. Am Handy bedienbar.
- **Abwesenheiten:** Krankheit, Unfall, Militär/Zivildienst, Weiterbildung, Kompensation (Überzeit beziehen) und weitere nach Bedarf. Sie zählen als Soll erfüllt (ausser Kompensation, die den Saldo reduziert).
- **Saldo:** Soll (Planstunden, ohne Feiertage und Ferien) gegen Ist, laufend pro Person, Monatsübersicht und Export (CSV) für HR/Lohn.

## Technik (für die Anleitung)

- Frontend: neue Seiten unter `https://mareitz.github.io/hr-portal/portal/`
- Supabase (Region Zürich): Datenbank, Login, Zugriffsregeln direkt in der Datenbank (jede Person sieht nur, was sie darf)
- Mailversand: Supabase-Funktion → Microsoft Graph
- Kein Schlüssel mit Admin-Rechten im Browser oder im Repository

## Entscheide (10.12.2026)

1. **100 % = 43 Stunden pro Woche.** Das Portal prüft damit, ob das Wochenmuster zum Pensum passt.
2. **Ferienanspruch = 20 Tage × Pensum** (60 % → 12 Tage).
3. **Halber Tag = 0.5 Ferientage**, unabhängig von den Stunden an diesem Tag.
4. **Monatsabschluss:** Vorgesetzte bestätigen die Zeiten ihres Teams pro Monat, danach sind sie gesperrt (Etappe 3).
5. **Supabase:** das bestehende Projekt aus der ersten Version wird wiederverwendet.
6. **Absender:** das allgemeine Firmenpostfach. Die App-Registrierung richtet die Person mit M365-Adminrechten ein.
