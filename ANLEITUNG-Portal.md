# Personalportal – Einrichtung

Adresse: **https://mareitz.github.io/hr-portal/portal/**

Das Portal läuft auf dem bestehenden Supabase-Projekt. Die Feedbackgespräche (Notion) sind davon unabhängig.

## 1. Datenbank (einmalig, bei Updates erneut)

1. Supabase → **SQL Editor** → «New query».
2. Inhalt von [`supabase/portal.sql`](supabase/portal.sql) einfügen → **Run**. Die Datei kann gefahrlos mehrfach ausgeführt werden.
3. Ersten Admin anlegen (eigene Adresse einsetzen) → **Run**:

   ```sql
   insert into public.personen (email, vorname, nachname, rolle)
   values ('deine@adresse.ch', 'Vorname', 'Nachname', 'admin');
   ```

Die Tabellen `people`, `reviews`, `forms` und `signatures` stammen aus der ersten Feedback-Version und werden nicht mehr gebraucht. Sie können später gelöscht werden.

## 2. Anmeldung (Supabase → Authentication)

- **URL Configuration:**
  - Site URL: `https://mareitz.github.io/hr-portal/portal/`
  - Redirect URLs: dieselbe Adresse hinzufügen.
- **Sign In / Providers → Email:**
  - eingeschaltet lassen.
  - «Confirm email» darf eingeschaltet bleiben.
- Nur Personen, die im Portal erfasst sind, können sich anmelden. Eine Sperre in der Datenbank weist alle anderen Adressen ab.
- Adressen mit einem älteren Login (z. B. nach einem Adresswechsel) erhalten weiterhin einen Code. Ist die Adresse keiner Person mehr zugeordnet, meldet das Portal sie gleich wieder ab und zeigt einen Hinweis. Lösung: mit der erfassten Adresse anmelden oder unter Admin → Person die Adresse anpassen.

Solange Schritt 3 nicht erledigt ist, verschickt Supabase die Anmelde-Mails selbst. Das funktioniert nur für Adressen von Mitgliedern des Supabase-Teams und höchstens für wenige Mails pro Stunde. Zum Testen reicht das.

## 3. Mailversand über Microsoft 365 (einmalig, M365-Admin)

Microsoft schaltet den Versand per SMTP mit Passwort Ende 2026 ab. Darum läuft der Versand über **Microsoft Graph**. Die App darf nur aus **einem** Postfach senden, dem Absender.

### 3a. App registrieren (Microsoft Entra Admin Center)

1. **Entra ID → App registrations → New registration**
   - Name: `Personalportal Mailversand`
   - Supported account types: *Single tenant*, Redirect URI leer lassen → **Register**.
2. Auf der Übersichtsseite notieren:
   - **Application (client) ID**
   - **Directory (tenant) ID**
3. **Certificates & secrets → New client secret**
   - Ablauf: 24 Monate.
   - Den **Value** sofort kopieren, er wird später nicht mehr angezeigt.
   - Ablaufdatum im Kalender eintragen, vorher ein neues Secret erstellen.
4. **API permissions:** In diesem Schritt keine Berechtigung hinzufügen. Der Zugriff wird in 3b auf das eine Postfach beschränkt.

### 3b. Senden nur aus dem Absender-Postfach erlauben (Exchange Online PowerShell)

```powershell
Connect-ExchangeOnline
# Service Principal der App in Exchange bekannt machen (IDs aus Entra: App registrations bzw. Enterprise applications)
New-ServicePrincipal -AppId <Application-ID> -ObjectId <Object-ID aus «Enterprise applications»> -DisplayName "Personalportal Mailversand"
# Bereich: nur das Absender-Postfach
New-ManagementScope -Name "Personalportal Absender" -RecipientRestrictionFilter "PrimarySmtpAddress -eq 'absender@firma.ch'"
# Recht «Mail senden» nur in diesem Bereich
New-ManagementRoleAssignment -App <Application-ID> -Role "Application Mail.Send" -CustomResourceScope "Personalportal Absender"
# Test: sollte InScope = True zeigen
Test-ServicePrincipalAuthorization -Identity <Application-ID> -Resource absender@firma.ch
```

Die **Object-ID** findet man unter **Enterprise applications → Personalportal Mailversand → Object ID**. Nicht die ID aus «App registrations» verwenden.

### 3c. Mail-Funktion in Supabase

1. Supabase → **Edge Functions → Deploy a new function → Via Editor**
   - Name: `send-email`
   - Inhalt von [`supabase/functions/send-email/index.ts`](supabase/functions/send-email/index.ts) einfügen → **Deploy**.
