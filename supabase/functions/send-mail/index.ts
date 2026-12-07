// Supabase Edge Function «send-mail»
// Versendet die E-Mails des HR-Portals: Einladung, Erinnerung, Bitte um Unterschrift.
// - Nur angemeldete HR-Personen dürfen sie aufrufen (Prüfung über die Datenbank-Funktion is_hr).
// - Den Empfänger bestimmt die Datenbank (Mitarbeiter/in bzw. Vorgesetzte/r des Gesprächs), nicht der Aufrufer.
// - Versand über Resend (RESEND_API_KEY) oder Brevo (BREVO_API_KEY). Absender: MAIL_FROM, z. B. "HR Eitzinger Sports <hr@eitzinger.ch>".
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

type Person = { id: string; email: string; name: string; active: boolean };

async function send(to: Person, replyTo: Person | undefined, subject: string, text: string) {
  const from = Deno.env.get('MAIL_FROM');
  if (!from) throw new Error('MAIL_FROM ist nicht gesetzt (Edge Functions → Secrets).');
  const resend = Deno.env.get('RESEND_API_KEY');
  const brevo = Deno.env.get('BREVO_API_KEY');
  if (resend) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${resend}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to.email], reply_to: replyTo?.email, subject, text }),
    });
    if (!res.ok) throw new Error('Resend: ' + (await res.text()));
    return;
  }
  if (brevo) {
    const m = from.match(/^\s*(.*?)\s*<(.+)>\s*$/);
    const sender = m ? { name: m[1], email: m[2] } : { email: from.trim() };
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': brevo, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender,
        to: [{ email: to.email, name: to.name }],
        replyTo: replyTo ? { email: replyTo.email, name: replyTo.name } : undefined,
        subject,
        textContent: text,
      }),
    });
    if (!res.ok) throw new Error('Brevo: ' + (await res.text()));
    return;
  }
  throw new Error('Kein Mail-Dienst eingerichtet: RESEND_API_KEY oder BREVO_API_KEY fehlt (Edge Functions → Secrets).');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Methode nicht erlaubt' }, 405);
  try {
    const auth = req.headers.get('Authorization') ?? '';
    const apikey = req.headers.get('apikey') ?? Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    if (!auth.startsWith('Bearer ') || !apikey) return json({ error: 'Nicht angemeldet' }, 401);

    // Alle Abfragen laufen mit den Rechten der aufrufenden Person (Row Level Security).
    const db = createClient(Deno.env.get('SUPABASE_URL')!, apikey, {
      global: { headers: { Authorization: auth } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: isHr, error: hrErr } = await db.rpc('is_hr');
    if (hrErr || !isHr) return json({ error: 'Nur HR darf E-Mails versenden.' }, 403);

    const { review_id, role, kind, subject, text } = await req.json();
    if (!['self', 'mgr'].includes(role) || !['invite', 'reminder', 'sign'].includes(kind))
      return json({ error: 'Ungültige Anfrage' }, 400);
    if (typeof subject !== 'string' || typeof text !== 'string' || !subject.trim() || !text.trim() ||
        subject.length > 200 || text.length > 10000)
      return json({ error: 'Betreff oder Text fehlt oder ist zu lang.' }, 400);

    const { data: r, error: rErr } = await db.from('reviews').select('id, emp_id, mgr_id').eq('id', review_id).single();
    if (rErr || !r) return json({ error: 'Gespräch nicht gefunden.' }, 404);
    const pid = role === 'self' ? r.emp_id : r.mgr_id;
    const { data: me } = await db.rpc('current_person_id');
    const { data: ppl } = await db.from('people').select('id, email, name, active').in('id', [pid, me]);
    const to = (ppl as Person[] | null)?.find((p) => p.id === pid);
    const hr = (ppl as Person[] | null)?.find((p) => p.id === me);
    if (!to || !to.active) return json({ error: 'Die Person ist nicht aktiv oder nicht erfasst.' }, 400);

    await send(to, hr, subject.trim(), text);

    if (kind === 'invite') {
      const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Zurich' });
      await db.from('reviews').update({ [role === 'self' ? 'sent_emp' : 'sent_mgr']: today }).eq('id', review_id);
    }
    return json({ ok: true, to: to.email });
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
