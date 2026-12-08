# Feedbackgespräche Shop & Werkstatt

Formulare für die halbjährlichen Feedbackgespräche. Mitarbeitende und Vorgesetzte füllen ihr Formular über einen persönlichen Link aus, ohne Konto und ohne Passwort. Die Antworten landen in der Notion-Datenbank «Feedbackgespräche», wo pro Gespräch die Gegenüberstellung und das Protokoll entstehen. Unterschrieben wird das als PDF exportierte Protokoll in Acrobat Reader.

- `docs/index.html` – Formular für Mitarbeitende und Vorgesetzte
- `docs/hr.html` – HR-Seite (mit Passwort): Gespräche anlegen, Links und Mailtext, Stand
- `docs/fragen.json` – alle Fragen und Skalen (eine Quelle für Formular und Worker)
- `worker/worker.js` – Cloudflare Worker, schreibt in Notion
- `ANLEITUNG.md` – Einrichtung und Ablauf

Ist in `docs/config.js` keine Worker-Adresse eingetragen, laufen Formular und HR-Seite im Demo-Modus.

Personendaten und Antworten liegen ausschliesslich in Notion, nie in diesem Repository. Secrets liegen nur im Cloudflare Worker.
