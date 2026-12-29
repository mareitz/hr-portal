// Supabase Edge Function «ferien-mail»
// Wird von der Datenbank aufgerufen, wenn ein Ferienantrag gestellt oder sein Status geändert wird.
// Sie liest den Antrag selbst nach und meldet jeden Status nur einmal (Spalte «gemeldet»),
// darum kann ein gefälschter Aufruf höchstens nichts bewirken.
//
// Secrets: MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, MAIL_FROM (wie «send-email»),
//          optional PORTAL_URL (Standard: https://mareitz.github.io/hr-portal/portal/)
// SUPABASE_URL und SUPABASE_SERVICE_ROLE_KEY stellt Supabase automatisch bereit.
// Bei dieser Funktion «Verify JWT» ausschalten.

const env = (k: string) => Deno.env.get(k) ?? '';
const PORTAL = env('PORTAL_URL') || 'https://mareitz.github.io/hr-portal/portal/';

let tokenCache: { value: string; exp: number } | null = null;
async function graphToken(): Promise<string> {
  if (tokenCache && tokenCache.exp > Date.now() + 60_000) return tokenCache.value;
  const res = await fetch(`https://login.microsoftonline.com/${env('MS_TENANT_ID')}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env('MS_CLIENT_ID'), client_secret: env('MS_CLIENT_SECRET'), scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error('Microsoft-Anmeldung fehlgeschlagen: ' + (j.error_description || j.error || res.status));
  tokenCache = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return tokenCache.value;
}
async function sendMail(to: string[], subject: string, html: string) {
  if (!to.length) return;
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(env('MAIL_FROM'))}/sendMail`, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + await graphToken(), 'content-type': 'application/json' },
    body: JSON.stringify({ message: { subject, body: { contentType: 'HTML', content: html }, toRecipients: to.map(address => ({ emailAddress: { address } })) }, saveToSentItems: false }),
  });
  if (!res.ok) throw new Error('Mailversand fehlgeschlagen: ' + res.status + ' ' + await res.text());
}