2. Bei der Funktion unter **Details** die Option **Verify JWT** ausschalten.
3. **Authentication → Hooks → Add hook → Send Email Hook**
   - Typ: *HTTPS*
   - URL: `https://<projekt>.supabase.co/functions/v1/send-email`
   - **Generate secret** klicken und das Secret kopieren.
4. **Edge Functions → Secrets** folgende Werte eintragen:

   | Name | Wert |
   |---|---|
   | `SEND_EMAIL_HOOK_SECRET` | Secret aus Schritt 3 (beginnt mit `v1,whsec_`) |
   | `MS_TENANT_ID` | Directory (tenant) ID |
   | `MS_CLIENT_ID` | Application (client) ID |
   | `MS_CLIENT_SECRET` | Client-Secret-Value |
   | `MAIL_FROM` | Absender-Postfach |

5. Testen: im Portal mit einer erfassten Adresse anmelden. Kommt keine Mail, unter **Edge Functions → send-email → Logs** nachsehen.

### 3d. Anmeldelink an Mitarbeitende

- Beim Anlegen einer Person verschickt das Portal den Anmeldelink automatisch (Häkchen im Formular). Später geht es unter Admin → Person → **«Anmeldelink senden»**.
- Der Link ist eine Stunde gültig. Danach fordert die Person auf der Anmeldeseite selbst einen neuen an.

## 4. Ferien (Etappe 2)

1. **SQL Editor:** [`supabase/portal-ferien.sql`](supabase/portal-ferien.sql) ausführen. Die Datei kann mehrfach ausgeführt werden.
2. **Mails bei Anträgen und Entscheiden:** erst einrichten, wenn Schritt 3 erledigt ist.
   - **Edge Functions → Deploy a new function → Via Editor:** Name `ferien-mail`, Inhalt von [`supabase/functions/ferien-mail/index.ts`](supabase/functions/ferien-mail/index.ts) einfügen → **Deploy**.
   - Bei der Funktion **Verify JWT** ausschalten.
   - Die Secrets aus Schritt 3 gelten auch für diese Funktion.
   - **SQL Editor:**

     ```sql
     update public.einstellungen set mail_webhook_url = 'https://<projekt>.supabase.co/functions/v1/ferien-mail' where id = 1;
     ```

   Solange dieses Feld leer ist, werden keine Ferien-Mails verschickt. Das Portal funktioniert trotzdem.

So funktioniert es:
- **Gezählt werden** nur Arbeitstage laut Wochenplan, ohne Feiertage. Ein halber Tag zählt 0.5. Ohne Wochenplan gilt Montag bis Freitag.
- **Anspruch:** 20 Tage × Pensum, anteilig bei Ein- oder Austritt, gerundet auf halbe Tage.
- **Übertrag:** Ab 2027 werden Resttage automatisch ins Folgejahr übertragen. Sie müssen bis Ende Februar bezogen sein, danach verfallen sie. Ein Minus wird abgezogen und verfällt nicht.
- **Resttage aus 2026:** HR erfasst sie pro Person unter Admin → Person → «Korrekturen und Übertrag» als «Übertrag 2027».
- **Feriensperre:** Für Anträge vom 1. März bis 30. Juni erscheint nur ein Hinweis. Die vorgesetzte Person entscheidet.
- **Wer genehmigt:** die vorgesetzte Person. Hat jemand keine vorgesetzte Person, gehen die Anträge an die Admins.
- **Absenz durch den Admin erfassen:** Unter Kalender oder Admin → Person → **«Absenz erfassen»** trägt der Admin Ferien, Überzeitkompensation, Krankheit oder Militär für eine Person ein, auch rückwirkend. Die Absenz gilt sofort als genehmigt, die Person erhält eine Mail. Ferien kommen auf die Liste «app-room». Bereits erfasste Zeiten bleiben stehen und genehmigte Monate ändern sich nicht; der Dialog weist darauf hin. Fehler korrigieren: Admin → Person → Absenz **«Stornieren»**. (Braucht `portal-wochenansicht.sql`.)
- **Änderungen am Antrag:** Er ist danach nicht mehr änderbar. Offene Anträge zieht die Person selbst zurück. Genehmigte Ferien kann nur die vorgesetzte Person oder der Admin stornieren.

## 5. Übertrag in app-room (Abwesenheitskalender)

app-room hat keine Schnittstelle. Eingetragen wird deshalb über den Browser, durch eine geplante Aufgabe in der Claude-App.

