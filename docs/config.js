// Verbindung zu Supabase. Werte aus Supabase → Project Settings → API kopieren.
// Der «anon public» Key ist für den Browser gedacht. Den «service_role» Key NIE hier eintragen.
// Solange supabaseUrl leer ist, startet die App im Demo-Modus mit Beispieldaten.
window.APP_CONFIG = {
  supabaseUrl: 'https://vdknwpexiuypvputlnox.supabase.co',
  supabaseAnonKey: 'sb_publishable_-a1zzt_k5-n0HzCseU94KQ_KOjxeyTz',
  // Adresse, unter der die App erreichbar ist (für die Einladungs-Mails), z. B. 'https://mareitz.github.io/feedbackgespraeche/'
  appUrl: 'https://mareitz.github.io/feedbackgespraeche/'
};