const KEY = env('SUPABASE_SERVICE_ROLE_KEY');
async function db(path: string, init: RequestInit = {}) {
  const res = await fetch(env('SUPABASE_URL') + '/rest/v1/' + path, {
    ...init,
    headers: { apikey: KEY, authorization: 'Bearer ' + KEY, 'content-type': 'application/json', ...(init.headers || {}) },
  });
  if (!res.ok) throw new Error('Datenbank: ' + res.status + ' ' + await res.text());
  return res.status === 204 ? null : res.json();
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const fd = (s: string) => { const [y, m, d] = s.split('-'); return `${d}.${m}.${y}`; };
const zr = (a: any) => {
  const h = (b: boolean) => b ? ' (halber Tag)' : '';
  return a.von === a.bis ? fd(a.von) + h(a.halb_start || a.halb_ende) : `${fd(a.von)}${h(a.halb_start)} bis ${fd(a.bis)}${h(a.halb_ende)}`;
};
const tg = (n: number) => `${String(n).replace('.', ',').replace(/,0$/, '')} ${Number(n) === 1 ? 'Tag' : 'Tage'}`;
const name = (p: any) => p ? `${p.vorname} ${p.nachname}` : '';
function layout(title: string, body: string, link: string, label: string) {
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2328;line-height:1.5;max-width:560px;margin:0 auto;padding:24px">
<h2 style="margin:0 0 16px">${esc(title)}</h2>${body}
<p style="margin:24px 0"><a href="${esc(link)}" style="background:#1f2328;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;display:inline-block">${esc(label)}</a></p>
<p style="color:#6b7280;font-size:13px;margin-top:32px">Personalportal Eitzinger Sports · automatische Nachricht</p></body></html>`;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('ok');
  try {
    const { id } = await req.json();
    if (!/^[0-9a-f-]{36}$/.test(String(id))) return new Response('bad request', { status: 400 });
    const [a] = await db(`ferien_antraege?id=eq.${id}&select=*`);
    if (!a || a.gemeldet === a.status) return new Response('{}');
    const [p] = await db(`personen?id=eq.${a.person_id}&select=id,vorname,nachname,email,vorgesetzt_id`);
    let chefs: any[] = p.vorgesetzt_id ? await db(`personen?id=eq.${p.vorgesetzt_id}&select=vorname,nachname,email`) : [];
    if (!chefs.length) chefs = await db(`personen?rolle=eq.admin&select=vorname,nachname,email`);
    const [ent] = a.entschieden_von ? await db(`personen?id=eq.${a.entschieden_von}&select=vorname,nachname`) : [null];
    const antwort = a.antwort ? `<p><b>Bemerkung:</b> ${esc(a.antwort)}</p>` : '';

    const k = a.art === 'kompensation';
    const grund = ({ krankheit: 'Krankheit', militaer: 'Militär' } as Record<string, string>)[a.art];
    const ez = k || !!grund; // Einzahl: «ist» statt «sind»
    const was = grund ? `Absenz (${grund})` : k ? 'Überzeitkompensation' : 'Ferien', sind = ez ? 'ist' : 'sind';
    const antrag = grund ? `Absenzantrag (${grund})` : k ? 'Antrag auf Überzeitkompensation' : 'Ferienantrag';

    if (a.status === 'beantragt') {
      await sendMail(chefs.map(c => c.email), `${antrag} von ${name(p)}`, layout(`Neuer ${antrag}`,
        `<p>${esc(name(p))} beantragt ${grund ? 'eine ' : ''}${was}:</p><p><b>${esc(zr(a))}</b><br>${esc(tg(a.tage))}</p>${a.bemerkung ? `<p><b>Bemerkung:</b> ${esc(a.bemerkung)}</p>` : ''}`,
        PORTAL + '#/ferien', 'Antrag ansehen'));
    } else if (a.status === 'genehmigt' || a.status === 'abgelehnt') {
      const ok = a.status === 'genehmigt';
      await sendMail([p.email], ok ? `Deine ${was} ${sind} genehmigt` : `Dein ${antrag} wurde abgelehnt`, layout(ok ? `${was} genehmigt` : `${antrag} abgelehnt`,
        `<p>Hallo ${esc(p.vorname)}</p><p>${ok ? `Deine ${was} ${sind} genehmigt` : `Dein ${antrag} wurde abgelehnt`}${ent ? ' von ' + esc(name(ent)) : ''}:</p><p><b>${esc(zr(a))}</b><br>${esc(tg(a.tage))}</p>${antwort}`,
        PORTAL, 'Zum Portal'));
    } else if (a.status === 'storniert') {
      await sendMail([p.email], `Deine ${was} ${ez ? 'wurde' : 'wurden'} storniert`, layout(`${was} storniert`,
        `<p>Hallo ${esc(p.vorname)}</p><p>Deine ${ez ? `genehmigte ${was} wurde` : 'genehmigten Ferien wurden'}${ent ? ' von ' + esc(name(ent)) : ''} storniert:</p><p><b>${esc(zr(a))}</b><br>${esc(tg(a.tage))}</p>${antwort}<p>Bei Fragen melde dich bitte direkt.</p>`,
        PORTAL, 'Zum Portal'));
    } else if (a.status === 'zurueckgezogen' && a.gemeldet === 'beantragt') {
      await sendMail(chefs.map(c => c.email), `${antrag} zurückgezogen: ${name(p)}`, layout(`${antrag} zurückgezogen`,
        `<p>${esc(name(p))} hat den ${antrag} zurückgezogen:</p><p><b>${esc(zr(a))}</b></p>`, PORTAL + '#/ferien', 'Zum Portal'));
    }
    await db(`ferien_antraege?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ gemeldet: a.status }), headers: { prefer: 'return=minimal' } });
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: String((e as Error).message || e) }), { status: 500 });
  }
});