1. **SQL Editor:** `supabase/portal-approom.sql` ausführen (nach `portal-ferien.sql`).
2. **Nummer in app-room:** bei jeder Person unter Admin → Person eintragen. Das ist die interne Nummer (usr_id) aus dem Abwesenheitskalender. Leer = die Aufgabe sucht die Person über den Namen und schreibt die gefundene Nummer in die Notiz.
3. **Anmeldung:** Im Browser-Fenster der Claude-App müssen das Portal (als Admin) und app-room angemeldet sein. Ist eine Anmeldung abgelaufen, bricht die Aufgabe ab und meldet es. Die Punkte bleiben offen und werden beim nächsten Lauf erledigt.

Was auf die Liste kommt (Portal → app-room):
- **Ferien genehmigt oder vom Admin erfasst:** eintragen. Ganze Tage als «Ferien» (FE) von–bis. Erster Tag halb = «Nachmittag Frei» (NF), letzter Tag halb = «Vormittag Frei» (VF), beides mit **4 Stunden**, sonst stimmt das Auftragsbuch nicht. Ein einzelner halber Tag: Die Person wählt im Antrag Vormittag oder Nachmittag.
- **Ferien storniert:** in app-room löschen. War noch nichts eingetragen, verschwindet der Punkt einfach.
- **Wochenplan gespeichert oder gelöscht:** Die freien Tage ab heute als wöchentliche **Terminserie «Frei»** anpassen. Ist ein Tag nur jeden 2. Monat frei, gibt es eine Serie pro Monat, bis Ende des nächsten Jahres. Danach den Wochenplan im Portal nochmals speichern, dann kommen die nächsten Monate auf die Liste. app-room verlangt ein Enddatum: bis zum nächsten Wechsel, sonst bis 31.12.2030.

Bei jedem Eintrag vergleicht die Aufgabe alle Ferien der Person im Jahr und ihre Frei-Serien mit app-room. Abweichungen schreibt sie in die Notiz des Punkts, korrigiert aber nichts selbst. Andere Abwesenheiten (Krank, Berufsschule, ÜK, Feiertage) bleiben unberührt.

## 6. Kalender

1. **SQL Editor:** `supabase/portal-kalender.sql` ausführen.
2. Im Portal erscheint für alle der Menüpunkt **Kalender**: eine Monatsansicht mit einer Zeile pro Person und eine Wochenansicht mit Stundenraster (wer arbeitet wann laut Einsatzplan, wer hat an welchem Tag frei; braucht `portal-wochenansicht.sql`).

- **Weiss:** Arbeitstag laut Wochenplan (ohne Wochenplan: Mo–Fr). **Grau:** frei. **Grau gestreift:** Feiertag.
- **Grün:** Ferien. **Blau:** Überzeitkompensation. **Rot:** Krankheit. **Violett:** Militär. Halbe Tage sind nur zur Hälfte gefärbt (links Vormittag, rechts Nachmittag). **Gelb gestreift:** beantragt.
- Absenzen erscheinen nur an Arbeitstagen.
- **Sichtbarkeit:** Arbeitstage, freie Tage und genehmigte Absenzen samt Art (auch Krankheit und Militär) sehen alle. Beantragte Absenzen sehen nur die Person selbst, ihre vorgesetzte Person und der Admin. Bemerkungen zu Anträgen erscheinen im Kalender nie.
- **«Absenz anfragen»** öffnet den Ferienantrag als Dialog, genau wie «Ferien beantragen» auf der Übersicht.

## 7. Personenansicht

Unter Admin → Person (oder Team → Person) sind Wochenpläne und Ferien über Chips organisiert. Sichtbar ist immer nur der gewählte Eintrag.

- **Wochenplan:** ein Chip pro Plan, auch für vergangene und geplante. Geöffnet ist der Plan, der heute gilt. Stift und Papierkorb bearbeiten oder löschen den geöffneten Plan. Beim Bearbeiten lassen sich auch Startdatum und Monatsrhythmus ändern (Abschnitt 8). Änderungen an einem laufenden oder vergangenen Plan gelten rückwirkend, genehmigte Monate bleiben unverändert. Soll eine Änderung erst ab einem Datum gelten, einen neuen Wochenplan erfassen.
- **Ferien:** ein Chip pro Jahr, geöffnet ist das laufende. Das nächste Jahr ist immer dabei. Vergangene Jahre erscheinen ab 2027 lückenlos, frühere nur, wenn dafür Anträge oder Korrekturen bestehen. Ferienkonto, Anträge, Überzeitkompensation und Korrekturen gelten für das gewählte Jahr. Ein Antrag über den Jahreswechsel steht in beiden Jahren.

