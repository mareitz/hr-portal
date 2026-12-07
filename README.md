# Feedbackgespräche Shop & Werkstatt

Web-App für die halbjährlichen Feedbackgespräche: Einladung durch HR, Selbsteinschätzung und Einschätzung der/des Vorgesetzten unabhängig voneinander, Vergleich im Gespräch, Protokoll mit drei elektronischen Unterschriften und Bonusberechnung.

- `docs/` – die App (statisches HTML, Daten in Supabase). GitHub Pages veröffentlicht diesen Ordner automatisch.
- `supabase/schema.sql` – Datenbank und Zugriffsregeln.
- `supabase/functions/send-mail/` – Edge Function für den automatischen Mailversand.
- `ANLEITUNG.md` – Einrichtung Schritt für Schritt.
- `index.html` – ältere Version als claude.ai-Artifact.

Ist `docs/config.js` leer, läuft die App im Demo-Modus mit Beispieldaten.

Personendaten liegen ausschliesslich in der Supabase-Datenbank, nie in diesem Repository.
