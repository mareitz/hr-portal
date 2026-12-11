// Supabase Edge Function «send-email»
// Wird von Supabase Auth als «Send Email Hook» aufgerufen und verschickt die
// Anmelde-Mail über Microsoft 365 (Microsoft Graph, nicht SMTP).
//
// Secrets (Supabase → Edge Functions → Secrets):
//   SEND_EMAIL_HOOK_SECRET  aus Authentication → Hooks (beginnt mit v1,whsec_)
//   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET  aus der App-Registrierung in Microsoft Entra
//   MAIL_FROM               Absender-Postfach, z. B. info@firma.ch
// Bei dieser Funktion «Verify JWT» ausschalten (der Hook signiert selbst).

import { Webhook } from 'https://esm.sh/standardwebhooks@1.0.0';

const env = (k: string) => Deno.env.get(k) ?? '';

let tokenCache: { value: string; exp: number } | null = null;
async function graphToken(): Promise<string> {
  if (tokenCache && tokenCache.exp > Date.now() + 60_000) return tokenCache.value;
  const res = await fetch(`https://login.microsoftonline.com/${env('MS_TENANT_ID')}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env('MS_CLIENT_ID'),
      client_secret: env('MS_CLIENT_SECRET'),
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials',
    }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error('Microsoft-Anmeldung fehlgeschlagen: ' + (j.error_description || j.error || res.status));
  tokenCache = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return tokenCache.value;
}

export async function sendMail(to: string, subject: string, html: string) {
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(env('MAIL_FROM'))}/sendMail`, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + await graphToken(), 'content-type': 'application/json' },
    body: JSON.stringify({
      message: { subject, body: { contentType: 'HTML', content: html }, toRecipients: [{ emailAddress: { address: to } }] },
      saveToSentItems: false,
    }),
  });
  if (!res.ok) throw new Error('Mailversand fehlgeschlagen: ' + res.status + ' ' + await res.text());
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function layout(title: string, body: string) {
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2328;line-height:1.5;max-width:560px;margin:0 auto;padding:24px">
<h2 style="margin:0 0 16px">${esc(title)}</h2>${body}
<p style="color:#6b7280;font-size:13px;margin-top:32px">Personalportal Eitzinger Sports · automatische Nachricht</p></body></html>`;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('ok');
  const payload = await req.text();
  let data: any;
  try {
    const secret = env('SEND_EMAIL_HOOK_SECRET').replace('v1,whsec_', '');
    data = new Webhook(secret).verify(payload, Object.fromEntries(req.headers));
  } catch {
    return new Response(JSON.stringify({ error: { http_code: 401, message: 'Ungültige Signatur' } }), { status: 401, headers: { 'content-type': 'application/json' } });
  }

  const { user, email_data: d } = data;
  try {
    const link = `${env('SUPABASE_URL')}/auth/v1/verify?token=${d.token_hash}&type=${d.email_action_type}&redirect_to=${encodeURIComponent(d.redirect_to || d.site_url)}`;
    const html = layout('Anmelden im Personalportal', `
<p>Hallo</p>
<p>Klicke auf den Knopf, um dich im Personalportal anzumelden. Der Link ist eine Stunde gültig und funktioniert nur einmal.</p>
<p style="margin:24px 0"><a href="${esc(link)}" style="background:#1f2328;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;display:inline-block">Jetzt anmelden</a></p>
${d.token ? `<p>Oder gib diesen Code im Portal ein: <b style="font-size:18px;letter-spacing:2px">${esc(d.token)}</b></p>` : ''}
<p style="color:#6b7280;font-size:13px">Du hast keine Anmeldung angefordert? Dann kannst du diese Mail ignorieren.</p>`);
    await sendMail(user.email, 'Dein Anmeldelink für das Personalportal', html);
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  } catch (e) {
    console.error(e);
    // Status 200 mit Fehlerobjekt: So reicht Supabase Auth die Meldung an das Portal weiter,
    // statt nur «Unexpected status code returned from hook: 500» anzuzeigen.
    return new Response(JSON.stringify({ error: { http_code: 500, message: String((e as Error).message || e) } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
});