Unter Admin → Person öffnen **«Neuen Wochenplan erfassen»** und **«Korrektur oder Übertrag erfassen»** je einen Dialog. Der Wochenplan ist mit dem aktuellen Plan vorausgefüllt. Mit «Abbrechen» oder Esc schliesst der Dialog, ohne etwas zu speichern.

## 8. Wochenpläne im Monatsrhythmus

1. **SQL Editor:** `supabase/portal-monatsplan.sql` als letzte aller Dateien ausführen (nach `portal-planregeln.sql`).
2. Unter Admin → Person (oder Team → Person) → **«Neuen Wochenplan erfassen»** oder Stift → **«Gilt»**: jeden Monat oder jeden 2. Monat, gezählt ab dem Monat des Startdatums.

**Beispiel:** Eine Person arbeitet abwechselnd einen Monat am Samstag statt am Montag und einen Monat am Montag statt am Samstag.
- Plan 1: gültig ab 1. Januar, jeden 2. Monat, Montag frei. Er gilt im Januar, März, Mai usw.
- Plan 2: gültig ab 1. Februar, jeden 2. Monat, Samstag frei. Er gilt im Februar, April, Juni usw.

So rechnet das Portal:
- **Pro Tag gilt genau ein Plan:** der zuletzt begonnene, der in diesem Monat gilt. Die beiden Pläne im Beispiel laufen nebeneinander und lösen sich nicht ab.
- **Ablösung:** Ein neuer Plan löst frühere nur in den Monaten ab, in denen er selbst gilt. Ein Plan «jeden Monat» löst ab seinem Startdatum alle früheren ab. Ein Plan «jeden 2. Monat» lässt einen laufenden Plan in den anderen Monaten weiter gelten.
- **Monate ohne Plan:** Dort gilt Montag bis Freitag nach Pensum. Der Dialog warnt davor.
- **Startdatum:** Pro Startdatum gibt es nur einen Plan. Speichern überschreibt nie einen anderen.
- **Dauer:** Ein Plan gilt unbefristet, bis ein neuer ihn ablöst. Der Dialog zeigt das vor dem Speichern an, dazu eine Vorschau der ersten sechs Monate und welcher bisherige Plan endet.
- Kalender, Ferienzählung, Zeiten und app-room-Liste rechnen damit. Mitarbeitende sehen auf der Übersicht alle laufenden Pläne.

Die früheren Regeln für einzelne Wochentage («alle 2 Wochen Freitag frei») gibt es nicht mehr. `portal-monatsplan.sql` rechnet sie nicht mehr ein, auch rückwirkend für nicht genehmigte Monate. Die Tabelle `wochenplan_regeln` bleibt als Archiv bestehen. `portal-regeln.sql` und `portal-planregeln.sql` braucht es bei einer Neuinstallation weiterhin, weil spätere Dateien darauf aufbauen.

## 9. Absenzen genehmigen

Vorgesetzte und Admin finden die offenen Anträge unten auf der Seite **Kalender** (ein Hinweis oben führt hin, die Zahl steht beim Menüpunkt). Alte Links auf `#/ferien` öffnen ebenfalls diese Seite.

## 10. Zeiten (Über- und Minusstunden)

1. **SQL Editor:** `supabase/portal-zeiten.sql` und danach `supabase/portal-wochenansicht.sql` ausführen (nach `portal-regeln.sql`).
2. **Admin → Einstellungen:** «Stundensaldo zählt ab» setzen (aktuell 1.12.2026). Bisherige Saldi pro Person unter Admin → Person → **«Stunden-Korrektur oder Übertrag erfassen»** eintragen.
3. **Admin → Projekte:** Nur der Admin legt Projekte an. Sie stehen allen Mitarbeitenden zur Auswahl. Projekte mit Stunden lassen sich nur archivieren, nicht löschen. Vorgesetzte sehen auf der Seite **Team**, wie viele Stunden ihr Team auf welche Projekte gebucht hat.

**So rechnet das Portal**
- **Soll:** Jeder Montag bis Freitag zählt 43 h ÷ 5 × Pensum (bei 100 % 8:36 h). Jeder Feiertag Mo–Fr senkt das Soll für alle, egal ob die Person an dem Tag gearbeitet hätte. Genehmigte Ferien, Krankheit und Militär senken es um genau die Stunden, die laut Einsatzplan geplant waren; der Saldo ändert sich dadurch also nie. Daraus ergeben sich Monats- und Jahressoll.
- **Verkürzte Arbeitstage:** Am 24.12., am 31.12., am Gründonnerstag und am Mittwoch vor Auffahrt sinkt das Soll um 1 h × Pensum (nur Mo–Fr). Weil um 16:00 geschlossen wird, enden die vorausgefüllten Einträge spätestens dann. Was danach zum Soll fehlt, bleibt als Minus im Saldo. Kalender und Zeiten zeigen den Hinweis beim Tag. Tage, Arbeitsschluss und Stunden stehen in der Funktion `kurztage` in `portal-wochenansicht.sql`.
- **Gearbeitet:** Vorausgefüllt mit den Stunden laut Wochenplan (Feiertage und ganze Absenztage = 0). Bei einem halben Ferientag bleibt der Block am Vormittag oder am Nachmittag stehen. Nur Abweichungen werden eingetragen.
- **Saldo:** Gearbeitet − Soll ab dem Startdatum, plus Korrekturen.

