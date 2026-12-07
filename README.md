# Feedbackgespräche Shop & Werkstatt

Web-App für die halbjährlichen Feedbackgespräche: Einladung durch HR, Selbsteinschätzung und Einschätzung der/des Vorgesetzten unabhängig voneinander, Vergleich im Gespräch, Protokoll mit drei elektronischen Unterschriften und Bonusberechnung.

- `web/` – die App (statisches HTML, Daten in Supabase). Wird automatisch auf GitHub Pages veröffentlicht.
- `supabase/schema.sql` – Datenbank und Zugriffsregeln.
- `ANLEITUNG.md` – Einrichtung Schritt für Schritt.
- `index.html` – ältere Version als claude.ai-Artifact.

Ist `web/config.js` leer, läuft die App im Demo-Modus mit Beispieldaten.

Personendaten liegen ausschliesslich in der Supabase-Datenbank, nie in diesem Repository.
