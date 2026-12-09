# Feedbackgespräche: Einrichtung und Ablauf

## So funktioniert es

1. **HR** öffnet `https://mareitz.github.io/hr-portal/hr.html`, meldet sich mit dem HR-Passwort an und legt ein Gespräch an (Periode standardmässig das aktuelle Jahr). Dabei entsteht in Notion unter *Administration → Personal → Mitarbeiter-Gespräche → Feedbackgespräche* eine Seite für dieses Gespräch.
2. Die HR-Seite zeigt zwei **persönliche Links** (Mitarbeiter/in und Vorgesetzte/r). HR kopiert sie und verschickt sie selbst, z. B. über Outlook.
3. Beide füllen ihr Formular aus, ohne Konto. Zu jeder Bewertung gehört eine Begründung, ausser bei «n.b.». Der Entwurf bleibt auf ihrem Gerät gespeichert. Nach dem Abgeben können sie ihre Antworten **als PDF speichern**. Der Link ist danach gesperrt.
4. In der Notion-Seite erscheint automatisch die **Gegenüberstellung**: Teil A mit MA, VG und einer leeren Spalte «Final», Abweichungen von 2 oder mehr Stufen sind mit ⚠️ markiert. Darunter die Teile B–D.
5. **Gespräch**: HR zeigt die Notion-Seite, trägt die Final-Werte, Vereinbarungen und Bemerkungen ein.
6. **Unterschrift**: In Notion oben rechts **••• → Exportieren → PDF**. Das PDF in Acrobat Reader öffnen, **Ausfüllen & unterschreiben**, alle drei unterschreiben (am einfachsten direkt im Gespräch auf einem Gerät).
7. Das unterschriebene PDF in der Notion-Seite bei **Unterschriebenes Protokoll** ablegen und den Status auf **Abgeschlossen** setzen. Danach sind beide Links gesperrt.

Die Bonusberechnung macht HR separat.

**Wieder öffnen:** Hat jemand zu früh abgegeben, auf der HR-Seite beim Gespräch «Wieder öffnen». Die Person ändert ihre Antworten über denselben Link. Bereits eingetragene Final-Werte bleiben beim Neuaufbau der Gegenüberstellung erhalten, andere Änderungen im Bereich «Gegenüberstellung» nicht. Notizen deshalb unter «Abschluss» festhalten.

**Wer sieht was:** Mitarbeitende und Vorgesetzte sehen nur ihr eigenes Formular. Notion sieht nur, wer im Workspace Zugriff auf die Datenbank hat. Gäste in Ihrem Workspace sehen die Datenbank nicht, solange Sie sie nicht mit ihnen teilen.

---

## Einmalige Einrichtung

### 1. Notion-Integration

1. [notion.so/profile/integrations](https://www.notion.so/profile/integrations) öffnen → **Neue Integration**.
2. Name `Feedbackgespräche`, Ihren Workspace wählen, Typ **Intern** → Speichern.
3. Unter *Funktionen* müssen **Inhalte lesen**, **Inhalte aktualisieren** und **Inhalte einfügen** aktiv sein. Benutzerinformationen braucht es nicht.
4. Den **Internal Integration Secret** (beginnt mit `ntn_`) kopieren. Er kommt in Schritt 2 in Cloudflare, sonst nirgends hin.
5. In Notion die Datenbank **Feedbackgespräche** öffnen → oben rechts **•••** → **Verbindungen** → `Feedbackgespräche` hinzufügen.

### 2. Cloudflare Worker

1. Auf [dash.cloudflare.com](https://dash.cloudflare.com) ein Gratis-Konto anlegen.
2. **Workers & Pages → Create → Worker**, Name `feedbackgespraeche`, **Deploy**.
3. **Edit code**, den ganzen Inhalt von `worker/worker.js` einfügen, **Deploy**.
4. Im Worker unter **Settings → Variables and Secrets** drei Einträge vom Typ **Secret** anlegen:
   - `NOTION_TOKEN`: der Schlüssel aus Schritt 1
   - `HR_PASSWORD`: ein Passwort für die HR-Seite (mindestens 12 Zeichen)
   - `LINK_SECRET`: ein langer Zufallswert, z. B. im Terminal erzeugt mit `openssl rand -base64 32`
5. Die Adresse des Workers notieren (z. B. `https://feedbackgespraeche.ihr-name.workers.dev`).

Wichtig: Wird `LINK_SECRET` später geändert, werden alle bereits verschickten Links ungültig.

### 3. Worker-Adresse eintragen

In `docs/config.js` bei `apiUrl` die Worker-Adresse eintragen und auf GitHub hochladen. Nach ca. einer Minute ist die Seite aktualisiert.

---

## Änderungen

- **Fragen ändern:** in `docs/fragen.json`. Formular und Notion-Gegenüberstellung übernehmen die Änderung automatisch. Laufende Gespräche nicht während der Ausfüllphase ändern.
- **Gewichtung ändern:** Feld `"w"` (1, 2 oder 3) beim Kriterium in `docs/fragen.json`. Das Formular zeigt «zählt n-fach», Notion die Spalte «Faktor». Die Durchschnitte MA, VG und Final werden gewichtet berechnet (ohne n.b.). Den Final-Durchschnitt rechnet der Button «Gegenüberstellung in Notion neu aufbauen» aus den eingetragenen Final-Werten.
- **Worker ändern:** `worker/worker.js` im Cloudflare-Editor ersetzen und **Deploy**.

## Betrieb und Datenschutz

- Cloudflare leitet die Antworten nur weiter und speichert nichts. Gespeichert wird in Notion (Server in den USA). Die Mitarbeitenden sollten das wissen, z. B. mit einem Satz in der Einladung oder im Personalreglement.
- Die Links sind persönlich und lassen sich nicht erraten. Wer einen Link hat, kann das Formular bis zur Abgabe ausfüllen. Darum Links nur direkt an die Person schicken.
- HR-Passwort ändern: in Cloudflare das Secret `HR_PASSWORD` neu setzen.