**Überzeit kompensieren**
- **Absenz anfragen → «Überzeit kompensieren»** (ganze oder halbe Tage). Genehmigt wird wie bei Ferien, im Kalender unter «Absenzen genehmigen».
- Nach der Genehmigung ist der Tag leer, das Soll bleibt. Dadurch sinkt der Saldo um die geplanten Stunden. Das Ferienguthaben ändert sich nicht.
- Reicht die Überzeit nicht, erscheint ein Hinweis; der Antrag bleibt möglich.
- Kompensationstage kommen nicht auf die Liste «app-room».

**Krankheit und Militär**
- **Absenz anfragen** oder (Admin) **Absenz erfassen → «Krankheit»** oder **«Militär»**, ganze oder halbe Tage. Anträge genehmigt die vorgesetzte Person wie bei Ferien.
- Genehmigte Tage senken das Soll um die geplanten Stunden. Stundensaldo und Ferienguthaben ändern sich nicht.
- Pro Tag gibt es nur eine Absenz. Wird jemand in den Ferien krank: die Ferien stornieren, dann die Ferientage und die Krankheitstage getrennt erfassen.
- Sie kommen nicht auf die Liste «app-room».
- Damit die Mails die richtige Art nennen, muss die aktuelle Fassung von `ferien-mail` eingespielt sein (Abschnitt 4).

**Wochenansicht**
- Jede Woche ist laut Einsatzplan mit Einträgen «Arbeit gemäss Einsatzplan» vorausgefüllt.
- Oberen oder unteren Rand ziehen: Eintrag verlängern oder verkürzen (Schritte von 15 Minuten).
- Doppelklick auf einen Eintrag (am Handy antippen): Beginn, Ende und Projekt ändern, löschen oder den ganzen Tag auf den Einsatzplan zurücksetzen.
- Doppelklick auf eine freie Stelle oder «Eintrag hinzufügen»: neuer Eintrag. Einträge dürfen sich nicht überschneiden.
- Jede Änderung wird sofort gespeichert. Ein geänderter Tag folgt späteren Änderungen am Einsatzplan nicht mehr.

**Ablauf pro Monat**
- Mitarbeitende passen unter **Zeiten** die Einträge an, wo sie vom Einsatzplan abgewichen sind, und wählen freiwillig ein Projekt.
- Ab dem letzten Werktag des Monats bestätigen sie den Monat. Danach sind die Zeiten gesperrt; solange nicht genehmigt, können sie die Bestätigung zurücknehmen.
- Die vorgesetzte Person genehmigt unten auf der Seite **Zeiten** oder weist mit Begründung zurück. Die Zahl wartender Monate steht beim Menüpunkt.
- Genehmigte Monate sind festgeschrieben (spätere Änderungen am Wochenplan ändern sie nicht mehr). Nur der Admin kann sie wieder öffnen.

## Rollen

| Rolle | Darf |
|---|---|
| Admin (HR) | Personen anlegen und ändern, Rollen und vorgesetzte Person festlegen, Einstellungen, Projekte, Absenzen für alle erfassen, Liste «app-room» |
| Vorgesetzte | eigenes Team sehen, Wochenpläne des Teams anpassen, Ferien des Teams genehmigen, ablehnen und stornieren, Zeiten des Teams genehmigen |
| Mitarbeitende | eigene Daten, eigener Wochenplan, Feiertage, Ferien beantragen und zurückziehen, Ferienkonto, Zeiten erfassen und Monat bestätigen |

## Datenschutz

- **Zugriff:** Die Zugriffsregeln gelten direkt in der Datenbank. Jede Person sieht nur sich selbst, Vorgesetzte zusätzlich ihr Team, der Admin alles.
- **Schlüssel:** Im Browser liegt nur der öffentliche «publishable» Schlüssel. Geheime Schlüssel sind nur als Secrets in Supabase hinterlegt, nie im Repository.
