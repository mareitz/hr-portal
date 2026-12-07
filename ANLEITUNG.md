# Feedbackgespräche online stellen (Supabase + GitHub Pages)

Ergebnis: Eine eigene Webadresse (z. B. `https://mareitz.github.io/hr-portal/`). Mitarbeitende öffnen den Link aus der Einladung, geben ihre E-Mail-Adresse ein und melden sich mit einem Code an, den sie per Mail erhalten. Ein Claude-Konto oder ein Passwort braucht niemand.

Zeitbedarf: ca. 45 Minuten. Kosten: Supabase und GitHub sind im Gratis-Plan ausreichend.

## Was wo liegt

| Datei | Zweck |
|---|---|
| `supabase/schema.sql` | Datenbank mit allen Zugriffsregeln. Einmal ausführen. |
| `supabase/functions/send-mail/index.ts` | Versand der Einladungs-Mails (Schritt 4a). |
| `docs/index.html` | Die App. |
| `docs/config.js` | Verbindung zur Datenbank. Hier tragen Sie zwei Werte ein. |

Ist `config.js` leer, läuft die App im **Demo-Modus** mit Beispieldaten. So können Sie alles ausprobieren, ohne dass etwas gespeichert wird.

---

## 1. Supabase-Projekt anlegen

1. Auf [supabase.com](https://supabase.com) ein Konto erstellen (am besten mit einer Firmenadresse).
2. **New project**: Name z. B. `feedbackgespraeche`, ein starkes Datenbank-Passwort wählen und sicher ablegen.
3. **Region**: *Zurich (eu-central-2)*, falls angeboten, sonst *Frankfurt (eu-central-1)*. Die Daten bleiben so in der Schweiz bzw. der EU (wichtig für das revDSG).
4. Warten, bis das Projekt bereit ist (1–2 Minuten).

## 2. Datenbank einrichten

1. In Supabase links **SQL Editor** → **New query**, den ganzen Inhalt von `supabase/schema.sql` einfügen.
2. **Im SQL Editor** (nicht in der Datei, denn das Repository ist öffentlich) ganz unten Ihre eigene E-Mail-Adresse und Ihren Namen eintragen und **Run** klicken:
   ```sql
   values (lower('ihre.adresse@firma.ch'), 'Vorname Nachname', true)
   ```
3. Es sollte «Success. No rows returned» erscheinen. Unter **Table Editor** sehen Sie jetzt die Tabellen `people`, `reviews`, `forms` und `signatures`, in `people` steht Ihr Eintrag.

Das Skript kann bei Bedarf erneut ausgeführt werden, bestehende Daten bleiben erhalten.

## 3. Anmeldung per E-Mail-Code einstellen

1. **Authentication → Sign In / Providers → Email**: *Enable Email provider* ist eingeschaltet. *Confirm email* eingeschaltet lassen.
2. **Authentication → Emails → Templates**: In den Vorlagen **Magic Link** und **Confirm signup** den Text so anpassen, dass der Code drinsteht, z. B.:

   Betreff: `Ihr Anmeldecode für die Feedbackgespräche`

   ```html
   <p>Guten Tag</p>
   <p>Ihr Anmeldecode lautet: <strong style="font-size:22px">{{ .Token }}</strong></p>
   <p>Geben Sie ihn auf der Anmeldeseite ein. Der Code ist eine Stunde gültig.</p>
   <p>Falls Sie keine Anmeldung angefordert haben, können Sie diese Mail ignorieren.</p>
   ```
   Wichtig ist `{{ .Token }}`. Den Link (`{{ .ConfirmationURL }}`) können Sie entfernen.
3. **Authentication → URL Configuration**: *Site URL* auf die spätere Adresse der App setzen (nach Schritt 6 nachtragen).

## 4. E-Mail-Versand über Ihren eigenen Server (nötig)

Der eingebaute Mailversand von Supabase ist nur zum Testen gedacht (wenige Mails pro Stunde, oft im Spam). Darum unter **Authentication → Emails → SMTP Settings** *Enable custom SMTP* einschalten:

- **Microsoft 365**: Host `smtp.office365.com`, Port `587`, Benutzer = Postfach (z. B. `hr@firma.ch`), Passwort des Postfachs. Im Microsoft-365-Admin-Center muss für dieses Postfach *Authentifiziertes SMTP* erlaubt sein.
- **Alternative** ohne Eingriff ins eigene Mailsystem: [Resend](https://resend.com) oder [Brevo](https://brevo.com) (Gratis-Kontingent reicht). Dort Ihre Domain bestätigen und die angezeigten SMTP-Daten übernehmen.
- *Sender email* z. B. `hr@firma.ch`, *Sender name* z. B. `HR Eitzinger Sports`.

Danach unter **Authentication → Rate Limits** den Wert für E-Mails auf z. B. 30 pro Stunde erhöhen.

## 4a. Einladungen automatisch versenden

Die App verschickt Einladungen, Erinnerungen und die Bitte um Unterschrift selbst. Dafür gibt es in Supabase eine kleine Funktion `send-mail`, die über **Resend** (empfohlen) oder **Brevo** versendet. Den Empfänger bestimmt immer die Datenbank, und nur HR darf die Funktion auslösen.

Supabase-Funktionen können nicht direkt über Microsoft 365 (Port 587) versenden, darum braucht es einen dieser Dienste.

**Resend einrichten (einmalig, ca. 15 Minuten)**
1. Auf [resend.com](https://resend.com) ein Konto erstellen.
2. **Domains → Add Domain**: Ihre Domain eingeben (z. B. `eitzinger.ch`) und die angezeigten DNS-Einträge beim Domain-Anbieter eintragen. Warten, bis die Domain als *Verified* erscheint. Vorher kann Resend nur an Ihre eigene Konto-Adresse senden, das reicht für einen ersten Test.
3. **API Keys → Create API Key** (Berechtigung *Sending access*), Key kopieren.
4. Tipp: Resend kann auch gleich der SMTP-Server für die Anmeldecodes aus Schritt 4 sein (*Settings → SMTP*).

**Funktion in Supabase anlegen**
1. In Supabase links **Edge Functions → Deploy a new function → Via Editor**.
2. Als Namen genau `send-mail` eingeben.
3. Den gesamten Inhalt der Datei [`supabase/functions/send-mail/index.ts`](https://github.com/mareitz/hr-portal/blob/main/supabase/functions/send-mail/index.ts) einfügen (auf GitHub oben rechts «Copy raw file») und **Deploy function** klicken.
4. In der Funktion unter **Details** die Option **Verify JWT with legacy secret** ausschalten und speichern. Die Funktion prüft selbst, ob eine angemeldete HR-Person sie aufruft.
5. **Edge Functions → Secrets** (bzw. *Manage secrets*) zwei Einträge hinzufügen:
   - `RESEND_API_KEY` = der Key aus Resend (bei Brevo stattdessen `BREVO_API_KEY`)
   - `MAIL_FROM` = Absender, z. B. `HR Eitzinger Sports <hr@eitzinger.ch>` (die Domain muss in Resend bestätigt sein)

Antworten der Empfänger gehen automatisch an die Adresse der HR-Person, die die Mail ausgelöst hat.

**So verhält sich die App**
- **Neues Gespräch planen**: Ist «Einladungen sofort per E-Mail senden» angehakt (Standard), gehen beide Einladungen beim Anlegen raus.
- **Gesprächsdetail**: «Erinnerung senden» und «Einladung erneut senden» öffnen den Text zum Anpassen, danach «Jetzt per E-Mail senden».
- **Protokoll abschliessen**: Mitarbeiter/in und Vorgesetzte/r werden automatisch per Mail gebeten, das Protokoll zu unterschreiben. Fehlt später eine Unterschrift, gibt es im Gesprächsdetail «Erinnerung zum Unterschreiben».
- Schlägt der Versand fehl (z. B. Funktion noch nicht eingerichtet), zeigt die App den Grund an. Der Text lässt sich dann weiterhin über «Stattdessen im eigenen Mailprogramm öffnen» verschicken.

## 5. Verbindung eintragen

1. In Supabase **Project Settings → API** (bzw. *Data API* und *API Keys*):
   - **Project URL** kopieren, z. B. `https://abcd1234.supabase.co`
   - den **anon / public** Key kopieren (oder den neuen *publishable* Key `sb_publishable_…`)
2. Datei `docs/config.js` öffnen und eintragen:
   ```js
   window.APP_CONFIG = {
     supabaseUrl: 'https://abcd1234.supabase.co',
     supabaseAnonKey: 'eyJhbGciOi…',
     appUrl: ''   // nach Schritt 6 ergänzen
   };
   ```

> **Niemals** den *service_role*- bzw. *secret*-Key in `config.js` eintragen. Der anon-Key darf öffentlich sein, weil die Zugriffsregeln in der Datenbank alles absichern.

## 6. App veröffentlichen (GitHub Pages)

Das Projekt liegt in einem öffentlichen GitHub-Repository. Bei jeder Änderung im Ordner `docs/` veröffentlicht GitHub die App automatisch (Dauer ca. 1 Minute).

1. Die Adresse der App steht im Repository unter **Settings → Pages**, z. B. `https://mareitz.github.io/hr-portal/`.
2. Diese Adresse in `config.js` bei `appUrl` eintragen und in Supabase als *Site URL* (Schritt 3.3).
3. Änderungen speichern und hochladen:
   ```bash
   git add docs/config.js && git commit -m "Supabase verbinden" && git push
   ```
   Oder direkt auf github.com die Datei `docs/config.js` öffnen, auf den Stift klicken, ändern und *Commit changes*.

URL und anon-Key in `config.js` sind öffentlich einsehbar. Das ist so vorgesehen: Ohne Anmeldung liefert die Datenbank nichts.

Optional: Eine eigene Subdomain wie `feedback.eitzinger.ch` unter **Settings → Pages → Custom domain** hinterlegen (beim Domain-Anbieter einen CNAME auf `mareitz.github.io` setzen).

**Nie ins Repository**: Personendaten, Exporte aus Supabase, den service_role-Key.

## 7. Erster Test

1. Die Adresse öffnen, Ihre E-Mail-Adresse eingeben, Code aus der Mail eintippen. Sie sehen die HR-Übersicht.
2. Unter **Personen** sich selbst sehen und eine Kollegin oder einen Kollegen sowie eine zweite Person (als Vorgesetzte/r) erfassen.
3. **Neues Gespräch planen** mit «Einladungen sofort per E-Mail senden». Prüfen, ob beide Einladungen ankommen.
4. Die Testperson meldet sich an, füllt einen Teil aus und speichert den Entwurf. Prüfen Sie: In der HR-Übersicht steht weiterhin «Offen» (Entwürfe sieht HR nicht).
5. Nach dem Abgeben sehen Sie die Antworten. Die/der Vorgesetzte sieht die Antworten der Mitarbeiterin / des Mitarbeiters nicht.
6. Testgespräch führen, Protokoll abschliessen und von allen drei unterschreiben lassen. Achtung: Ein Gespräch mit abgeschlossenem Protokoll lässt sich nicht mehr löschen (gewollt). Brechen Sie ein reines Testgespräch darum vor dem Abschluss ab und löschen Sie es.

## Wer sieht was

| | Mitarbeiter/in | Vorgesetzte/r | HR |
|---|---|---|---|
| Eigenes Formular (Entwurf) | ✓ | ✓ | – |
| Abgegebenes Formular der anderen Person | – | – | ✓ |
| Gesprächsnotizen während des Gesprächs | – | – | ✓ |
| Protokoll nach Abschluss | ✓ | ✓ | ✓ |
| Bonusberechnung | – | – | ✓ |
| Personenliste | nur sich selbst | nur sich selbst | ✓ |

Diese Regeln setzt die Datenbank durch, nicht nur die Oberfläche. Ein abgegebenes Formular kann nur geändert werden, wenn HR es wieder öffnet. Ein abgeschlossenes Protokoll kann niemand mehr ändern, auch HR nicht. Der Zeitpunkt der Unterschrift wird vom Server gesetzt.

## Betrieb und Datenschutz

- **Neue Mitarbeitende**: unter *Personen* erfassen. Nur erfasste und aktive Adressen kommen in die App. Austritte deaktivieren statt löschen, die Protokolle bleiben erhalten.
- **Weitere HR-Personen**: bei der Person «HR-Rechte geben».
- **Datensicherung**: Im Gratis-Plan macht Supabase keine abrufbaren Backups. Empfehlung: halbjährlich nach den Gesprächen in Supabase unter *Table Editor* jede Tabelle als CSV exportieren und im HR-Laufwerk ablegen, oder auf den Pro-Plan (ca. 25 USD/Monat, tägliche Backups) wechseln.
- **Inaktivität**: Gratis-Projekte werden nach 7 Tagen ohne Zugriff pausiert. Sie lassen sich im Dashboard mit einem Klick wieder starten. Wer das vermeiden will, nimmt den Pro-Plan.
- **Datenschutzerklärung**: Mitarbeitende darüber informieren, dass die Daten bei Supabase (Region Zürich/Frankfurt) gespeichert werden. Mit Supabase lässt sich unter *Organization → Legal Documents* ein Auftragsverarbeitungsvertrag (DPA) abschliessen.
- **Zugang mit fremder Adresse**: Wer eine nicht erfasste Adresse eingibt, erhält zwar einen Code, sieht danach aber nur «Kein Zugang». Solche Einträge können Sie unter *Authentication → Users* löschen.
