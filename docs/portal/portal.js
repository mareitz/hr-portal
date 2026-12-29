/* Personalportal – Etappe 1: Login, Übersicht, Team, Admin (Personen, Wochenmuster, Einstellungen) */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const C = window.PORTAL_CONFIG || {};
const sb = createClient(C.supabaseUrl, C.supabaseKey, { auth: { flowType: 'implicit', persistSession: true, detectSessionInUrl: true } });

/* ---------- Hilfen ---------- */
const $ = s => document.querySelector(s);
const app = $('#app');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ds = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const pd = s => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
const fd = s => { if (!s) return '–'; const [y, m, d] = String(s).slice(0, 10).split('-'); return d + '.' + m + '.' + y; };
const today = () => ds(new Date());
const n1 = v => (Math.round(v * 10) / 10).toLocaleString('de-CH', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const hm = h => { const m = Math.round(h * 60); return Math.floor(m / 60) + ':' + pad(m % 60); };
const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const DAYS_L = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const ROLLEN = { admin: 'Admin (HR)', vorgesetzt: 'Vorgesetzte:r', mitarbeitend: 'Mitarbeiter:in' };
const name = p => p ? p.vorname + ' ' + p.nachname : '–';
let toastT;
function toast(t) { let el = $('.toast'); if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.append(el); } el.textContent = t; clearTimeout(toastT); toastT = setTimeout(() => el.remove(), 3600); }

function fehler(e) {
  const m = String(e?.message || e || '');
  if (/Microsoft-Anmeldung|Mailversand/.test(m)) return 'Die Anmelde-Mail konnte nicht verschickt werden. ' + m;
  if (/nicht freigeschaltet|Database error saving new user/i.test(m)) return 'Diese E-Mail-Adresse ist für das Personalportal nicht freigeschaltet. Wende dich an HR.';
  if (/rate limit|security purposes/i.test(m)) return 'Zu viele Versuche. Bitte warte kurz und versuche es dann nochmals.';
  if (/expired|invalid/i.test(m) && /token|otp/i.test(m)) return 'Der Code ist abgelaufen oder falsch. Fordere einen neuen an.';
  if (/personen_email_key|duplicate key.*email/i.test(m)) return 'Diese E-Mail-Adresse ist bereits erfasst.';
  if (/ferien_korrekturen_tage_check/.test(m)) return 'Die Anzahl Tage darf nicht 0 sein.';
  if (/zeit_korrekturen_stunden_check/.test(m)) return 'Die Anzahl Stunden darf nicht 0 sein.';
  if (/zeit_aufgaben_aufgabe_id_fkey|foreign key/i.test(m)) return 'Auf dieses Projekt wurden schon Stunden gebucht. Archiviere es stattdessen.';
  if (/check constraint/i.test(m)) return 'Bitte prüfe die Eingaben (z. B. Zeiten, Pensum oder Daten).';
  if (/row-level security/i.test(m)) return 'Dafür fehlt dir die Berechtigung.';
  return m || 'Unbekannter Fehler';
}
const must = ({ data, error }) => { if (error) throw error; return data; };

/* ---------- Zustand ---------- */
let me = null, EIN = null;
let abmeldeGrund = ''; // Hinweis für die Anmeldeseite, überlebt das Ereignis SIGNED_OUT
const isAdmin = () => me?.rolle === 'admin';
const isChef = () => me?.rolle === 'vorgesetzt' || isAdmin();

/* ---------- Berechnungen ---------- */
const stunden = r => {
  const t = s => { if (!s) return 0; const [h, m] = s.split(':').map(Number); return h + m / 60; };
  return (r?.von1 ? t(r.bis1) - t(r.von1) : 0) + (r?.von2 ? t(r.bis2) - t(r.von2) : 0);
};
const sollWoche = p => (p.pensum / 100) * Number(EIN.vollzeit_stunden);
// Aktuelle Version des Wochenmusters (gueltig_ab <= Stichtag) als Array Mo–Sa
function musterAm(rows, stichtag = today()) {
  const versionen = [...new Set(rows.map(r => r.gueltig_ab))].sort();
  const v = versionen.filter(x => x <= stichtag).pop();
  if (!v) return null;
  return { ab: v, tage: DAYS.map((_, i) => rows.find(r => r.gueltig_ab === v && r.wochentag === i + 1) || null) };
}

/* Anmeldelink per Mail (Selbstanmeldung und Einladung durch den Admin; die eigene Anmeldung bleibt bestehen) */
const linkSenden = email => sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true } });

/* ---------- Login ---------- */
function loginView(msg) {
  $('#nav').hidden = true; $('#logout').hidden = true; $('#who').textContent = '';
  app.innerHTML = `<div class="narrow"><h1>Anmelden</h1><p class="sub">Gib deine E-Mail-Adresse ein. Du erhältst einen Link und einen Code zum Anmelden.</p>
   ${msg ? `<div class="note bad">${esc(msg)}</div><br>` : ''}
   <form id="lf"><div class="field"><label for="em">E-Mail-Adresse</label><input type="email" id="em" autocomplete="email" required></div>
   <button class="btn" type="submit">Anmeldelink senden</button><div class="err" id="lerr" role="alert"></div></form></div>`;
  $('#lf').onsubmit = async e => {
    e.preventDefault();
    const email = $('#em').value.trim().toLowerCase(), b = e.submitter; b.disabled = true; $('#lerr').textContent = '';
    const { error } = await linkSenden(email);
    b.disabled = false;
    if (error) { $('#lerr').textContent = fehler(error); return; }
    codeView(email);
  };
}
function codeView(email) {
  app.innerHTML = `<div class="narrow"><h1>Schau in dein Postfach</h1><p class="sub">Wir haben eine Mail an <b>${esc(email)}</b> geschickt. Klicke auf den Link darin oder gib hier den Code ein.</p>
   <form id="cf"><div class="field"><label for="code">Code aus der Mail</label><input type="text" id="code" inputmode="numeric" autocomplete="one-time-code" required></div>
   <div class="btns"><button class="btn" type="submit">Anmelden</button><button class="btn ghost" type="button" id="back">Andere Adresse</button></div><div class="err" id="cerr" role="alert"></div></form>
   <p class="small" style="margin-top:20px">Keine Mail erhalten? Schau im Spam-Ordner nach oder fordere nach einer Minute einen neuen Link an.</p></div>`;
  $('#back').onclick = () => loginView();
  $('#cf').onsubmit = async e => {
    e.preventDefault(); $('#cerr').textContent = '';
    const { error } = await sb.auth.verifyOtp({ email, token: $('#code').value.trim(), type: 'email' });
    if (error) $('#cerr').textContent = fehler(error);
  };
}

/* ---------- Start ---------- */
async function start(session) {
  if (!session) { me = null; const grund = abmeldeGrund; abmeldeGrund = ''; return loginView(grund); }
  try {
    me = must(await sb.from('personen').select('*').eq('user_id', session.user.id).maybeSingle());
    EIN = must(await sb.from('einstellungen').select('*').eq('id', 1).single());
  } catch (e) { app.innerHTML = `<div class="note bad">${esc(fehler(e))}</div>`; return; }
  if (!me) {
    // signOut() löst SIGNED_OUT aus, das start(null) aufruft und dort den Hinweis anzeigt
    abmeldeGrund = `Die Adresse ${session.user.email} ist im Portal keiner Person zugeordnet. Melde dich mit der Adresse an, die bei HR erfasst ist, oder wende dich an HR.`;
    const { error } = await sb.auth.signOut();
    if (error) loginView(abmeldeGrund);
    return;
  }
  $('#who').textContent = name(me);
  $('#logout').hidden = false;
  const nav = $('#nav'); nav.hidden = false;
  nav.innerHTML = `<a href="#/">Übersicht</a><a href="#/zeiten">Zeiten${isChef() ? ' <span class="chip" id="z_offen" hidden></span>' : ''}</a><a href="#/kalender">Kalender${isChef() ? ' <span class="chip" id="offen" hidden></span>' : ''}</a>${isChef() ? '<a href="#/team">Team</a>' : ''}${isAdmin() ? '<a href="#/admin">Admin</a><a href="#/approom">app-room <span class="chip" id="ar_offen" hidden></span></a>' : ''}`;
  route();
  offenZaehlen();
}
async function offenZaehlen() {
  if (!isChef()) return;
  let q = sb.from('ferien_antraege').select('id', { count: 'exact', head: true }).eq('status', 'beantragt');
  if (!isAdmin()) q = q.neq('person_id', me.id);
  const { count } = await q;
  const el = $('#offen'); if (el) { el.hidden = !count; el.textContent = count || ''; }
  const { count: zc } = await sb.from('zeit_monate').select('person_id', { count: 'exact', head: true }).eq('status', 'bestaetigt').neq('person_id', me.id);
  const ez = $('#z_offen'); if (ez) { ez.hidden = !zc; ez.textContent = zc || ''; }
  if (isAdmin()) {
    const { count: n } = await sb.from('approom_auftraege').select('id', { count: 'exact', head: true }).eq('status', 'offen');
    const e2 = $('#ar_offen'); if (e2) { e2.hidden = !n; e2.textContent = n || ''; }
  }
}
$('#logout').onclick = async () => { await sb.auth.signOut(); location.hash = ''; };

async function route() {
  if (!me) return;
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
  const h = location.hash.replace(/^#/, '') || '/';
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', h === a.getAttribute('href').slice(1) || (h.startsWith('/person') && a.getAttribute('href') === (isAdmin() ? '#/admin' : '#/team')) || (h === '/ferien' && a.getAttribute('href') === '#/kalender') || (h.startsWith('/zeiten/') && a.getAttribute('href') === '#/zeiten')));
  document.body.classList.toggle('weit', /^\/(zeiten|kalender|ferien)/.test(h));
  app.innerHTML = '<p class="small">Wird geladen …</p>';
  try {
    if (h === '/zeiten') return await zeitenView(me.id);
    const zm = h.match(/^\/zeiten\/([0-9a-f-]{36})$/);
    if (zm && isChef()) return await zeitenView(zm[1]);
    if (h === '/kalender') return await kalenderView();
    if (h === '/ferien') return await kalenderView(true); // alte Links aus Mails
    if (h === '/team' && isChef()) return await teamView();
    if (h === '/admin' && isAdmin()) return await adminView();
    if (h === '/approom' && isAdmin()) return await approomView();
    if (h === '/admin/neu' && isAdmin()) return await personView(null);
    const m = h.match(/^\/person\/([0-9a-f-]{36})$/);
    if (m && isChef()) return await personView(m[1]);
    return await homeView();
  } catch (e) { app.innerHTML = `<div class="note bad">${esc(fehler(e))}</div>`; }
}
addEventListener('hashchange', route);

/* ---------- Übersicht (eigene Daten) ---------- */
async function homeView() {
  const jahr = new Date().getFullYear();
  const [wm, regeln, chef, fei, konto, antr, saldo] = await Promise.all([
    sb.from('wochenmuster').select('*').eq('person_id', me.id).then(must),
    sb.from('wochenplan_regeln').select('*').eq('person_id', me.id).order('erstellt').then(must),
    me.vorgesetzt_id ? sb.from('personen').select('vorname,nachname,email').eq('id', me.vorgesetzt_id).maybeSingle().then(must) : null,
    sb.rpc('feiertage', { j: jahr }).then(must),
    sb.rpc('ferien_konto', { p: me.id, j: jahr }).then(must),
    sb.from('ferien_antraege').select('*').eq('person_id', me.id).gte('bis', (jahr - 1) + '-01-01').order('von', { ascending: false }).then(must),
    sb.rpc('zeit_saldo', { p: me.id, bis: today() }).then(must),
  ]);
  const akt = musterAm(wm), meineRegeln = regeln.filter(r => (!r.plan_ab || r.plan_ab === akt?.ab) && (!r.gueltig_bis || r.gueltig_bis >= today()));
  const ist = akt ? akt.tage.reduce((a, r) => a + stunden(r), 0) : 0;
  const kt = await kurztage(jahr);
  const kommende = [...fei, ...Object.entries(kt).map(([datum, k]) => ({ datum, name: `${k.name} (${k.kurz})` }))].filter(f => f.datum >= today()).sort((a, b) => a.datum < b.datum ? -1 : 1);
  const jahre = ferienJahre(antr), konten = [konto, ...await Promise.all(jahre.slice(1).map(j => sb.rpc('ferien_konto', { p: me.id, j }).then(must)))];
  app.innerHTML = `<h1>Hallo ${esc(me.vorname)}</h1><p class="sub">${esc(ROLLEN[me.rolle])} · Pensum ${n1(me.pensum)} %${chef ? ' · vorgesetzt: ' + esc(name(chef)) : ''}</p>
   <p>Stundensaldo bis heute: <b class="${vz(Number(saldo || 0))}">${hmV(Number(saldo || 0))} h</b> · <a href="#/zeiten">Zeiten erfassen</a></p>
   <div class="btns" style="margin:16px 0 8px"><button class="btn" id="neu">Absenz anfragen</button></div>
   ${ferienHTML(jahre, konten, antr, true)}
   <h2>Dein Wochenplan</h2>
   <p class="small">Soll ${hm(sollWoche(me))} h pro Woche · geplant ${akt ? hm(ist) + ' h' : '–'}</p>${akt ? planTabelle(akt) : '<div class="empty">Für dich ist noch kein Wochenplan hinterlegt.</div>'}
   ${meineRegeln.length ? `<h3 style="margin-top:18px">Abweichungen im Rhythmus</h3>${regelnHTML(meineRegeln, false)}` : ''}
   <h2>Feiertage und verkürzte Arbeitstage ${jahr}</h2>
   ${kommende.length ? `<table class="tbl">${kommende.map(f => `<tr><td class="nowrap">${fd(f.datum)}</td><td>${esc(f.name)}</td></tr>`).join('')}</table>` : `<p class="small">Keine weiteren Feiertage in diesem Jahr.</p>`}`;
  $('#neu').onclick = () => ferienDialog(homeView);
  zurueckziehenButtons(homeView);
}
function planTabelle(akt, bis) {
  return `<p class="small">Gültig ab ${fd(akt.ab)}${bis ? ' bis ' + fd(bis) : ''}</p><table class="tbl"><thead><tr><th>Tag</th><th>Zeiten</th><th class="num">Stunden</th></tr></thead><tbody>
   ${akt.tage.map((r, i) => `<tr><td>${DAYS_L[i]}</td><td>${r?.von1 ? esc(r.von1.slice(0, 5) + '–' + r.bis1.slice(0, 5)) + (r.von2 ? ' · ' + esc(r.von2.slice(0, 5) + '–' + r.bis2.slice(0, 5)) : '') : '<span class="small">frei</span>'}</td><td class="num">${r?.von1 ? hm(stunden(r)) : ''}</td></tr>`).join('')}
   </tbody></table>`;
}

/* ---------- Ferien ---------- */
const STATUS = { beantragt: ['beantragt', 'y'], genehmigt: ['genehmigt', 'ok'], abgelehnt: ['abgelehnt', 'bad'], zurueckgezogen: ['zurückgezogen', ''], storniert: ['storniert', 'bad'] };
const tg = v => { const n = Number(v); return (Number.isInteger(n) ? String(n) : n.toFixed(1)) + (n === 1 ? ' Tag' : ' Tage'); };
const istKomp = a => a.art === 'kompensation';
const zeitraum = a => a.von === a.bis ? fd(a.von) + (a.halb_start || a.halb_ende ? (a.halbtag === 'vormittag' ? ' (Vormittag frei)' : a.halbtag === 'nachmittag' ? ' (Nachmittag frei)' : ' (halber Tag)') : '') : `${fd(a.von)}${a.halb_start ? ' (½)' : ''} – ${fd(a.bis)}${a.halb_ende ? ' (½)' : ''}`;
function sperreBetroffen(von, bis) {
  for (let y = +von.slice(0, 4); y <= +bis.slice(0, 4); y++) if (von <= `${y}-${EIN.sperre_bis}` && bis >= `${y}-${EIN.sperre_von}`) return true;
  return false;
}
const tm = mmdd => { const [m, d] = mmdd.split('-').map(Number); return `${d}. ${['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'][m - 1]}`; };
const sperreText = () => `Vom ${tm(EIN.sperre_von)} bis ${tm(EIN.sperre_bis)} gilt Feriensperre (Hochsaison).`;
function kontoHTML(k) {
  const ueText = k.uebertrag > 0 ? (k.verfallen > 0 ? `${tg(k.uebertrag)} aus dem Vorjahr, davon ${tg(k.verfallen)} Ende Februar verfallen` : `${tg(k.uebertrag)} aus dem Vorjahr, bis ${fd(k.uebertrag_bis)} zu beziehen${k.uebertrag_offen < k.uebertrag ? ` (noch ${tg(k.uebertrag_offen)} offen)` : ''}`) : '';
  return `<div class="stats">
    <div class="stat"><small>Verfügbar</small><b>${tg(k.verfuegbar)}</b></div>
    <div class="stat"><small>Anspruch ${k.jahr}</small><b>${tg(k.anspruch)}</b></div>
    <div class="stat"><small>Genehmigt</small><b>${tg(k.genommen)}</b></div>
    <div class="stat"><small>Beantragt, offen</small><b>${tg(k.beantragt)}</b></div>
   </div>
   ${ueText ? `<p class="small">Übertrag: ${ueText}.</p>` : ''}${Number(k.korrektur) ? `<p class="small">Korrekturen durch HR: ${Number(k.korrektur) > 0 ? '+' : ''}${tg(k.korrektur)}</p>` : ''}`;
}
function antraegeHTML(rows, eigene, personen) {
  if (!rows.length) return eigene ? '' : '<p class="small">Keine Ferienanträge.</p>';
  return `<table class="tbl"><thead><tr>${personen ? '<th>Person</th>' : ''}<th>Zeitraum</th><th class="num">Tage</th><th>Status</th><th></th></tr></thead><tbody>
   ${rows.map(a => `<tr>${personen ? `<td>${esc(name(personen[a.person_id]))}</td>` : ''}<td>${zeitraum(a)}${a.bemerkung ? `<div class="small">${esc(a.bemerkung)}</div>` : ''}${a.antwort ? `<div class="small">Antwort: ${esc(a.antwort)}</div>` : ''}</td>
     <td class="num">${n1(a.tage)}</td><td><span class="chip ${STATUS[a.status][1]}">${STATUS[a.status][0]}</span></td>
     <td class="num">${eigene && a.status === 'beantragt' ? `<button class="btn ghost sm" data-zurueck="${a.id}">Zurückziehen</button>` : ''}</td></tr>`).join('')}
   </tbody></table>`;
}
// Laufendes Jahr, dazu das nächste ab Oktober oder sobald dafür ein Antrag besteht
function ferienJahre(alle) { const antr = alle.filter(a => !istKomp(a)); const j = new Date().getFullYear(); return new Date().getMonth() >= 9 || antr.some(a => a.bis >= `${j + 1}-01-01`) ? [j, j + 1] : [j]; }
function ferienHTML(jahre, konten, alle, eigene) {
  const antr = alle.filter(a => !istKomp(a)), komp = alle.filter(istKomp);
  return jahre.map((j, i) => {
    const rows = antr.filter(a => i ? a.bis >= `${j}-01-01` : a.von <= `${j}-12-31`);
    return `<h2>Ferien ${j}</h2>${kontoHTML(konten[i])}${rows.length ? antraegeHTML(rows, eigene) : `<p class="small">Keine Ferienanträge für ${j}.</p>`}`;
  }).join('') + (komp.length ? `<h2>Überzeitkompensation</h2>${antraegeHTML(komp, eigene)}` : '');
}
// Personenansicht: alle Jahre mit Daten, dazu lückenlos ab Einführung des Ferienkontos bis nächstes Jahr
function alleFerienJahre(antr, korr) {
  const j = new Date().getFullYear(), jahre = new Set([j, j + 1, ...korr.map(k => k.jahr)]);
  for (let y = Number(EIN.ferien_start_jahr); y < j; y++) jahre.add(y);
  antr.forEach(a => { for (let y = +a.von.slice(0, 4); y <= +a.bis.slice(0, 4); y++) jahre.add(y); });
  return [...jahre].sort((a, b) => a - b);
}
function ferienJahrHTML(j, konto, alle, korr) {
  const imJahr = alle.filter(a => a.von <= `${j}-12-31` && a.bis >= `${j}-01-01`), antr = imJahr.filter(a => !istKomp(a)), komp = imJahr.filter(istKomp);
  return `${kontoHTML(konto)}${antr.length ? antraegeHTML(antr, false) : `<p class="small">Keine Ferienanträge für ${j}.</p>`}
    ${komp.length ? `<h3 style="margin-top:24px">Überzeitkompensation ${j}</h3>${antraegeHTML(komp, false)}` : ''}
    <h3 style="margin-top:24px">Korrekturen und Übertrag ${j}</h3>
    ${korr.length ? `<table class="tbl"><thead><tr><th>Art</th><th class="num">Tage</th><th>Bemerkung</th><th></th></tr></thead><tbody>${korr.map(k => `<tr><td>${k.art === 'uebertrag' ? 'Übertrag' : 'Korrektur'}</td><td class="num">${Number(k.tage) > 0 ? '+' : ''}${n1(k.tage)}</td><td>${esc(k.bemerkung)}</td><td class="num">${isAdmin() ? `<button class="btn ghost sm" data-delk="${k.id}">Löschen</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="small">Keine.</p>'}`;
}
/* Auswahl per Chips: ein Knopf je Eintrag, sichtbar ist nur der gewählte Inhalt. eintraege: [{ wert, text, html }] */
function chipsHTML(gruppe, titel, eintraege, wahl) {
  return `<div class="wahl" role="group" aria-label="${esc(titel)}">${eintraege.map(e => `<button type="button" data-wahl="${gruppe}" data-wert="${esc(e.wert)}" aria-pressed="${e.wert === wahl}">${e.text}</button>`).join('')}</div>
   ${eintraege.map(e => `<div data-inhalt="${gruppe}" data-wert="${esc(e.wert)}" ${e.wert === wahl ? '' : 'hidden'}>${e.html}</div>`).join('')}`;
}
function chipsAktivieren(gruppe, gewaehlt) {
  const knoepfe = document.querySelectorAll(`[data-wahl="${gruppe}"]`);
  knoepfe.forEach(b => b.onclick = () => {
    knoepfe.forEach(x => x.setAttribute('aria-pressed', x === b));
    document.querySelectorAll(`[data-inhalt="${gruppe}"]`).forEach(x => x.hidden = x.dataset.wert !== b.dataset.wert);
    gewaehlt(b.dataset.wert);
  });
}
function zurueckziehenButtons(neuLaden) {
  document.querySelectorAll('[data-zurueck]').forEach(b => b.onclick = async () => {
    if (!confirm('Antrag zurückziehen?')) return;
    try { must(await sb.from('ferien_antraege').update({ status: 'zurueckgezogen' }).eq('id', b.dataset.zurueck)); toast('Zurückgezogen'); neuLaden(); }
    catch (e) { toast(fehler(e)); }
  });
}
/* Modaler Dialog: wird beim Schliessen (Esc, Abbrechen, nach dem Speichern) wieder entfernt */
function dialogAuf(titel, breit) {
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg' + (breit ? ' breit' : '');
  dlg.setAttribute('aria-label', titel);
  dlg.innerHTML = '<div class="dlg-box"></div>';
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  return dlg;
}
function ferienDialog(nachher) {
  const dlg = dialogAuf('Absenz anfragen');
  antragForm(dlg.firstChild, me, gesendet => { dlg.close(); if (gesendet) { offenZaehlen(); nachher(); } });
  dlg.showModal(); $('#a_von').focus();
}
function antragForm(box, person, fertig) {
  box.innerHTML = `<form id="af" class="card form"${fertig ? '' : ' style="margin-bottom:20px"'}><h3>Absenz anfragen</h3>
    <div class="field" role="radiogroup" aria-label="Art"><label><input type="radio" name="a_art" value="ferien" checked> Ferien</label> <label><input type="radio" name="a_art" value="kompensation"> Überzeit kompensieren</label></div>
    <div class="fgrid">
     <div class="field"><label for="a_von">Von</label><input type="date" id="a_von" required></div>
     <div class="field"><label for="a_bis">Bis</label><input type="date" id="a_bis" required></div>
    </div>
    <div class="field"><label><input type="checkbox" id="a_hs"> <span id="hs_l">Erster Tag nur halb</span></label><label id="he_w"><input type="checkbox" id="a_he"> Letzter Tag nur halb</label>
     <div id="ht_w" hidden style="margin-top:6px"><label><input type="radio" name="a_ht" value="vormittag"> Vormittag frei</label> <label><input type="radio" name="a_ht" value="nachmittag"> Nachmittag frei</label></div></div>
    <div class="field"><label for="a_bem">Bemerkung (freiwillig)</label><textarea id="a_bem" maxlength="1000" style="min-height:60px"></textarea></div>
    <div class="note" id="a_info" hidden></div>
    <div class="btns" style="margin-top:14px"><button class="btn" type="submit">Antrag senden</button><button class="btn ghost" type="button" id="a_abbr">Abbrechen</button></div>
    <div class="err" id="aerr" role="alert"></div></form>`;
  const v = () => $('#a_von').value, b = () => $('#a_bis').value;
  let seq = 0, saldo = null;
  const konten = {}, art = () => document.querySelector('input[name="a_art"]:checked').value;
  const upd = async ev => {
    if (ev?.target?.id === 'a_von' && v() && (!b() || b() < v())) $('#a_bis').value = v();
    const ein = v() && b() && v() === b();
    $('#he_w').hidden = !!ein; $('#hs_l').textContent = ein ? 'Nur ein halber Tag' : 'Erster Tag nur halb';
    $('#ht_w').hidden = !(ein && $('#a_hs').checked);
    const info = $('#a_info');
    if (!v() || !b() || b() < v()) { info.hidden = true; return; }
    const my = ++seq;
    const teile = [], hs = $('#a_hs').checked, he = ein ? hs : $('#a_he').checked;
    if (art() === 'kompensation') try {
      const [tage, std, sal] = await Promise.all([
        sb.rpc('ferien_tage', { p: person.id, d_von: v(), d_bis: b(), hs, he }).then(must),
        sb.rpc('absenz_stunden', { p: person.id, d_von: v(), d_bis: b(), hs, he, ht: document.querySelector('input[name="a_ht"]:checked')?.value || null }).then(must),
        saldo ||= sb.rpc('zeit_saldo', { p: person.id, bis: today() }).then(must)]);
      if (my !== seq) return;
      const rest = Number(sal || 0) - Number(std);
      teile.push(Number(tage) > 0 ? `Dieser Antrag umfasst <b>${tg(tage)}</b> und senkt deinen Stundensaldo um <b>${hm(Number(std))} h</b>. Dein Ferienguthaben bleibt gleich.` : '<span class="warn">In diesem Zeitraum hast du keine Arbeitstage.</span>');
      teile.push(`Saldo heute ${hmV(Number(sal || 0))} h, danach ${hmV(rest)} h.${rest < -0.004 ? ' <span class="warn">Deine Überzeit reicht dafür nicht.</span>' : ''}`);
    } catch (er) { if (my !== seq) return; teile.push(esc(fehler(er))); }
    else try { // pro Kalenderjahr zählen, damit auch das Guthaben im neuen Jahr stimmt
      const jahre = []; for (let j = +v().slice(0, 4); j <= +b().slice(0, 4) && jahre.length < 3; j++) jahre.push(j);
      const teil = await Promise.all(jahre.map(async j => {
        const von = v() > `${j}-01-01` ? v() : `${j}-01-01`, bis = b() < `${j}-12-31` ? b() : `${j}-12-31`;
        const [tage, konto] = await Promise.all([
          sb.rpc('ferien_tage', { p: person.id, d_von: von, d_bis: bis, hs: hs && von === v(), he: he && bis === b() }).then(must),
          konten[j] ||= sb.rpc('ferien_konto', { p: person.id, j }).then(must)]);
        return { j, tage: Number(tage), konto };
      }));
      if (my !== seq) return;
      const total = teil.reduce((a, x) => a + x.tage, 0);
      teile.push(total > 0 ? `Dieser Antrag braucht <b>${tg(total)}</b>. Gezählt werden nur deine Arbeitstage laut Wochenplan, ohne Feiertage.` : '<span class="warn">In diesem Zeitraum hast du keine Arbeitstage.</span>');
      teil.forEach(x => teile.push(`Guthaben ${x.j}: ${tg(x.konto.verfuegbar)} verfügbar${teil.length > 1 ? `, davon braucht dieser Antrag ${tg(x.tage)}` : ''}.${x.tage > Number(x.konto.verfuegbar) ? ' <span class="warn">Das reicht nicht.</span>' : ''}`));
    } catch (er) { if (my !== seq) return; teile.push(esc(fehler(er))); }
    if (art() === 'ferien' && sperreBetroffen(v(), b())) teile.push(sperreText());
    info.innerHTML = teile.map(t => `<div>${t}</div>`).join(''); info.hidden = false;
  };
  box.querySelector('#af').addEventListener('input', upd);
  box.querySelector('#af').addEventListener('change', upd);
  $('#a_abbr').onclick = () => fertig ? fertig(false) : box.innerHTML = '';
  $('#a_von').focus();
  $('#af').onsubmit = async e => {
    e.preventDefault(); $('#aerr').textContent = '';
    if (b() < v()) { $('#aerr').textContent = 'Das Enddatum liegt vor dem Startdatum.'; return; }
    const ein = v() === b();
    const ht = document.querySelector('input[name="a_ht"]:checked')?.value || null;
    if (ein && $('#a_hs').checked && !ht) { $('#aerr').textContent = 'Bitte wähle, ob du am Vormittag oder am Nachmittag frei nimmst.'; return; }
    try {
      must(await sb.from('ferien_antraege').insert({ person_id: person.id, art: art(), von: v(), bis: b(), halb_start: $('#a_hs').checked, halb_ende: ein ? $('#a_hs').checked : $('#a_he').checked, halbtag: ein && $('#a_hs').checked ? ht : null, bemerkung: $('#a_bem').value.trim() || null }));
      toast('Antrag gesendet'); fertig ? fertig(true) : route();
    } catch (er) { $('#aerr').textContent = fehler(er); }
  };
}

/* Abschnitt «Ferien genehmigen» unten auf der Kalender-Seite (nur Vorgesetzte und Admin) */
async function genehmigenAbschnitt(box, neuLaden) {
  const pers = must(await sb.from('personen').select('id,vorname,nachname,vorgesetzt_id').order('nachname'));
  const P = Object.fromEntries(pers.map(p => [p.id, p]));
  const alle = must(await sb.from('ferien_antraege').select('*').in('status', ['beantragt', 'genehmigt']).gte('bis', today()).order('von'));
  const fremd = a => isAdmin() || a.person_id !== me.id;
  const offen = alle.filter(a => a.status === 'beantragt' && fremd(a));
  const kommend = alle.filter(a => a.status === 'genehmigt' && fremd(a));
  const konten = {};
  await Promise.all([...new Set(offen.map(a => a.person_id + '|' + a.von.slice(0, 4)))].map(async k => { const [p, j] = k.split('|'); konten[k] = must(await sb.rpc('ferien_konto', { p, j: +j })); }));
  const komp = {};
  await Promise.all(offen.filter(istKomp).map(async a => { const [std, sal] = await Promise.all([
    sb.rpc('absenz_stunden', { p: a.person_id, d_von: a.von, d_bis: a.bis, hs: a.halb_start, he: a.halb_ende, ht: a.halbtag }).then(must),
    sb.rpc('zeit_saldo', { p: a.person_id, bis: today() }).then(must)]); komp[a.id] = { std: Number(std), saldo: Number(sal || 0) }; }));
  const gruppe = id => P[id]?.vorgesetzt_id ?? null;
  box.innerHTML = `<h2 id="genehmigen">Absenzen genehmigen</h2><p class="small">${isAdmin() ? 'Alle offenen Anträge.' : 'Offene Anträge deines Teams.'}</p>
   ${offen.length ? offen.map(a => {
     const k = konten[a.person_id + '|' + a.von.slice(0, 4)];
     const ueber = alle.filter(x => x.id !== a.id && x.person_id !== a.person_id && x.von <= a.bis && x.bis >= a.von && (x.person_id === gruppe(a.person_id) || gruppe(x.person_id) === gruppe(a.person_id)));
     return `<div class="card" style="margin-bottom:14px"><h3>${esc(name(P[a.person_id]))}</h3>
      <p style="margin:4px 0"><span class="chip">${istKomp(a) ? 'Überzeitkompensation' : 'Ferien'}</span> <b>${zeitraum(a)}</b> · ${tg(a.tage)}</p>
      ${a.bemerkung ? `<p class="small">Bemerkung: ${esc(a.bemerkung)}</p>` : ''}
      ${istKomp(a) ? `<p class="small">Senkt den Stundensaldo um ${hm(komp[a.id].std)} h. Saldo heute ${hmV(komp[a.id].saldo)} h${komp[a.id].saldo - komp[a.id].std < -0.004 ? ' <span class="warn">(Überzeit reicht nicht)</span>' : ''}</p>` : `<p class="small">Guthaben ${a.von.slice(0, 4)}: ${tg(k.verfuegbar)} verfügbar, wenn alle offenen Anträge genehmigt werden${Number(k.verfuegbar) < 0 ? ' <span class="warn">(überzogen)</span>' : ''}</p>`}
      ${!istKomp(a) && sperreBetroffen(a.von, a.bis) ? `<p class="small"><span class="warn">${sperreText()}</span></p>` : ''}
      ${ueber.length ? `<p class="small"><span class="warn">Gleichzeitig abwesend:</span> ${ueber.map(x => `${esc(name(P[x.person_id]))} (${zeitraum(x)}, ${STATUS[x.status][0]})`).join(' · ')}</p>` : '<p class="small">Niemand aus dem Team ist gleichzeitig abwesend.</p>'}
      <div class="field" style="margin:10px 0"><label for="ant_${a.id}" class="small">Bemerkung an ${esc(P[a.person_id]?.vorname)} (freiwillig)</label><textarea id="ant_${a.id}" maxlength="1000" style="min-height:50px"></textarea></div>
      <div class="btns"><button class="btn" data-ok="${a.id}">Genehmigen</button><button class="btn ghost" data-no="${a.id}">Ablehnen</button></div></div>`; }).join('')
   : '<div class="empty">Keine offenen Anträge.</div>'}
   <h3 style="margin-top:24px">Kommende genehmigte Absenzen</h3>
   ${kommend.length ? `<table class="tbl"><thead><tr><th>Person</th><th>Zeitraum</th><th class="num">Tage</th><th></th></tr></thead><tbody>
     ${kommend.map(a => `<tr><td>${esc(name(P[a.person_id]))}</td><td>${zeitraum(a)}${istKomp(a) ? ' <span class="chip">Kompensation</span>' : ''}</td><td class="num">${n1(a.tage)}</td><td class="num"><button class="btn ghost sm" data-storno="${a.id}">Stornieren</button></td></tr>`).join('')}</tbody></table>`
     : '<p class="small">Keine.</p>'}`;
  const entscheid = async (id, status) => {
    try { must(await sb.from('ferien_antraege').update({ status, antwort: ($('#ant_' + id)?.value || '').trim() || null }).eq('id', id)); toast(status === 'genehmigt' ? 'Genehmigt' : status === 'abgelehnt' ? 'Abgelehnt' : 'Storniert'); offenZaehlen(); neuLaden(); }
    catch (e) { toast(fehler(e)); }
  };
  box.querySelectorAll('[data-ok]').forEach(b => b.onclick = () => entscheid(b.dataset.ok, 'genehmigt'));
  box.querySelectorAll('[data-no]').forEach(b => b.onclick = () => entscheid(b.dataset.no, 'abgelehnt'));
  box.querySelectorAll('[data-storno]').forEach(b => b.onclick = () => { if (confirm('Genehmigte Absenz stornieren? Die Person erhält eine Mail.')) entscheid(b.dataset.storno, 'storniert'); });
  return offen.length;
}

/* ---------- Team / Admin-Liste ---------- */
async function personenListe(filter) {
  let q = sb.from('personen').select('*').order('nachname');
  if (filter) q = q.eq('vorgesetzt_id', me.id);
  const pers = must(await q);
  const wm = pers.length ? must(await sb.from('wochenmuster').select('*').in('person_id', pers.map(p => p.id))) : [];
  return pers.map(p => { const akt = musterAm(wm.filter(r => r.person_id === p.id)); return { ...p, plan: akt ? akt.tage.reduce((a, r) => a + stunden(r), 0) : null }; });
}
function listeHTML(rows, alle) {
  const byId = Object.fromEntries(rows.map(p => [p.id, p]));
  if (!rows.length) return '<div class="empty">Noch keine Personen.</div>';
  return `<table class="tbl"><thead><tr><th>Name</th>${alle ? '<th>Rolle</th><th>Vorgesetzt</th>' : ''}<th class="num">Pensum</th><th class="num">Soll / Woche</th><th class="num">Plan / Woche</th></tr></thead><tbody>
   ${rows.map(p => { const soll = sollWoche(p), diff = p.plan == null ? null : p.plan - soll;
     return `<tr class="rowlink" data-id="${p.id}"><td><b>${esc(name(p))}</b>${p.austritt && p.austritt < today() ? ' <span class="chip">ausgetreten</span>' : ''}${!p.user_id ? ' <span class="chip">noch nie angemeldet</span>' : ''}</td>
     ${alle ? `<td>${esc(ROLLEN[p.rolle])}</td><td>${esc(byId[p.vorgesetzt_id] ? name(byId[p.vorgesetzt_id]) : '–')}</td>` : ''}
     <td class="num">${n1(p.pensum)} %</td><td class="num">${hm(soll)} h</td>
     <td class="num">${p.plan == null ? '<span class="warn">fehlt</span>' : `${hm(p.plan)} h${Math.abs(diff) >= 0.25 ? ` <span class="warn">(${diff > 0 ? '+' : '−'}${hm(Math.abs(diff))})</span>` : ''}`}</td></tr>`; }).join('')}
   </tbody></table>`;
}
function rowLinks() { document.querySelectorAll('tr.rowlink').forEach(tr => tr.onclick = () => location.hash = '#/person/' + tr.dataset.id); }

async function teamView() {
  const rows = await personenListe(true);
  app.innerHTML = `<h1>Dein Team</h1><p class="sub">Personen, für die du als vorgesetzte Person eingetragen bist. Klicke auf eine Person, um ihren Wochenplan anzupassen. Die Zeiten des Teams genehmigst du unter <a href="#/zeiten">Zeiten</a>.</p>${listeHTML(rows, false)}
   <section id="t_auf" style="margin-top:28px"></section>`;
  rowLinks();
  await projekteAbschnitt($('#t_auf'));
}

async function adminView() {
  const rows = await personenListe(false);
  app.innerHTML = `<h1>Admin</h1><p class="sub">Personen verwalten. Nur erfasste Personen können sich anmelden.</p>
   <div class="btns"><a class="btn" href="#/admin/neu">Person hinzufügen</a></div><br>${listeHTML(rows, true)}
   <section id="t_auf" style="margin-top:28px"></section>
   <h2>Einstellungen</h2>
   <form id="ef" class="form"><div class="fgrid">
    <div class="field"><label for="e_vz">Wochenstunden bei 100 %</label><input type="number" id="e_vz" step="0.5" min="1" max="60" value="${esc(EIN.vollzeit_stunden)}" required></div>
    <div class="field"><label for="e_ft">Ferientage pro Jahr bei 100 %</label><input type="number" id="e_ft" step="0.5" min="0" max="60" value="${esc(EIN.ferientage_vollzeit)}" required></div>
    <div class="field"><label for="e_zs">Stundensaldo zählt ab</label><input type="date" id="e_zs" value="${esc(EIN.zeit_start || '')}" required></div>
   </div><button class="btn ghost" type="submit">Einstellungen speichern</button><div class="err" id="eerr" role="alert"></div></form>`;
  rowLinks();
  $('#ef').onsubmit = async e => {
    e.preventDefault();
    try { EIN = must(await sb.from('einstellungen').update({ vollzeit_stunden: +$('#e_vz').value, ferientage_vollzeit: +$('#e_ft').value, zeit_start: $('#e_zs').value }).eq('id', 1).select().single()); toast('Gespeichert'); adminView(); }
    catch (er) { $('#eerr').textContent = fehler(er); }
  };
  await projekteAbschnitt($('#t_auf'));
}

/* ---------- Kalender: Monatsansicht aller Mitarbeitenden ---------- */
const MONATE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const WT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
let kalMonat = null; // 'JJJJ-MM'
// Verkürzte Arbeitstage eines Jahres: { 'JJJJ-MM-TT': {name, kurz, text} }
const kurzCache = {};
async function kurztage(...jahre) {
  const l = await Promise.all([...new Set(jahre.map(Number))].map(j => kurzCache[j] ||= sb.rpc('kurztage', { j }).then(must).catch(e => { delete kurzCache[j]; throw e; })));
  return Object.fromEntries(l.flat().map(k => { const bis = k.schluss.slice(0, 5), we = [0, 6].includes(pd(k.datum).getDay());
    return [k.datum, { name: k.name, kurz: `verkürzt, bis ${bis}`, text: `${k.name}: verkürzter Arbeitstag, geöffnet bis ${bis} Uhr${we ? '' : `. Das Tagessoll ist bei 100 % ${hm(Number(k.weniger))} h tiefer`}` }]; }));
}
const KAL_TEXT = { arbeit: 'Arbeitstag', frei: 'frei', feiertag: 'Feiertag', aus: 'nicht angestellt' };
const KOMP_TEXT = { FE: 'Überzeitkompensation', VF: 'Kompensation Vormittag (halber Tag)', NF: 'Kompensation Nachmittag (halber Tag)' };
const ferText = t => (t.k ? KOMP_TEXT : FER_TEXT)[t.f];
const FER_TEXT = { FE: 'Ferien', VF: 'Ferien Vormittag (halber Tag)', NF: 'Ferien Nachmittag (halber Tag)' };
function kalZelle(t) {
  // Ferien zählen nur an Arbeitstagen; an freien Tagen und Feiertagen bleibt die Grundfarbe
  const fer = t.f && t.a === 'arbeit' ? t.f : null;
  const cls = ['kz', 'kz-' + t.a];
  if (fer) cls.push('kz-' + fer.toLowerCase(), t.b ? 'kz-antrag' : 'kz-ok', ...(t.k ? ['kz-komp'] : []));
  return { cls: cls.join(' '), fer };
}
async function kalenderView(zuGenehmigen) {
  if (!kalMonat) kalMonat = today().slice(0, 7);
  if (!kalWoche) kalWoche = montag(today());
  const [j, m] = kalMonat.split('-').map(Number), woche = kalArt === 'woche';
  const daten = woche ? { feiertage: [], personen: [] } : must(await sb.rpc('kalender', { j, m })), kw = woche ? await kalWocheHTML() : null;
  const n = new Date(j, m, 0).getDate(), heute = today(), kt = await kurztage(j);
  const ft = Object.fromEntries(daten.feiertage.map(f => [f.datum, f.name]));
  const tage = Array.from({ length: n }, (_, i) => { const d = ds(new Date(j, m - 1, i + 1)); return { d, wt: new Date(j, m - 1, i + 1).getDay() }; });
  const kopf = tage.map(t => `<th class="${t.wt === 0 || t.wt === 6 ? 'we' : ''}${t.d === heute ? ' heute' : ''}${kt[t.d] ? ' kurz' : ''}" title="${esc(ft[t.d] || kt[t.d]?.text || '')}"><span>${WT[t.wt]}</span>${Number(t.d.slice(8))}</th>`).join('');
  const zeilen = daten.personen.map(p => `<tr${p.ich ? ' class="ich"' : ''}><th scope="row">${esc(p.name)}</th>${p.tage.map((t, i) => {
      const z = kalZelle(t), d = tage[i].d;
      const tip = `${esc(p.name)}, ${WT[tage[i].wt]} ${fd(d)}: ${z.fer ? ferText(t) + (t.b ? ' (beantragt)' : '') : KAL_TEXT[t.a]}${ft[d] ? ' – ' + esc(ft[d]) : kt[d] ? ' – ' + esc(kt[d].text) : ''}`;
      return `<td class="${z.cls}${d === heute ? ' heute' : ''}" title="${tip}"><span class="sr">${tip}</span></td>`;
    }).join('')}</tr>`).join('');
  const leg = (cls, txt) => `<span class="leg"><i class="kz ${cls}"></i>${txt}</span>`;
  app.innerHTML = `<div class="kal-top"><h1>Kalender</h1><div class="umsch" role="group" aria-label="Ansicht"><button type="button" data-art="monat" aria-pressed="${!woche}">Monat</button><button type="button" data-art="woche" aria-pressed="${woche}">Woche</button></div><span class="sp"></span><button class="btn" id="k_neu">Absenz anfragen</button></div>
   <div class="kal-nav"><button class="btn ghost sm" id="k_zur" aria-label="${woche ? 'Vorherige Woche' : 'Vorheriger Monat'}">‹</button><b>${woche ? wochenText(kalWoche) : `${MONATE[m - 1]} ${j}`}</b><button class="btn ghost sm" id="k_vor" aria-label="${woche ? 'Nächste Woche' : 'Nächster Monat'}">›</button>${(woche ? kalWoche !== montag(heute) : kalMonat !== heute.slice(0, 7)) ? '<button class="btn ghost sm" id="k_heute">Heute</button>' : ''}</div>
   ${woche ? kw.html + '<p class="small" style="margin-top:8px">Arbeitszeiten laut Einsatzplan, ohne Feiertage und genehmigte Absenzen. Mit den Häkchen blendest du Personen aus.</p>' : `${daten.personen.length ? `<div class="kal-wrap"><table class="kal"><thead><tr><th scope="col">Mitarbeitende</th>${kopf}</tr></thead><tbody>${zeilen}</tbody></table></div>` : '<div class="empty">Keine Personen in diesem Monat.</div>'}
   <div class="legende" aria-label="Legende">
    ${leg('kz-arbeit', 'Arbeitstag')}${leg('kz-frei', 'frei laut Schichtplan')}${leg('kz-feiertag', 'Feiertag')}
    ${leg('kz-arbeit kz-fe kz-ok', 'Ferien')}${leg('kz-arbeit kz-vf kz-ok', 'Ferien Vormittag')}${leg('kz-arbeit kz-nf kz-ok', 'Ferien Nachmittag')}
    ${leg('kz-arbeit kz-fe kz-ok kz-komp', 'Überzeitkompensation')}${leg('kz-arbeit kz-fe kz-antrag', 'beantragt')}${leg('kz-aus', 'nicht angestellt')}
   </div>
   ${tage.some(t => kt[t.d]) ? `<p class="small">${tage.filter(t => kt[t.d]).map(t => `<b>${fd(t.d)}</b> ${esc(kt[t.d].text)}.`).join('<br>')}</p>` : ''}
   <p class="small">Absenzen erscheinen nur an Arbeitstagen. ${isAdmin() ? 'Beantragte Absenzen sehen nur die Person selbst, ihre vorgesetzte Person und der Admin; alle anderen sehen erst die genehmigten.' : 'Beantragte Absenzen siehst du nur bei dir selbst' + (me.rolle === 'vorgesetzt' ? ' und bei deinem Team' : '') + '. Die anderen sehen deine Absenzen erst, wenn sie genehmigt sind.'}</p>`}
   ${isChef() ? '<section id="k_gen" style="margin-top:28px"></section>' : ''}`;
  document.querySelectorAll('[data-art]').forEach(b => b.onclick = () => {
    if (b.dataset.art === kalArt) return;
    if (b.dataset.art === 'woche') kalWoche = kalMonat === heute.slice(0, 7) ? montag(heute) : montag(kalMonat + '-01'); else kalMonat = tagPlus(kalWoche, 3).slice(0, 7);
    kalArt = b.dataset.art; kalenderView();
  });
  document.querySelectorAll('[data-kp]').forEach(c => c.onchange = async () => { if (c.checked) kalAus.delete(c.dataset.kp); else kalAus.add(c.dataset.kp); const y = scrollY; await kalenderView(); scrollTo(0, y); });
  if (woche && $('.wr')) rasterScroll($('.wr'), kw.erste);
  const geh = delta => { if (woche) { kalWoche = tagPlus(kalWoche, 7 * delta); return kalenderView(); } const d = new Date(j, m - 1 + delta, 1); kalMonat = ds(d).slice(0, 7); kalenderView(); };
  $('#k_zur').onclick = () => geh(-1);
  $('#k_vor').onclick = () => geh(1);
  if ($('#k_heute')) $('#k_heute').onclick = () => { kalMonat = heute.slice(0, 7); kalWoche = montag(heute); kalenderView(); };
  const wrap = $('.kal-wrap'), th = wrap?.querySelector('th.heute');
  if (th && th.offsetLeft + th.offsetWidth > wrap.clientWidth) wrap.scrollLeft = th.offsetLeft - wrap.clientWidth / 2; // heute nur bei Bedarf in die Mitte holen
  $('#k_neu').onclick = () => ferienDialog(kalenderView);
  if (isChef()) {
    const n = await genehmigenAbschnitt($('#k_gen'), () => kalenderView());
    if (n) $('.kal-nav').insertAdjacentHTML('afterend', `<div class="note" style="margin:0 0 12px"><a href="#genehmigen" id="k_zu_gen">${n === 1 ? '1 Antrag wartet' : n + ' Anträge warten'} auf deinen Entscheid ↓</a></div>`);
    const zu = $('#k_zu_gen'); if (zu) zu.onclick = e => { e.preventDefault(); $('#genehmigen').scrollIntoView({ behavior: 'smooth' }); };
    if (zuGenehmigen === true) $('#genehmigen')?.scrollIntoView();
  }
}

/* ---------- Wochenraster (Kalender und Zeiten): Tage als Spalten, Stunden als Zeilen ---------- */
const PXH = 48; // Pixel pro Stunde
const zuMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const zuZeit = m => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
const tagPlus = (d, n) => { const x = pd(d); return ds(new Date(x.getFullYear(), x.getMonth(), x.getDate() + n)); };
const montag = d => tagPlus(d, -((pd(d).getDay() + 6) % 7));
const wochenText = mo => { const so = tagPlus(mo, 6), a = pd(mo), b = pd(so); return `${a.getDate()}.${a.getMonth() !== b.getMonth() ? ' ' + MONATE[a.getMonth()] : ''}${a.getFullYear() !== b.getFullYear() ? ' ' + a.getFullYear() : ''} – ${b.getDate()}. ${MONATE[b.getMonth()]} ${b.getFullYear()}`; };
const farbe = i => `hsl(${(212 + i * 67) % 360} 62% 48%)`;
const kurzHTML = k => k ? `<small class="kurzt">${esc(k.kurz)}</small>` : '';
// spalten: [{ d, kopf, inhalt, cls, tip }]
function rasterHTML(spalten, breite) {
  const heute = today(), jetzt = new Date();
  return `<div class="wr" tabindex="-1"><div class="wr-g" style="--w:${breite}px;--h:${PXH}px">
    <div class="wr-k wr-e"></div>${spalten.map(s => `<div class="wr-k${s.d === heute ? ' heute' : ''}"${s.tip ? ` title="${esc(s.tip)}"` : ''}><b>${WT[pd(s.d).getDay()]} ${Number(s.d.slice(8))}.${Number(s.d.slice(5, 7))}.</b>${s.kopf || ''}</div>`).join('')}
    <div class="wr-l wr-std">${Array.from({ length: 24 }, (_, h) => `<span style="top:${h * PXH}px">${h ? h + ':00' : ''}</span>`).join('')}</div>
    ${spalten.map(s => `<div class="wr-s ${s.cls || ''}${s.d === heute ? ' heute' : ''}" data-d="${s.d}">${s.d === heute ? `<i class="wr-j" style="top:${(jetzt.getHours() * 60 + jetzt.getMinutes()) / 60 * PXH}px"></i>` : ''}${s.inhalt}</div>`).join('')}
   </div></div>`;
}
const rasterScroll = (wr, ersteMin) => { wr.scrollTop = Math.max(0, (Math.min(ersteMin, 8 * 60) - 45) / 60 * PXH); };
const lage = b => `top:${zuMin(b.von) / 60 * PXH}px;height:${(zuMin(b.bis) - zuMin(b.von)) / 60 * PXH}px`;

/* ---------- Kalender: Wochenansicht laut Einsatzplan ---------- */
let kalArt = 'monat', kalWoche = null;
const kalAus = new Set(); // ausgeblendete Personen
const kurz = n => { const t = n.trim().split(/\s+/); return t.length > 1 ? t[0] + ' ' + t[t.length - 1][0].toUpperCase() + '.' : t[0]; };
async function kalWocheHTML() {
  const tage = Array.from({ length: 7 }, (_, i) => tagPlus(kalWoche, i));
  const monate = [...new Set(tage.map(d => d.slice(0, 7)))];
  const [bl, ...kal] = await Promise.all([
    sb.rpc('kalender_bloecke', { d_von: tage[0], d_bis: tage[6] }).then(must),
    ...monate.map(x => sb.rpc('kalender', { j: +x.slice(0, 4), m: +x.slice(5) }).then(must)),
  ]);
  const P = new Map(), T = {}, ft = {};
  kal.forEach((k, i) => {
    k.feiertage.forEach(f => ft[f.datum] = f.name);
    k.personen.forEach(p => { P.set(p.id, p); p.tage.forEach((t, n) => T[p.id + monate[i] + '-' + pad(n + 1)] = t); });
  });
  const kt = await kurztage(tage[0].slice(0, 4), tage[6].slice(0, 4));
  const B = {}; bl.forEach(x => B[x.person_id + x.tag] = x.bloecke);
  const pers = [...P.values()].sort((a, b) => (b.ich - a.ich) || a.name.localeCompare(b.name, 'de')).map((p, i) => ({ ...p, farbe: farbe(i) }))
    .filter(p => tage.some(d => T[p.id + d] && T[p.id + d].a !== 'aus'));
  const sicht = pers.filter(p => !kalAus.has(p.id));
  let max = 1, erste = 24 * 60;
  const spalten = tage.map(d => {
    const da = sicht.filter(p => (B[p.id + d] || []).length), n = da.length; max = Math.max(max, n);
    const gruppe = (txt, f) => { const l = sicht.filter(p => T[p.id + d] && f(T[p.id + d], p)); return l.length ? `<div><b>${txt}:</b> ${l.map(p => `<span title="${esc(p.name)}">${esc(kurz(p.name))}</span>`).join(', ')}</div>` : ''; };
    const inhalt = da.map((p, i) => B[p.id + d].map(b => {
      erste = Math.min(erste, zuMin(b.von));
      const t = T[p.id + d], beantragt = t?.f && t.b;
      const tip = `${p.name}, ${WT[pd(d).getDay()]} ${fd(d)}: ${b.von}–${b.bis}${beantragt ? ' (' + ferText(t) + ' beantragt)' : ''}`;
      return `<div class="kb${n > 2 ? ' schmal' : ''}${beantragt ? ' beantragt' : ''}" style="${lage(b)};left:${i / n * 100}%;width:${100 / n}%;--c:${p.farbe}" title="${esc(tip)}"><div><b>${esc(kurz(p.name))}</b> <span>${b.von}–${b.bis}</span></div></div>`;
    }).join('')).join('');
    return { d, inhalt, tip: ft[d] ? '' : kt[d]?.text, cls: ft[d] ? 'aus' : '', kopf: ft[d] ? `<small>${esc(ft[d])}</small>` : `<small>${n ? `${n} ${n === 1 ? 'Person arbeitet' : 'Personen arbeiten'}` : 'niemand arbeitet'}</small>${kurzHTML(kt[d])}<div class="wr-u">` + (sicht.length > 1 && sicht.every(p => T[p.id + d]?.a === 'frei') ? '<b>Alle frei</b>' : gruppe('Frei', t => t.a === 'frei')) + gruppe('Ferien', t => t.a === 'arbeit' && t.f === 'FE' && !t.b && !t.k) + gruppe('½ Tag Ferien', t => t.a === 'arbeit' && t.f && t.f !== 'FE' && !t.b && !t.k) + gruppe('Kompensation', t => t.a === 'arbeit' && t.f === 'FE' && !t.b && t.k) + gruppe('½ Tag Kompensation', t => t.a === 'arbeit' && t.f && t.f !== 'FE' && !t.b && t.k) + gruppe('Ferien beantragt', t => t.a === 'arbeit' && t.f && t.b && !t.k) + gruppe('Kompensation beantragt', t => t.a === 'arbeit' && t.f && t.b && t.k) + '</div>' };
  });
  return { erste, html: `<div class="kpers" role="group" aria-label="Mitarbeitende ein- und ausblenden">${pers.map(p => `<label style="--c:${p.farbe}"><input type="checkbox" data-kp="${p.id}" ${kalAus.has(p.id) ? '' : 'checked'}> ${esc(p.name)}</label>`).join('')}</div>
    ${pers.length ? rasterHTML(spalten, Math.max(120, max * 24)) : '<div class="empty">Keine Personen in dieser Woche.</div>'}` };
}

/* ---------- Zeiten: Wochenansicht mit Blöcken, Projekte, Monatsfreigabe ---------- */
let zeitWoche = null; // Montag der angezeigten Woche
const STD_PROJEKT = 'Arbeit gemäss Einsatzplan';
const parseH = v => { const s = String(v ?? '').trim().replace(',', '.'); if (s === '') return null; const m = s.match(/^(\d{1,2}):([0-5]\d)$/); if (m) return +m[1] + +m[2] / 60; return /^\d{1,2}(\.\d+)?$/.test(s) ? +s : NaN; };
const hmA = h => hm(Math.abs(h));
const hmV = h => (h > 0.004 ? '+' : h < -0.004 ? '−' : '±') + hmA(h); // mit Vorzeichen
const vz = h => h > 0.004 ? 'okc' : h < -0.004 ? 'warn' : '';
const ZSTATUS = { offen: ['offen', ''], bestaetigt: ['bestätigt', 'y'], genehmigt: ['genehmigt', 'ok'], zurueckgewiesen: ['zurückgewiesen', 'bad'] };

async function zeitenView(pid) {
  if (!zeitWoche) zeitWoche = montag(today());
  const zeitMonat = tagPlus(zeitWoche, 3).slice(0, 7); // der Donnerstag bestimmt den Monat
  const [j, m] = zeitMonat.split('-').map(Number), fremd = pid !== me.id;
  const [z, tage, team] = await Promise.all([
    sb.rpc('zeit_monat', { p: pid, j, m }).then(must),
    sb.rpc('zeit_woche', { p: pid, d_von: zeitWoche, d_bis: tagPlus(zeitWoche, 6) }).then(must),
    !fremd && isChef() ? sb.rpc('zeit_team', { j, m }).then(must) : null,
  ]);
  const projekte = must(await sb.from('aufgaben').select('*').order('name')); // auch archivierte, für alte Einträge
  const PR = Object.fromEntries(projekte.map((a, i) => [a.id, { ...a, farbe: farbe(i + 1) }]));
  const kt = await kurztage(zeitWoche.slice(0, 4), tagPlus(zeitWoche, 6).slice(0, 4));
  const heute = today(), T = Object.fromEntries(tage.map(t => [t.tag, t]));
  const pName = id => id ? PR[id]?.name || 'Projekt' : STD_PROJEKT;
  const offen = tage.filter(t => t.bearbeitbar);

  /* Raster */
  const blockHTML = (t, b, i) => `<div class="zb${t.erfasst ? '' : ' std'}${t.bearbeitbar ? '' : ' fix'}" data-i="${i}" ${t.bearbeitbar ? 'tabindex="0" role="button"' : ''} style="${lage(b)};--c:${b.aufgabe_id ? PR[b.aufgabe_id]?.farbe || farbe(1) : farbe(0)}"
     aria-label="${esc(`${pName(b.aufgabe_id)}, ${fd(t.tag)} ${b.von} bis ${b.bis}${t.bearbeitbar ? ', bearbeiten' : ''}`)}">
     ${t.bearbeitbar ? '<i class="zh o"></i>' : ''}<div class="zb-t"><span>${b.von}–${b.bis}</span><b>${esc(pName(b.aufgabe_id))}</b></div>${t.bearbeitbar ? '<i class="zh u"></i>' : ''}</div>`;
  const tagKopf = t => {
    const df = Number(t.ist) - Number(t.std), info = t.feiertag || (Number(t.ferien) >= 1 ? 'Ferien' : Number(t.ferien) > 0 ? '½ Tag Ferien' : t.kompensation ? (Number(t.std) ? '½ Tag Kompensation' : 'Kompensation') : !t.angestellt ? 'nicht angestellt' : !Number(t.std) && !t.erfasst ? 'frei' : '');
    return `<small>${info ? esc(info) + (Number(t.ist) ? ' · ' : '') : ''}${Number(t.ist) || (t.erfasst && !info) ? hm(Number(t.ist)) + ' h' : ''}${t.erfasst && Math.abs(df) > 0.004 ? ` <span class="${vz(df)}">${hmV(df)}</span>` : ''}</small>`;
  };
  const spalten = tage.map(t => ({ d: t.tag, kopf: tagKopf(t) + (t.feiertag ? '' : kurzHTML(kt[t.tag])), tip: t.feiertag ? '' : kt[t.tag]?.text, cls: (t.bearbeitbar ? 'offen' : 'zu') + (t.feiertag || Number(t.ferien) >= 1 ? ' aus' : ''), inhalt: t.bloecke.map((b, i) => blockHTML(t, b, i)).join('') }));
  const wIst = tage.reduce((a, t) => a + Number(t.ist), 0), wStd = tage.reduce((a, t) => a + Number(t.std), 0);
  const erste = Math.min(24 * 60, ...tage.flatMap(t => t.bloecke.map(b => zuMin(b.von))));

  /* Monat */
  const vergangen = zeitMonat < heute.slice(0, 7), diffM = Number(z.ist) - Number(z.soll);
  const statusText = () => {
    if (z.status === 'zurueckgewiesen') return `<span class="chip bad">zurückgewiesen</span> von ${esc(z.entschieden_von || '–')}${z.kommentar ? `: «${esc(z.kommentar)}»` : ''}. Bitte korrigieren und neu bestätigen.`;
    if (z.status === 'bestaetigt') return `<span class="chip y">bestätigt</span> am ${fd(z.bestaetigt_am)}, wartet auf die Genehmigung durch die vorgesetzte Person.`;
    if (z.status === 'genehmigt') return `<span class="chip ok">genehmigt</span> von ${esc(z.entschieden_von || '–')} am ${fd(z.entschieden_am)}. Die Stunden sind festgeschrieben.`;
    return `<span class="chip">offen</span>${z.darf_bestaetigen || fremd ? '' : ` Bestätigen ab ${fd(z.bestaetigen_ab)}.`}`;
  };
  const kn = [];
  if (z.darf_bestaetigen) kn.push(`<button class="btn" id="z_best">${fremd ? 'Für die Person bestätigen' : `${MONATE[m - 1]} bestätigen`}</button>`);
  if (z.darf_zuruecknehmen) kn.push('<button class="btn ghost" id="z_zur">Bestätigung zurücknehmen</button>');
  if (z.darf_genehmigen && (fremd || isAdmin())) kn.push('<button class="btn" id="z_gen">Genehmigen</button><button class="btn ghost" id="z_rw">Zurückweisen</button>');
  if (z.darf_oeffnen) kn.push('<button class="btn ghost" id="z_oeff">Wieder öffnen</button>');
  const abw = z.tage.filter(t => t.erfasst && t.zaehlt && Math.abs(Number(t.ist) - Number(t.std)) > 0.004);
  const ps = {}; z.buchungen.forEach(b => ps[b.aufgabe_id] = (ps[b.aufgabe_id] || 0) + Number(b.stunden));

  app.innerHTML = `${fremd ? '<p><a href="#/zeiten" class="small">← zurück zu meinen Zeiten</a></p>' : ''}
   <div class="kal-top"><h1>Zeiten${fremd ? ' – ' + esc(z.person.name) : ''}</h1><span class="sp"></span>${offen.length ? '<button class="btn" id="z_neu">Eintrag hinzufügen</button>' : ''}</div>
   <div class="kal-nav"><button class="btn ghost sm" id="z_zurw" aria-label="Vorherige Woche">‹</button><b>${wochenText(zeitWoche)}</b><button class="btn ghost sm" id="z_vorw" aria-label="Nächste Woche">›</button>${zeitWoche !== montag(heute) ? '<button class="btn ghost sm" id="z_heute">Heute</button>' : ''}
    <span class="sp"></span><span class="small">Woche <b class="kl">${hm(wIst)} h</b>, geplant ${hm(wStd)} h${Math.abs(wIst - wStd) > 0.004 ? ` <span class="${vz(wIst - wStd)}">${hmV(wIst - wStd)}</span>` : ''}</span></div>
   ${z.status === 'zurueckgewiesen' ? `<div class="note bad" style="margin:0 0 12px">${MONATE[m - 1]}: ${statusText()}</div>` : ''}
   ${rasterHTML(spalten, 118)}
   <p class="small" style="margin-top:8px">${offen.length ? 'Die Woche ist laut Einsatzplan vorausgefüllt. Oberen oder unteren Rand eines Eintrags ziehen, um ihn zu verlängern oder zu verkürzen. Doppelklick auf einen Eintrag öffnet ihn, Doppelklick auf eine freie Stelle erstellt dort einen neuen. Jede Änderung wird sofort gespeichert.'
     : tage.every(t => !t.zaehlt) ? `Die Zeiterfassung zählt ab ${fd(z.beginn)}.` : 'Diese Woche ist bestätigt oder genehmigt und kann nicht mehr geändert werden.'}</p>
   <section id="z_monat" style="margin-top:26px"><div class="kal-nav"><button class="btn ghost sm" id="z_zurm" aria-label="Vorheriger Monat">‹</button><h2 style="margin:0">${MONATE[m - 1]} ${j}</h2><button class="btn ghost sm" id="z_vorm" aria-label="Nächster Monat">›</button></div>
   <div class="note" style="margin:0 0 14px">${statusText()}${kn.length ? `<div class="btns" style="margin-top:10px">${kn.join('')}</div>` : ''}</div>
   <div class="stats">
    <div class="stat"><small>Soll ${MONATE[m - 1]}</small><b>${hm(Number(z.soll))} h</b></div>
    <div class="stat"><small>Gearbeitet${vergangen ? '' : ' (Rest laut Plan)'}</small><b>${hm(Number(z.ist))} h</b></div>
    <div class="stat"><small>Differenz ${MONATE[m - 1]}</small><b class="${vz(diffM)}">${hmV(diffM)} h</b></div>
    <div class="stat"><small>Saldo ${vergangen ? 'Ende ' + MONATE[m - 1] : 'bis heute'}</small><b class="${vz(Number(z.saldo_heute))}">${hmV(Number(z.saldo_heute))} h</b></div>
   </div>
   <p class="small">Soll pro Werktag (Mo–Fr) ${hm(Number(z.tagessoll))} h bei ${n1(z.person.pensum)} %. Feiertage Mo–Fr und genehmigte Ferien senken das Soll, verkürzte Arbeitstage um 1 h × Pensum, Ferien um die geplanten Stunden. Überzeitkompensation senkt den Saldo.
    Jahressoll ${j}: <b>${hm(Number(z.jahr.soll))} h</b>${heute.slice(0, 4) == j ? ` · bis heute Soll ${hm(Number(z.jahr.soll_bis_heute))} h, gearbeitet ${hm(Number(z.jahr.ist_bis_heute))} h` : ''}.</p>
   ${abw.length ? `<h3>Abweichungen vom Einsatzplan</h3><table class="tbl"><tbody>${abw.map(t => { const d = Number(t.ist) - Number(t.std); return `<tr class="rowlink" data-zw="${t.tag}"><td>${WT[pd(t.tag).getDay()]} ${fd(t.tag)}</td><td class="num">${hm(Number(t.ist))} h statt ${hm(Number(t.std))} h</td><td class="num ${vz(d)}">${hmV(d)}</td></tr>`; }).join('')}</tbody></table>` : ''}
   ${Object.keys(ps).length ? `<h3>Stunden auf Projekten</h3><p class="zprj">${Object.entries(ps).sort((a, b) => b[1] - a[1]).map(([id, h]) => `<span style="--c:${PR[id]?.farbe}">${esc(pName(id))} <b>${hm(h)} h</b></span>`).join('')}</p>` : ''}</section>
   ${team ? '<section id="z_team" style="margin-top:28px"></section>' : ''}`;

  const wr = $('.wr');
  if (zeitenView.scroll?.w === zeitWoche + pid) wr.scrollTo(zeitenView.scroll.x, zeitenView.scroll.y); else rasterScroll(wr, erste);
  const neuLaden = async () => { zeitenView.scroll = { w: zeitWoche + pid, x: wr.scrollLeft, y: wr.scrollTop }; const y = scrollY; await zeitenView(pid); scrollTo(0, y); };

  /* Speichern: immer der ganze Tag; null = wieder laut Einsatzplan */
  let speichert = false;
  const speichern = async (d, bloecke, text) => {
    if (speichert) return false;
    speichert = true; wr.classList.add('wartet');
    try { must(await sb.rpc('zeit_bloecke_speichern', { p: pid, d, bloecke })); if (location.hash.startsWith('#/zeiten')) await neuLaden(); toast(text || 'Gespeichert'); return true; }
    catch (e) { speichert = false; wr.classList.remove('wartet'); throw e; }
  };
  const still = (d, bl) => speichern(d, bl).catch(async e => { await neuLaden(); toast(fehler(e)); });
  const nackt = t => t.bloecke.map(b => ({ von: b.von, bis: b.bis, aufgabe_id: b.aufgabe_id || null }));

  /* Dialog: i = Nummer des Eintrags am Tag, null = neu */
  const dialog = (d, i, vor) => {
    const t = T[d], b = i == null ? vor || { von: '08:00', bis: '09:00', aufgabe_id: null } : t.bloecke[i];
    const wahl = projekte.filter(a => a.aktiv || a.id === b.aufgabe_id);
    const dlg = dialogAuf(i == null ? 'Eintrag hinzufügen' : 'Eintrag bearbeiten');
    dlg.firstChild.innerHTML = `<form id="zf" class="card form"><h3>${i == null ? 'Eintrag hinzufügen' : 'Eintrag bearbeiten'}</h3>
      ${i == null ? `<div class="field"><label for="zf_d">Tag</label><select id="zf_d">${offen.map(x => `<option value="${x.tag}" ${x.tag === d ? 'selected' : ''}>${WT[pd(x.tag).getDay()]} ${fd(x.tag)}</option>`).join('')}</select></div>` : `<p class="small">${WT[pd(d).getDay()]} ${fd(d)}</p>`}
      <div class="fgrid"><div class="field"><label for="zf_v">Beginn</label><input type="time" id="zf_v" value="${b.von}" required></div>
       <div class="field"><label for="zf_b">Ende</label><input type="time" id="zf_b" value="${b.bis === '24:00' ? '00:00' : b.bis}" required></div></div>
      <div class="field"><label for="zf_p">Projekt</label><select id="zf_p"><option value="">${STD_PROJEKT}</option>${wahl.map(a => `<option value="${a.id}" ${a.id === b.aufgabe_id ? 'selected' : ''}>${esc(a.name)}${a.aktiv ? '' : ' (archiviert)'}</option>`).join('')}</select></div>
      <div class="btns"><button class="btn" type="submit">Speichern</button><button class="btn ghost" type="button" id="zf_a">Abbrechen</button>${i == null ? '' : '<button class="btn ghost" type="button" id="zf_l">Löschen</button>'}</div>
      ${i != null && t.erfasst ? '<p class="small" style="margin:12px 0 0"><button class="btn ghost sm" type="button" id="zf_r">Ganzen Tag auf Einsatzplan zurücksetzen</button></p>' : ''}
      <div class="err" id="zferr" role="alert"></div></form>`;
    const err = e => $('#zferr').textContent = fehler(e);
    const weg = async (tag, bl, text) => { try { if (await speichern(tag, bl, text)) dlg.close(); } catch (e) { err(e); } };
    $('#zf_a').onclick = () => dlg.close();
    if ($('#zf_l')) $('#zf_l').onclick = () => weg(d, nackt(t).filter((_, k) => k !== i), 'Gelöscht');
    if ($('#zf_r')) $('#zf_r').onclick = () => weg(d, null, 'Zurückgesetzt');
    $('#zf').onsubmit = e => {
      e.preventDefault(); $('#zferr').textContent = '';
      const tag = $('#zf_d')?.value || d, von = $('#zf_v').value, bis = $('#zf_b').value === '00:00' ? '24:00' : $('#zf_b').value;
      if (bis <= von) return err('Das Ende muss nach dem Beginn liegen.');
      const andere = nackt(T[tag]).filter((_, k) => i == null || k !== i), kol = andere.find(x => x.von < bis && x.bis > von);
      if (kol) return err(`Überschneidet sich mit dem Eintrag ${kol.von}–${kol.bis}. Kürze zuerst diesen.`);
      weg(tag, [...andere, { von, bis, aufgabe_id: $('#zf_p').value || null }].sort((a, c) => a.von < c.von ? -1 : 1));
    };
    dlg.showModal(); $('#zf_v').focus();
  };
  if ($('#z_neu')) $('#z_neu').onclick = () => dialog((T[heute]?.bearbeitbar ? T[heute] : offen[0]).tag, null);

  /* Ziehen, Doppelklick, Tastatur */
  const minBei = (col, y) => (y - col.getBoundingClientRect().top) / PXH * 60;
  document.querySelectorAll('.wr-s.offen').forEach(col => {
    const d = col.dataset.d, t = T[d];
    col.addEventListener('dblclick', e => {
      if (speichert) return;
      const el = e.target.closest('.zb');
      if (el) return dialog(d, +el.dataset.i);
      const min = Math.min(Math.max(0, minBei(col, e.clientY)), 24 * 60 - 1);
      let von = Math.floor(min / 15) * 15;
      t.bloecke.forEach(b => { if (zuMin(b.von) <= min && zuMin(b.bis) > von) von = zuMin(b.bis); }); // direkt unter einem Eintrag
      const bis = Math.min(von + 60, 24 * 60, ...t.bloecke.map(b => zuMin(b.von)).filter(x => x > von));
      if (bis > von) still(d, [...nackt(t), { von: zuZeit(von), bis: zuZeit(bis), aufgabe_id: null }].sort((a, b) => a.von < b.von ? -1 : 1));
    });
    col.querySelectorAll('.zb').forEach(el => {
      const i = +el.dataset.i, b = t.bloecke[i];
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); dialog(d, i); } });
      el.addEventListener('click', e => { if (e.pointerType === 'touch' && !e.target.closest('.zh')) dialog(d, i); }); // am Handy genügt Antippen
      el.querySelectorAll('.zh').forEach(g => g.addEventListener('pointerdown', e => {
        if (speichert || e.button) return;
        e.preventDefault(); g.setPointerCapture(e.pointerId);
        const oben = g.classList.contains('o'), v0 = zuMin(b.von), b0 = zuMin(b.bis), versatz = minBei(col, e.clientY) - (oben ? v0 : b0);
        const unten = i ? zuMin(t.bloecke[i - 1].bis) : 0, obergr = i < t.bloecke.length - 1 ? zuMin(t.bloecke[i + 1].von) : 24 * 60;
        let von = v0, bis = b0;
        const ziehen = ev => {
          const roh = Math.round((minBei(col, ev.clientY) - versatz) / 15) * 15;
          if (Math.abs(minBei(col, ev.clientY) - versatz - (oben ? v0 : b0)) < 5) { von = v0; bis = b0; }
          else if (oben) von = Math.max(unten, Math.min(roh, b0 - 15)); else bis = Math.min(obergr, Math.max(roh, v0 + 15));
          el.style.top = von / 60 * PXH + 'px'; el.style.height = (bis - von) / 60 * PXH + 'px';
          el.querySelector('.zb-t span').textContent = zuZeit(von) + '–' + zuZeit(bis);
        };
        const ende = ev => {
          g.removeEventListener('pointermove', ziehen); g.removeEventListener('pointerup', ende); g.removeEventListener('pointercancel', ende); el.classList.remove('zieht');
          if (ev.type === 'pointercancel') return neuLaden();
          if (von === v0 && bis === b0) return;
          const bl = nackt(t); bl[i].von = zuZeit(von); bl[i].bis = zuZeit(bis); still(d, bl);
        };
        el.classList.add('zieht');
        g.addEventListener('pointermove', ziehen); g.addEventListener('pointerup', ende); g.addEventListener('pointercancel', ende);
      }));
    });
  });

  /* Navigation */
  const zuWoche = mo => { zeitWoche = mo; zeitenView(pid).catch(e => toast(fehler(e))); };
  const zuMonat = delta => { const x = new Date(j, m - 1 + delta, 1), iso = ds(x).slice(0, 7); if (iso === heute.slice(0, 7) && tagPlus(montag(heute), 3).slice(0, 7) === iso) return zuWoche(montag(heute)); const mo = montag(iso + '-01'); zuWoche(tagPlus(mo, 3).slice(0, 7) === iso ? mo : tagPlus(mo, 7)); };
  $('#z_zurw').onclick = () => zuWoche(tagPlus(zeitWoche, -7));
  $('#z_vorw').onclick = () => zuWoche(tagPlus(zeitWoche, 7));
  if ($('#z_heute')) $('#z_heute').onclick = () => zuWoche(montag(heute));
  $('#z_zurm').onclick = () => zuMonat(-1);
  $('#z_vorm').onclick = () => zuMonat(1);
  document.querySelectorAll('[data-zw]').forEach(tr => tr.onclick = () => { zuWoche(montag(tr.dataset.zw)); scrollTo(0, 0); });

  const aktion = async (a, grund) => {
    try { must(await sb.rpc('zeit_status', { p: pid, j, m, aktion: a, grund: grund || null })); toast({ bestaetigen: 'Bestätigt', zuruecknehmen: 'Zurückgenommen', genehmigen: 'Genehmigt', zurueckweisen: 'Zurückgewiesen', oeffnen: 'Wieder geöffnet' }[a]); offenZaehlen(); zeitenView(pid); }
    catch (e) { toast(fehler(e)); }
  };
  if ($('#z_best')) $('#z_best').onclick = () => { if (confirm(`Zeiten für ${MONATE[m - 1]} ${j} bestätigen? Gearbeitet ${hm(Number(z.ist))} h, Soll ${hm(Number(z.soll))} h. Danach kannst du nichts mehr ändern, ausser du nimmst die Bestätigung zurück, solange sie nicht genehmigt ist.`)) aktion('bestaetigen'); };
  if ($('#z_zur')) $('#z_zur').onclick = () => aktion('zuruecknehmen');
  if ($('#z_gen')) $('#z_gen').onclick = () => { if (confirm(`Zeiten von ${z.person.name} für ${MONATE[m - 1]} ${j} genehmigen?`)) aktion('genehmigen'); };
  if ($('#z_rw')) $('#z_rw').onclick = () => grundDialog(`Zeiten von ${z.person.name} zurückweisen`, 'Grund (geht an die Person)', true, g => aktion('zurueckweisen', g));
  if ($('#z_oeff')) $('#z_oeff').onclick = () => grundDialog('Genehmigten Monat wieder öffnen', 'Grund (freiwillig)', false, g => aktion('oeffnen', g));

  if (team) {
    const offenTeam = team.filter(x => x.status === 'bestaetigt' && x.id !== me.id).length;
    $('#z_team').innerHTML = `<h2 id="zeiten-team">Zeiten ${isAdmin() ? 'aller Mitarbeitenden' : 'deines Teams'} – ${MONATE[m - 1]} ${j}</h2>
     <p class="small">${offenTeam ? `<b>${offenTeam}</b> ${offenTeam === 1 ? 'Monat wartet' : 'Monate warten'} auf deine Genehmigung.` : 'Nichts zu genehmigen.'} Klicke auf eine Person, um ihre Zeiten anzusehen.</p>
     ${team.length ? `<table class="tbl"><thead><tr><th>Person</th><th>Status</th><th class="num">Soll</th><th class="num">Gearbeitet</th><th class="num">Differenz</th><th class="num">Saldo</th><th></th></tr></thead><tbody>
      ${team.map(x => { const d = Number(x.ist) - Number(x.soll); return `<tr class="rowlink" data-z="${x.id}"><td><b>${esc(x.name)}</b>${x.id === me.id ? ' <span class="small">(du)</span>' : ''}</td><td><span class="chip ${ZSTATUS[x.status][1]}">${ZSTATUS[x.status][0]}</span></td>
        <td class="num">${hm(Number(x.soll))}</td><td class="num">${hm(Number(x.ist))}</td><td class="num ${vz(d)}">${hmV(d)}</td><td class="num ${vz(Number(x.saldo))}">${hmV(Number(x.saldo))}</td>
        <td class="num">${x.status === 'bestaetigt' && x.id !== me.id ? `<button class="btn sm" data-zgen="${x.id}">Genehmigen</button>` : ''}</td></tr>`; }).join('')}</tbody></table>` : '<div class="empty">Keine Personen.</div>'}`;
    document.querySelectorAll('tr[data-z]').forEach(tr => tr.onclick = e => { if (e.target.closest('button')) return; location.hash = tr.dataset.z === me.id ? '#/zeiten' : '#/zeiten/' + tr.dataset.z; });
    document.querySelectorAll('[data-zgen]').forEach(b => b.onclick = async () => {
      const x = team.find(y => y.id === b.dataset.zgen);
      if (!confirm(`Zeiten von ${x.name} für ${MONATE[m - 1]} ${j} genehmigen? Gearbeitet ${hm(Number(x.ist))} h, Soll ${hm(Number(x.soll))} h.`)) return;
      try { must(await sb.rpc('zeit_status', { p: x.id, j, m, aktion: 'genehmigen', grund: null })); toast('Genehmigt'); offenZaehlen(); zeitenView(pid); } catch (er) { toast(fehler(er)); }
    });
  }
}
function grundDialog(titel, label, pflicht, ok) {
  const dlg = dialogAuf(titel);
  dlg.firstChild.innerHTML = `<form id="gf" class="card form"><h3>${esc(titel)}</h3>
    <div class="field"><label for="g_t">${esc(label)}</label><textarea id="g_t" maxlength="1000" ${pflicht ? 'required' : ''} style="min-height:70px"></textarea></div>
    <div class="btns"><button class="btn" type="submit">OK</button><button class="btn ghost" type="button" id="g_abbr">Abbrechen</button></div></form>`;
  $('#g_abbr').onclick = () => dlg.close();
  $('#gf').onsubmit = e => { e.preventDefault(); const g = $('#g_t').value.trim(); dlg.close(); ok(g); };
  dlg.showModal(); $('#g_t').focus();
}

/* Projekte: legt nur der Admin an; Vorgesetzte sehen die Stunden ihres Teams */
async function projekteAbschnitt(box) {
  const jahr = new Date().getFullYear(), darf = isAdmin() && location.hash === '#/admin';
  const liste = must(await sb.rpc('projekte_auswertung', { d_von: `${jahr}-01-01`, d_bis: `${jahr}-12-31` }));
  box.innerHTML = `<h2>Projekte</h2>
   <p class="small">${darf ? `Diese Projekte stehen allen Mitarbeitenden in der Zeiterfassung zur Auswahl. Ohne Auswahl gilt «${STD_PROJEKT}». Archivierte Projekte sind nicht mehr wählbar.` : 'Stunden deines Teams auf Projekten. Projekte legt der Admin an.'}</p>
   ${liste.length ? `<table class="tbl"><thead><tr><th>Projekt</th><th class="num">Stunden ${jahr}</th>${darf ? '<th></th>' : ''}</tr></thead><tbody>
    ${liste.map(a => `<tr><td><b>${esc(a.name)}</b>${a.aktiv ? '' : ' <span class="chip">archiviert</span>'}${a.beschreibung ? `<div class="small">${esc(a.beschreibung)}</div>` : ''}${a.personen.length ? `<div class="small">${a.personen.map(p => `${esc(p.name)} ${hm(Number(p.stunden))} h`).join(' · ')}</div>` : ''}</td>
     <td class="num">${hm(Number(a.stunden))} h</td>
     ${darf ? `<td class="num nowrap"><button class="btn ghost sm" data-aued="${a.id}">Bearbeiten</button> <button class="btn ghost sm" data-auak="${a.id}">${a.aktiv ? 'Archivieren' : 'Wieder aktivieren'}</button>${a.gebucht ? '' : ` <button class="btn ghost sm" data-audel="${a.id}">Löschen</button>`}</td>` : ''}</tr>`).join('')}</tbody></table>` : '<p class="small">Noch keine Projekte.</p>'}
   ${darf ? '<div class="btns" style="margin-top:12px"><button class="btn ghost" id="au_neu" type="button">Projekt hinzufügen</button></div>' : ''}`;
  if (!darf) return;
  const neu = () => projekteAbschnitt(box);
  const dialog = a => {
    const dlg = dialogAuf(a ? 'Projekt bearbeiten' : 'Projekt hinzufügen');
    dlg.firstChild.innerHTML = `<form id="auf" class="card form"><h3>${a ? 'Projekt bearbeiten' : 'Projekt hinzufügen'}</h3>
      <div class="field"><label for="au_n">Name</label><input type="text" id="au_n" maxlength="80" required value="${esc(a?.name || '')}"></div>
      <div class="field"><label for="au_b">Beschreibung (freiwillig)</label><input type="text" id="au_b" maxlength="300" value="${esc(a?.beschreibung || '')}"></div>
      <div class="btns"><button class="btn" type="submit">Speichern</button><button class="btn ghost" type="button" id="au_abbr">Abbrechen</button></div><div class="err" id="auerr" role="alert"></div></form>`;
    $('#au_abbr').onclick = () => dlg.close();
    $('#auf').onsubmit = async e => {
      e.preventDefault();
      const rec = { name: $('#au_n').value.trim(), beschreibung: $('#au_b').value.trim() || null };
      try { must(a ? await sb.from('aufgaben').update(rec).eq('id', a.id) : await sb.from('aufgaben').insert(rec)); dlg.close(); toast('Gespeichert'); neu(); }
      catch (er) { $('#auerr').textContent = fehler(er); }
    };
    dlg.showModal(); $('#au_n').focus();
  };
  $('#au_neu').onclick = () => dialog(null);
  box.querySelectorAll('[data-aued]').forEach(b => b.onclick = () => dialog(liste.find(a => a.id === b.dataset.aued)));
  box.querySelectorAll('[data-auak]').forEach(b => b.onclick = async () => {
    const a = liste.find(x => x.id === b.dataset.auak);
    try { must(await sb.from('aufgaben').update({ aktiv: !a.aktiv }).eq('id', a.id)); toast(a.aktiv ? 'Archiviert' : 'Wieder aktiv'); neu(); } catch (er) { toast(fehler(er)); }
  });
  box.querySelectorAll('[data-audel]').forEach(b => b.onclick = async () => {
    if (!confirm('Projekt löschen?')) return;
    try { must(await sb.from('aufgaben').delete().eq('id', b.dataset.audel)); toast('Gelöscht'); neu(); } catch (er) { toast(fehler(er)); }
  });
}

/* ---------- app-room: genehmigte Ferien in den Abwesenheitskalender übertragen ---------- */
const AR_ART = { FE: 'Ferien', VF: 'Vormittag Frei', NF: 'Nachmittag Frei', FR: 'Frei (Terminserie)' };
const AR_AKTION = { eintragen: 'Ferien eintragen', loeschen: 'Ferien löschen', wochenplan: 'Freie Tage (Wochenplan) anpassen' };
async function approomView() {
  const [offen, fertig] = await Promise.all([
    sb.from('approom_liste').select('*').eq('status', 'offen').order('erstellt').then(must),
    sb.from('approom_liste').select('*').neq('status', 'offen').order('erledigt_am', { ascending: false }).limit(20).then(must),
  ]);
  const eintr = o => o.aktion === 'wochenplan'
    ? (o.eintraege.length ? `${o.eintraege.some(e => e.wochentage) ? `<table class="tbl"><thead><tr><th>Art</th><th>Freie Wochentage</th><th>Rhythmus</th><th>Von</th><th>Bis</th></tr></thead><tbody>${o.eintraege.filter(e => e.wochentage).map(e => `<tr><td>FR – ${AR_ART.FR}</td><td>${e.wochentage.join(', ')}</td><td>${(e.alle_wochen || 1) === 1 ? 'jede Woche' : `alle ${e.alle_wochen} Wochen`}</td><td>${fd(e.von)}</td><td>${e.bis ? fd(e.bis) : 'offen'}</td></tr>`).join('')}</tbody></table>` : ''}${o.eintraege.filter(e => e.einzeltage).map(e => `<p class="small" style="margin-top:8px"><b>Einzelne freie Tage (FR, Abwesenheit «Frei», ganzer Tag)</b> – aus Monatsregeln, bis Ende nächsten Jahres: ${e.einzeltage.map(fd).join(', ')}</p>`).join('')}` : '<p class="small">Kein Wochenplan mehr: bestehende Frei-Serien ab heute beenden.</p>')
    : `<table class="tbl"><thead><tr><th>Art</th><th>Von</th><th>Bis</th><th class="num">Stunden</th></tr></thead><tbody>${o.eintraege.map(e => `<tr><td>${e.art} – ${AR_ART[e.art]}</td><td>${fd(e.von)}</td><td>${fd(e.bis)}</td><td class="num">${e.stunden ?? ''}</td></tr>`).join('')}</tbody></table>`;
  const karte = o => `<div class="card" style="margin-bottom:16px" data-ar="${o.id}">
    <h3>${AR_AKTION[o.aktion]}: ${esc(o.vorname + ' ' + o.nachname)} ${o.approom_nr ? `<span class="small">(app-room-Nr. ${o.approom_nr})</span>` : '<span class="chip bad">app-room-Nr. fehlt</span>'}</h3>
    <p class="small">${o.aktion === 'wochenplan' ? `Wochenplan geändert ab ${fd(o.ab)}. In app-room sollen ab heute genau diese Frei-Serien bestehen` : `Antrag ${zeitraum(o)}`} · auf der Liste seit ${fd(o.erstellt)}${o.aktion === 'loeschen' && o.eingetragen_ids ? ` · in app-room eingetragen als Nr. ${esc(o.eingetragen_ids)}` : ''}</p>
    ${eintr(o)}
    <div class="fgrid" style="margin-top:10px">
     <div class="field"><label for="ids_${o.id}">Nummern der Einträge in app-room (abs_id)</label><input type="text" id="ids_${o.id}" maxlength="500" value="${esc(o.approom_ids || '')}"></div>
     <div class="field"><label for="no_${o.id}">Notiz, z. B. gefundene Abweichungen</label><textarea id="no_${o.id}" maxlength="4000" style="min-height:60px">${esc(o.notiz || '')}</textarea></div>
    </div>
    <div class="btns"><button class="btn" data-fertig="erledigt">Erledigt</button><button class="btn ghost" data-fertig="problem">Problem melden</button></div></div>`;
  const jahr = new Date().getFullYear();
  const soll = Object.fromEntries(await Promise.all([...new Set(offen.map(o => o.person_id))].map(async pid => [pid, must(await sb.rpc('approom_soll', { p: pid, j: jahr }))])));
  const daten = { heute: today(), jahr, auftraege: offen.map(o => ({ auftrag: o.id, aktion: o.aktion, person: o.vorname + ' ' + o.nachname, approom_nr: o.approom_nr, ab: o.ab, eintraege: o.eintraege, eingetragen_ids: o.eingetragen_ids, soll_im_jahr: soll[o.person_id] })) };
  app.innerHTML = `<h1>app-room</h1><p class="sub">Genehmigte oder stornierte Ferien und geänderte Wochenpläne, die noch im Abwesenheitskalender von app-room nachzutragen sind. Halbe Tage immer mit 4 Stunden, freie Tage als Terminserie «Frei» (aus Monatsregeln als einzelne Tage).</p>
   ${offen.length ? offen.map(karte).join('') : '<div class="empty">Nichts offen.</div>'}
   <script type="application/json" id="approom-daten">${JSON.stringify(daten).replace(/</g, '\\u003c')}</script>
   <h2>Zuletzt erledigt</h2>
   ${fertig.length ? `<table class="tbl"><thead><tr><th>Person</th><th>Was</th><th>Aktion</th><th>Status</th><th>Notiz</th></tr></thead><tbody>${fertig.map(o => `<tr><td>${esc(o.vorname + ' ' + o.nachname)}</td><td>${o.aktion === 'wochenplan' ? 'Wochenplan ab ' + fd(o.ab) : zeitraum(o)}</td><td>${{ eintragen: 'eingetragen', loeschen: 'gelöscht', wochenplan: 'Serien angepasst' }[o.aktion]}${o.approom_ids ? `<div class="small">Nr. ${esc(o.approom_ids)}</div>` : ''}</td><td><span class="chip ${o.status === 'erledigt' ? 'ok' : 'bad'}">${o.status}</span><div class="small">${fd(o.erledigt_am)}</div></td><td class="small">${esc(o.notiz || '')}</td></tr>`).join('')}</tbody></table>` : '<p class="small">Noch nichts.</p>'}
   <div class="err" id="arerr" role="alert"></div>`;
  document.querySelectorAll('[data-ar] [data-fertig]').forEach(b => b.onclick = async () => {
    const id = b.closest('[data-ar]').dataset.ar;
    try {
      must(await sb.from('approom_auftraege').update({ status: b.dataset.fertig, approom_ids: $('#ids_' + id).value.trim() || null, notiz: $('#no_' + id).value.trim() || null }).eq('id', id));
      toast(b.dataset.fertig === 'erledigt' ? 'Abgehakt' : 'Als Problem markiert'); offenZaehlen(); approomView();
    } catch (er) { $('#arerr').textContent = fehler(er); }
  });
}

/* ---------- Person bearbeiten + Wochenmuster ---------- */
/* ---------- Regeln (Rhythmen) zum Wochenplan ---------- */
const NR_TEXT = { 1: '1.', 2: '2.', 3: '3.', 4: '4.', 5: 'letzten' };
const zeitenText = r => r.von1 ? r.von1.slice(0, 5) + '–' + r.bis1.slice(0, 5) + (r.von2 ? ' · ' + r.von2.slice(0, 5) + '–' + r.bis2.slice(0, 5) : '') : '';
function regelText(r) {
  const tage = [...r.wochentage].sort().map(w => DAYS[w - 1]).join(', ');
  const was = r.art === 'frei' ? 'frei' : 'Arbeit ' + zeitenText(r);
  const rh = r.rhythmus === 'wochen' ? (r.alle_n === 1 ? 'jede Woche' : `alle ${r.alle_n} Wochen`)
    : `am ${[...r.monat_nr].sort().map(n => NR_TEXT[n]).join(', ').replace(/, (?=[^,]+$)/, ' und ')} ${tage} im Monat`;
  return `<b>${esc(tage)}</b> ${esc(was)}, ${esc(rh)}`;
}
// Gilt die Regel ab Beginn ihrer Wochenplan-Version (plan_ab), steht kein Startdatum
const gueltigText = r => [r.plan_ab && r.gueltig_von <= r.plan_ab ? '' : 'ab ' + fd(r.gueltig_von), r.gueltig_bis ? 'bis ' + fd(r.gueltig_bis) : ''].filter(Boolean).join(' ') || 'durchgehend';
function regelTrifft(r, d) {
  const wd = (d.getDay() + 6) % 7 + 1, iso = ds(d);
  if (!r.wochentage.includes(wd) || iso < r.gueltig_von || (r.gueltig_bis && iso > r.gueltig_bis)) return false;
  if (r.rhythmus === 'wochen') {
    const mon = x => { const t = new Date(x.getFullYear(), x.getMonth(), x.getDate(), 12); t.setDate(t.getDate() - (t.getDay() + 6) % 7); return t; };
    return Math.round((mon(d) - mon(new Date(r.gueltig_von + 'T12:00'))) / 864e5 / 7) % r.alle_n === 0;
  }
  const n7 = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7);
  return r.monat_nr.includes(Math.ceil(d.getDate() / 7)) || (r.monat_nr.includes(5) && n7.getMonth() !== d.getMonth());
}
// Icon-Buttons «Bearbeiten» und «Löschen»: attribute data-edit… und data-del…, was = Bezeichnung für Vorleseprogramme
const ICON = { edit: '<path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/>', del: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>' };
const iconKnopf = (art, attr, wert, was) => `<button class="ib${art === 'del' ? ' weg' : ''}" type="button" data-${art}${attr}="${esc(wert)}" title="${art === 'del' ? 'Löschen' : 'Bearbeiten'}" aria-label="${esc(was)} ${art === 'del' ? 'löschen' : 'bearbeiten'}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[art]}</svg></button>`;
const aktionen = (attr, wert, was) => `<span class="ibs">${iconKnopf('edit', attr, wert, was)}${iconKnopf('del', attr, wert, was)}</span>`;
function regelnHTML(regeln, aenderbar, attr = 'r') {
  if (!regeln.length) return '';
  return `<table class="tbl"><tbody>${regeln.map(r => `<tr><td>${regelText(r)}${r.bemerkung ? `<div class="small">${esc(r.bemerkung)}</div>` : ''}</td><td class="small nowrap">${gueltigText(r)}</td>${aenderbar ? `<td class="num">${aktionen(attr, r.id, 'Regel')}</td>` : ''}</tr>`).join('')}</tbody></table>`;
}
// Eigener Dialog: speichert die Regel sofort. alt: bestehende Regel zum Bearbeiten
// version: { ab, bis, plan } der Wochenplan-Version, zu der die Regel gehört
function regelDialog(p, version, fertig, alt) {
  const dlg = dialogAuf(alt ? 'Regel bearbeiten' : 'Regel hinzufügen', true);
  regelFormular(dlg.firstChild, { p, alt, plan: () => version.plan, ab: version.ab > today() || (version.bis && version.bis < today()) ? version.ab : today(), gilt: () => version, knopf: 'Regel speichern', abbrechen: () => dlg.close(),
    uebernehmen: async r => { must(alt ? await sb.from('wochenplan_regeln').update(r).eq('id', alt.id) : await sb.from('wochenplan_regeln').insert({ ...r, plan_ab: version.ab })); dlg.close(); toast('Regel gespeichert'); fertig(); } });
  dlg.showModal(); $('#rf input[name="r_tag"]').focus();
}
// Formular für eine Regel. plan(): Wochenplan, aus dem die Arbeitszeiten vorgeschlagen werden; gilt(): Zeitraum { ab, bis } der Version; uebernehmen(regel) erhält die geprüfte Regel
function regelFormular(box, { p, alt, plan, ab, gilt, knopf, abbrechen, uebernehmen }) {
  const tagPills = DAYS.map((d, i) => `<label class="pill"><input type="checkbox" name="r_tag" value="${i + 1}"><span>${d}</span></label>`).join('');
  const nrPills = [1, 2, 3, 4, 5].map(n => `<label class="pill"><input type="checkbox" name="r_nr" value="${n}"><span>${n === 5 ? 'letzter' : n + '.'}</span></label>`).join('');
  box.innerHTML = `<form id="rf" class="card form"><h3>${alt ? 'Regel bearbeiten' : 'Regel hinzufügen'}</h3>
    <p class="small">${esc(name(p))} · Eine Regel übersteuert diese Wochenplan-Version an bestimmten Tagen im gewählten Rhythmus. Gelten mehrere Regeln am selben Tag, zählt die zuletzt erfasste.${alt?.id && alt.gueltig_von <= today() ? ' Änderungen gelten auch rückwirkend; genehmigte Monate bleiben unverändert.' : ''}</p>
    <fieldset class="field"><legend>Wochentage</legend><div class="pills emp" style="--n:6;--m:6">${tagPills}</div></fieldset>
    <fieldset class="field"><legend>An diesen Tagen</legend>
     <label><input type="radio" name="r_art" value="frei" checked> frei</label> <label style="margin-left:14px"><input type="radio" name="r_art" value="arbeit"> arbeiten</label>
     <div id="r_zeit" hidden style="margin-top:8px"><div class="fgrid">
      <div class="field"><label for="r_v1">Von</label><input type="time" id="r_v1"></div><div class="field"><label for="r_b1">Bis</label><input type="time" id="r_b1"></div>
      <div class="field"><label for="r_v2">Von (2. Block, freiwillig)</label><input type="time" id="r_v2"></div><div class="field"><label for="r_b2">Bis (2. Block)</label><input type="time" id="r_b2"></div>
     </div></div></fieldset>
    <div class="field" style="max-width:280px"><label for="r_rh">Wiederholen</label><select id="r_rh">
     <option value="w1">jede Woche</option><option value="w2">alle 2 Wochen</option><option value="w3">alle 3 Wochen</option><option value="w4">alle 4 Wochen</option><option value="m">monatlich</option></select></div>
    <fieldset class="field" id="r_mon" hidden><legend>Am wievielten Wochentag im Monat (mehrere möglich, z. B. 1. und 3.)</legend><div class="pills emp" style="--n:5;--m:5">${nrPills}</div></fieldset>
    <div class="fgrid">
     <div class="field"><label for="r_von">Ab (die Woche zählt als 1. Woche)</label><input type="date" id="r_von" value="${esc(ab)}" required></div>
     <div class="field"><label for="r_bis">Bis (freiwillig)</label><input type="date" id="r_bis"></div>
    </div>
    <div class="field"><label for="r_bem">Bemerkung (freiwillig)</label><input type="text" id="r_bem" maxlength="200"></div>
    <div class="note" id="r_vor" hidden></div>
    <div class="btns" style="margin-top:14px"><button class="btn" type="submit">${knopf}</button><button class="btn ghost" type="button" id="r_abbr">Abbrechen</button></div>
    <div class="err" id="rerr" role="alert"></div></form>`;
  const f = $('#rf');
  if (alt) {
    f.querySelectorAll('[name="r_tag"]').forEach(x => x.checked = alt.wochentage.includes(+x.value));
    f.querySelectorAll('[name="r_nr"]').forEach(x => x.checked = !!alt.monat_nr?.includes(+x.value));
    f.querySelectorAll('[name="r_art"]').forEach(x => x.checked = x.value === alt.art);
    ['v1', 'b1', 'v2', 'b2'].forEach(k => $('#r_' + k).value = (alt[(k[0] === 'v' ? 'von' : 'bis') + k[1]] || '').slice(0, 5));
    $('#r_rh').value = alt.rhythmus === 'monat' ? 'm' : 'w' + alt.alle_n;
    $('#r_von').value = alt.gueltig_von; $('#r_bis').value = alt.gueltig_bis || ''; $('#r_bem').value = alt.bemerkung || '';
  }
  const werte = n => [...f.querySelectorAll(`input[name="${n}"]:checked`)].map(x => +x.value);
  const regel = () => {
    const rh = $('#r_rh').value, art = f.querySelector('input[name="r_art"]:checked').value, v = id => $(id).value || null;
    const r = { person_id: p.id, wochentage: werte('r_tag'), art, rhythmus: rh === 'm' ? 'monat' : 'wochen', alle_n: rh === 'm' ? null : +rh.slice(1),
      monat_nr: rh === 'm' ? werte('r_nr') : null, gueltig_von: $('#r_von').value, gueltig_bis: v('#r_bis'), bemerkung: $('#r_bem').value.trim() || null,
      von1: null, bis1: null, von2: null, bis2: null };
    if (art === 'arbeit') { r.von1 = v('#r_v1'); r.bis1 = v('#r_b1'); if (v('#r_v2') && v('#r_b2')) { r.von2 = v('#r_v2'); r.bis2 = v('#r_b2'); } }
    return r;
  };
  const upd = ev => {
    const r = regel();
    $('#r_zeit').hidden = r.art !== 'arbeit';
    $('#r_mon').hidden = r.rhythmus !== 'monat';
    if (ev?.target?.name === 'r_tag' || ev?.target?.name === 'r_art') { // Zeiten aus dem Wochenplan vorschlagen
      const akt = plan(), t = r.art === 'arbeit' && akt?.tage.find((x, i) => r.wochentage.includes(i + 1) && x?.von1) || akt?.tage.find(x => x?.von1);
      if (t && r.art === 'arbeit' && !$('#r_v1').value) { $('#r_v1').value = t.von1.slice(0, 5); $('#r_b1').value = t.bis1.slice(0, 5); if (t.von2) { $('#r_v2').value = t.von2.slice(0, 5); $('#r_b2').value = t.bis2.slice(0, 5); } }
    }
    const vor = $('#r_vor');
    if (!r.wochentage.length || !r.gueltig_von || (r.rhythmus === 'monat' && !r.monat_nr.length)) { vor.hidden = true; return; }
    const v = gilt(), vorbei = v.bis && v.bis < today(), tr = [], d = pd([r.gueltig_von, v.ab, vorbei ? '' : today()].sort().pop());
    for (let i = 0; i < 400 && tr.length < 8 && (!v.bis || ds(d) <= v.bis); i++, d.setDate(d.getDate() + 1)) if (regelTrifft(r, d)) tr.push(`${WT[d.getDay()]} ${fd(ds(d))}`);
    vor.innerHTML = tr.length ? `${vorbei ? 'Trifft auf' : 'Trifft als Nächstes auf'}: ${tr.join(' · ')}` : '<span class="warn">Trifft in dieser Version auf keinen Tag.</span>';
    vor.hidden = false;
  };
  f.addEventListener('input', upd); f.addEventListener('change', upd); upd();
  $('#r_abbr').onclick = abbrechen;
  f.onsubmit = async e => {
    e.preventDefault(); $('#rerr').textContent = '';
    const r = regel();
    if (!r.wochentage.length) return $('#rerr').textContent = 'Bitte mindestens einen Wochentag wählen.';
    if (r.rhythmus === 'monat' && !r.monat_nr.length) return $('#rerr').textContent = 'Bitte wählen, am wievielten Wochentag im Monat (z. B. 1. und 3.).';
    if (r.art === 'arbeit' && (!r.von1 || !r.bis1 || r.bis1 <= r.von1)) return $('#rerr').textContent = 'Bitte gültige Arbeitszeiten angeben (Ende nach Beginn).';
    if (r.von2 && (r.von2 < r.bis1 || r.bis2 <= r.von2)) return $('#rerr').textContent = 'Der 2. Block muss nach dem 1. Block liegen und darf sich nicht überschneiden.';
    if (r.gueltig_bis && r.gueltig_bis < r.gueltig_von) return $('#rerr').textContent = 'Das Enddatum liegt vor dem Startdatum.';
    try { await uebernehmen(r); }
    catch (er) { $('#rerr').textContent = fehler(er); }
  };
}

// wahl: geöffnetes Ferienjahr und geöffnete Wochenplan-Version, bleibt beim Neuladen nach dem Speichern erhalten
async function personView(id, wahl = {}) {
  const p = id ? must(await sb.from('personen').select('*').eq('id', id).single()) : { vorname: '', nachname: '', email: '', rolle: 'mitarbeitend', pensum: 100 };
  const chefs = isAdmin() ? must(await sb.from('personen').select('id,vorname,nachname,rolle').in('rolle', ['vorgesetzt', 'admin']).order('nachname')) : [];
  const wm = id ? must(await sb.from('wochenmuster').select('*').eq('person_id', id)) : [];
  const regeln = id ? must(await sb.from('wochenplan_regeln').select('*').eq('person_id', id).order('erstellt')) : [];
  const versionen = [...new Set(wm.map(r => r.gueltig_ab))].sort();
  const neuLaden = () => personView(id, wahl);
  const akt = musterAm(wm), back = isAdmin() ? '#/admin' : '#/team';
  const jahr = new Date().getFullYear();
  const [antr, korr, saldo, zkorr] = id ? await Promise.all([
    sb.from('ferien_antraege').select('*').eq('person_id', id).order('von', { ascending: false }).then(must),
    sb.from('ferien_korrekturen').select('*').eq('person_id', id).order('jahr', { ascending: false }).order('erstellt', { ascending: false }).then(must),
    sb.rpc('zeit_saldo', { p: id, bis: today() }).then(must),
    sb.from('zeit_korrekturen').select('*').eq('person_id', id).order('datum', { ascending: false }).then(must),
  ]) : [[], [], 0, []];
  const fJahre = id ? alleFerienJahre(antr, korr) : [], fKonten = await Promise.all(fJahre.map(j => sb.rpc('ferien_konto', { p: id, j }).then(must)));
  if (!fJahre.includes(wahl.jahr)) wahl.jahr = jahr;
  if (!versionen.includes(wahl.ab)) wahl.ab = akt?.ab || versionen[0];
  // Letzter Tag einer Version, leer = unbefristet. ohne: Version, die gerade verschoben wird
  const versionBis = (v, ohne) => { const n = versionen.find(x => x > v && x !== ohne); if (!n) return null; const d = pd(n); d.setDate(d.getDate() - 1); return ds(d); };
  const versionVon = v => ({ ab: v, bis: versionBis(v), plan: musterAm(wm, v) });
  const planHTML = v => {
    const { bis, plan } = versionVon(v);
    return `${planTabelle(plan, bis)}
     <div class="btns" style="margin-top:12px"><span class="small">Total <b>${hm(plan.tage.reduce((a, r) => a + stunden(r), 0))} h</b> pro Woche</span>${aktionen('v', v, `Version ab ${fd(v)}`)}</div>
     <h3 style="margin-top:24px">Regeln (Rhythmen) dieser Version</h3>
     <p class="small">Für Tage, die nicht jede Woche gleich sind, z. B. «jeden 1. und 3. Samstag im Monat arbeiten» oder «alle 2 Wochen Freitag frei».</p>
     ${regelnHTML(regeln.filter(r => r.plan_ab === v), true) || '<p class="small">Keine Regeln.</p>'}
     <div class="btns" style="margin-top:12px"><button class="btn ghost" data-rneu="${v}" type="button">Regel hinzufügen</button></div>`;
  };
  const ro = !isAdmin() ? 'disabled' : '';

  app.innerHTML = `<p><a href="${back}" class="small">← zurück</a></p><h1>${id ? esc(name(p)) : 'Neue Person'}</h1>
   ${id && !p.user_id ? `<p class="sub">Hat sich noch nie angemeldet. ${isAdmin() ? 'Mit «Anmeldelink senden» erhält sie eine Mail zum Anmelden. ' : ''}Sie kann den Link auch selbst auf der Anmeldeseite anfordern.</p>` : '<p class="sub"></p>'}
   <form id="pf" class="form">
    <div class="fgrid">
     <div class="field"><label for="p_vn">Vorname</label><input type="text" id="p_vn" value="${esc(p.vorname)}" required ${ro}></div>
     <div class="field"><label for="p_nn">Nachname</label><input type="text" id="p_nn" value="${esc(p.nachname)}" required ${ro}></div>
     <div class="field"><label for="p_em">E-Mail-Adresse (für die Anmeldung)</label><input type="email" id="p_em" value="${esc(p.email)}" required ${ro}></div>
     <div class="field"><label for="p_ro">Rolle</label><select id="p_ro" ${ro}>${Object.entries(ROLLEN).map(([k, v]) => `<option value="${k}" ${p.rolle === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
     <div class="field"><label for="p_vg">Vorgesetzte Person (genehmigt Ferien)</label><select id="p_vg" ${ro}><option value="">– keine –</option>${chefs.filter(c => c.id !== id).map(c => `<option value="${c.id}" ${p.vorgesetzt_id === c.id ? 'selected' : ''}>${esc(name(c))}</option>`).join('')}${!isAdmin() && p.vorgesetzt_id ? `<option selected>${esc(name(me))}</option>` : ''}</select></div>
     <div class="field"><label for="p_pe">Pensum in %</label><input type="number" id="p_pe" min="1" max="100" step="any" value="${esc(p.pensum)}" required ${ro}></div>
     <div class="field"><label for="p_ei">Eintritt</label><input type="date" id="p_ei" value="${esc(p.eintritt || '')}" ${ro}></div>
     <div class="field"><label for="p_au">Austritt</label><input type="date" id="p_au" value="${esc(p.austritt || '')}" ${ro}></div>
     <div class="field"><label for="p_fa">Ferientage pro Jahr (leer = ${n1(Number(EIN.ferientage_vollzeit))} × Pensum)</label><input type="number" id="p_fa" min="0" max="60" step="0.5" value="${esc(p.ferien_anspruch ?? '')}" ${ro}></div>
     <div class="field"><label for="p_ar">Nummer in app-room (leer = Zuordnung über den Namen)</label><input type="number" id="p_ar" min="1" step="1" value="${esc(p.approom_nr ?? '')}" ${ro}></div>
    </div>
    ${isAdmin() && !id ? '<div class="field"><label><input type="checkbox" id="p_link" checked> Anmeldelink gleich per Mail senden (eine Stunde gültig)</label></div>' : ''}
    ${isAdmin() ? `<div class="btns"><button class="btn" type="submit">${id ? 'Speichern' : 'Person anlegen'}</button>${id ? '<button class="btn ghost" type="button" id="p_mail">Anmeldelink senden</button>' : ''}${id && p.user_id !== me.user_id ? '<button class="btn ghost" type="button" id="del">Person löschen</button>' : ''}</div>` : ''}
    <div class="err" id="perr" role="alert"></div>
   </form>
   ${id ? `<h2>Wochenplan</h2>
    <p class="small">Soll bei ${n1(p.pensum)} %: <b>${hm(sollWoche(p))} h</b> pro Woche. Ein Tag ohne Zeiten ist frei. Für eine Änderung eine neue Version mit Startdatum erfassen, damit vergangene Wochen unverändert bleiben.</p>
    <div class="btns" style="margin:14px 0"><button class="btn" id="w_neu" type="button">Neue Wochenplan-Version erfassen</button></div>
    ${versionen.length ? chipsHTML('plan', 'Wochenplan-Version', versionen.map(v => ({ wert: v, text: `ab ${fd(v)}${v === akt?.ab ? ' · aktuell' : v > today() ? ' · geplant' : ''}`, html: planHTML(v) })), wahl.ab) : '<div class="empty">Noch kein Wochenplan.</div>'}` : ''}
   ${id ? `<h2>Ferien</h2>
    ${chipsHTML('jahr', 'Ferienjahr', fJahre.map((j, i) => ({ wert: j, text: String(j), html: ferienJahrHTML(j, fKonten[i], antr, korr.filter(k => k.jahr === j)) })), wahl.jahr)}
    ${isAdmin() ? `<div class="btns" style="margin-top:12px"><button class="btn ghost" id="k_neu_k" type="button">Korrektur oder Übertrag erfassen</button></div>` : ''}
    <h2>Stunden</h2>
    <div class="stats"><div class="stat"><small>Saldo bis heute</small><b class="${vz(Number(saldo))}">${hmV(Number(saldo || 0))} h</b></div></div>
    <div class="btns" style="margin:12px 0"><a class="btn ghost" href="#/zeiten/${id}">Zeiten ansehen</a>${isAdmin() ? '<button class="btn ghost" id="zk_neu" type="button">Stunden-Korrektur oder Übertrag erfassen</button>' : ''}</div>
    ${zkorr.length ? `<table class="tbl"><thead><tr><th>Datum</th><th class="num">Stunden</th><th>Bemerkung</th><th></th></tr></thead><tbody>${zkorr.map(k => `<tr><td>${fd(k.datum)}</td><td class="num ${vz(Number(k.stunden))}">${hmV(Number(k.stunden))}</td><td>${esc(k.bemerkung)}</td><td class="num">${isAdmin() ? `<button class="btn ghost sm" data-delzk="${k.id}">Löschen</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="small">Keine Stunden-Korrekturen.</p>'}` : ''}`;

  if (id && isAdmin()) {
    $('#k_neu_k').onclick = () => {
      const dlg = dialogAuf('Korrektur oder Übertrag erfassen');
      dlg.firstChild.innerHTML = `<form id="kf" class="card form"><h3>Korrektur oder Übertrag erfassen</h3><p class="small">${esc(name(p))}</p>
       <div class="fgrid">
        <div class="field"><label for="k_j">Jahr</label><input type="number" id="k_j" value="${wahl.jahr}" min="2000" max="2100" required></div>
        <div class="field"><label for="k_a">Art</label><select id="k_a"><option value="korrektur">Korrektur (verfällt nicht)</option><option value="uebertrag">Übertrag aus dem Vorjahr (verfällt Ende Februar)</option></select></div>
        <div class="field"><label for="k_t">Tage (+ oder −)</label><input type="number" id="k_t" step="0.5" required></div>
        <div class="field"><label for="k_b">Bemerkung</label><input type="text" id="k_b" maxlength="500" required></div>
       </div>
       <p class="small">Ab ${esc(EIN.ferien_start_jahr)} wird der Übertrag automatisch aus dem Vorjahr berechnet. Resttage aus früheren Jahren hier als «Übertrag» erfassen.</p>
       <div class="btns" style="margin-top:14px"><button class="btn" type="submit">Speichern</button><button class="btn ghost" type="button" id="k_abbr">Abbrechen</button></div>
       <div class="err" id="kerr" role="alert"></div></form>`;
      $('#k_abbr').onclick = () => dlg.close();
      $('#kf').onsubmit = async e => {
        e.preventDefault(); $('#kerr').textContent = '';
        try { must(await sb.from('ferien_korrekturen').insert({ person_id: id, jahr: +$('#k_j').value, art: $('#k_a').value, tage: +$('#k_t').value, bemerkung: $('#k_b').value.trim() })); wahl.jahr = +$('#k_j').value; dlg.close(); toast('Gespeichert'); neuLaden(); }
        catch (er) { $('#kerr').textContent = fehler(er); }
      };
      dlg.showModal(); $('#k_t').focus();
    };
    $('#zk_neu').onclick = () => {
      const dlg = dialogAuf('Stunden-Korrektur erfassen');
      dlg.firstChild.innerHTML = `<form id="zkf" class="card form"><h3>Stunden-Korrektur oder Übertrag</h3><p class="small">${esc(name(p))} · z. B. Saldo aus der bisherigen Zeiterfassung als Übertrag per ${fd(EIN.zeit_start)}.</p>
       <div class="fgrid">
        <div class="field"><label for="zk_d">Datum</label><input type="date" id="zk_d" value="${esc(EIN.zeit_start || today())}" required></div>
        <div class="field"><label for="zk_h">Stunden (+ oder −, z. B. 12:30 oder −4,5)</label><input type="text" id="zk_h" inputmode="decimal" required></div>
       </div>
       <div class="field"><label for="zk_b">Bemerkung</label><input type="text" id="zk_b" maxlength="500" required></div>
       <div class="btns" style="margin-top:14px"><button class="btn" type="submit">Speichern</button><button class="btn ghost" type="button" id="zk_abbr">Abbrechen</button></div>
       <div class="err" id="zkerr" role="alert"></div></form>`;
      $('#zk_abbr').onclick = () => dlg.close();
      $('#zkf').onsubmit = async e => {
        e.preventDefault(); $('#zkerr').textContent = '';
        const roh = $('#zk_h').value.trim().replace(/^[−–]/, '-'), neg = roh.startsWith('-'), h = parseH(roh.replace(/^[+-]/, ''));
        if (h == null || Number.isNaN(h) || h === 0) return $('#zkerr').textContent = 'Bitte Stunden angeben, z. B. 12:30 oder −4,5.';
        try { must(await sb.from('zeit_korrekturen').insert({ person_id: id, datum: $('#zk_d').value, stunden: Math.round((neg ? -h : h) * 100) / 100, bemerkung: $('#zk_b').value.trim() })); dlg.close(); toast('Gespeichert'); neuLaden(); }
        catch (er) { $('#zkerr').textContent = fehler(er); }
      };
      dlg.showModal(); $('#zk_h').focus();
    };
    document.querySelectorAll('[data-delzk]').forEach(b => b.onclick = async () => {
      if (!confirm('Stunden-Korrektur löschen?')) return;
      try { must(await sb.from('zeit_korrekturen').delete().eq('id', b.dataset.delzk)); toast('Gelöscht'); neuLaden(); } catch (er) { toast(fehler(er)); }
    });
    document.querySelectorAll('[data-delk]').forEach(b => b.onclick = async () => {
      if (!confirm('Korrektur löschen?')) return;
      try { must(await sb.from('ferien_korrekturen').delete().eq('id', b.dataset.delk)); toast('Gelöscht'); neuLaden(); } catch (er) { toast(fehler(er)); }
    });
  }

  if (isAdmin()) {
    $('#pf').onsubmit = async e => {
      e.preventDefault(); $('#perr').textContent = '';
      const rec = { vorname: $('#p_vn').value.trim(), nachname: $('#p_nn').value.trim(), email: $('#p_em').value.trim().toLowerCase(), rolle: $('#p_ro').value,
        vorgesetzt_id: $('#p_vg').value || null, pensum: +$('#p_pe').value, eintritt: $('#p_ei').value || null, austritt: $('#p_au').value || null,
        ferien_anspruch: $('#p_fa').value === '' ? null : +$('#p_fa').value, approom_nr: $('#p_ar').value === '' ? null : +$('#p_ar').value };
      try {
        const saved = must(id ? await sb.from('personen').update(rec).eq('id', id).select().single() : await sb.from('personen').insert(rec).select().single());
        if (saved.id === me.id) me = saved;
        let text = 'Gespeichert';
        if (!id && $('#p_link').checked) {
          const { error } = await linkSenden(saved.email);
          if (error) alert('Die Person ist angelegt, aber der Anmeldelink wurde nicht verschickt: ' + fehler(error));
          else text = 'Angelegt, Anmeldelink verschickt';
        }
        toast(text); id ? neuLaden() : location.hash = '#/person/' + saved.id;
      } catch (er) { $('#perr').textContent = fehler(er); }
    };
    const pm = $('#p_mail');
    if (pm) pm.onclick = async () => {
      if (!confirm(`Anmeldelink an ${p.email} senden? Er ist eine Stunde gültig.`)) return;
      pm.disabled = true; $('#perr').textContent = '';
      const { error } = await linkSenden(p.email);
      pm.disabled = false;
      if (error) $('#perr').textContent = fehler(error); else toast('Anmeldelink verschickt');
    };
    const del = $('#del');
    if (del) del.onclick = async () => {
      if (!confirm(`${name(p)} wirklich löschen? Wochenplan und alle weiteren Daten dieser Person werden ebenfalls gelöscht. Das kann nicht rückgängig gemacht werden.`)) return;
      try { must(await sb.from('personen').delete().eq('id', id)); toast('Gelöscht'); location.hash = '#/admin'; } catch (er) { $('#perr').textContent = fehler(er); }
    };
  }
  if (!id) return;
  chipsAktivieren('plan', v => wahl.ab = v);
  chipsAktivieren('jahr', v => wahl.jahr = +v);

  // altAb: Startdatum der Version, die bearbeitet wird; ohne altAb entsteht eine neue
  const versionDialog = altAb => {
    const vorlage = altAb ? musterAm(wm, altAb) : akt, titel = altAb ? 'Wochenplan-Version bearbeiten' : 'Neue Wochenplan-Version';
    const dlg = dialogAuf(titel, true);
    dlg.firstChild.innerHTML = `<div class="card form"><form id="wf"><h3>${titel}</h3><p class="small">${esc(name(p))} · Soll bei ${n1(p.pensum)} %: <b>${hm(sollWoche(p))} h</b> pro Woche. ${altAb ? '' : 'Vorausgefüllt mit dem aktuellen Plan und seinen Regeln. '}Ein Tag ohne Zeiten ist frei.${altAb && altAb <= today() ? ' Änderungen gelten auch rückwirkend; genehmigte Monate bleiben unverändert.' : ''}</p>
     <div class="field" style="max-width:240px"><label for="w_ab">Gültig ab</label><input type="date" id="w_ab" value="${altAb || today()}" required></div>
     <table class="wm"><thead><tr><th>Tag</th><th>Von</th><th>Bis</th><th class="opt">Von</th><th class="opt">Bis</th><th class="num">Std.</th></tr></thead><tbody>
     ${DAYS.map((d, i) => { const r = vorlage?.tage[i]; return `<tr data-d="${i + 1}"><td class="d">${d}</td>
       <td><input type="time" class="v1" value="${esc(r?.von1?.slice(0, 5) || '')}" aria-label="${DAYS_L[i]} von"></td><td><input type="time" class="b1" value="${esc(r?.bis1?.slice(0, 5) || '')}" aria-label="${DAYS_L[i]} bis"></td>
       <td class="opt"><input type="time" class="v2" value="${esc(r?.von2?.slice(0, 5) || '')}" aria-label="${DAYS_L[i]} von (2. Block)"></td><td class="opt"><input type="time" class="b2" value="${esc(r?.bis2?.slice(0, 5) || '')}" aria-label="${DAYS_L[i]} bis (2. Block)"></td>
       <td class="num t"></td></tr>`; }).join('')}
     </tbody><tfoot><tr><td></td><td colspan="2" class="small">Total pro Woche</td><td colspan="2" class="opt"></td><td class="num t" id="w_tot"></td></tr></tfoot></table>
     <p class="small">Zweiter Block z. B. für den Nachmittag nach der Mittagspause. Am Handy quer halten, um ihn zu sehen.</p></form>
     <h3 style="margin-top:24px">Regeln (Rhythmen)</h3>
     <p class="small">Für Tage, die nicht jede Woche gleich sind, z. B. «alle 2 Wochen Freitag frei». Die Regeln gelten nur für diese Version und werden zusammen mit ihr gespeichert.</p>
     <div id="w_regeln"></div>
     <div class="btns" style="margin:12px 0 20px"><button class="btn ghost" type="button" id="w_rneu">Regel hinzufügen</button></div>
     <div id="w_rform" style="margin:12px 0 20px" hidden></div>
     <div class="btns"><button class="btn" type="submit" form="wf">Version speichern</button><button class="btn ghost" type="button" id="w_abbr">Abbrechen</button></div><div class="err" id="werr" role="alert"></div></div>`;
    $('#w_abbr').onclick = () => dlg.close();
    const wf = $('#wf');
    // Regeln der Version (mit id = schon gespeichert); eine neue Version übernimmt Kopien aus der aktuellen
    const planRegeln = altAb ? regeln.filter(r => r.plan_ab === altAb).map(r => ({ ...r }))
      : regeln.filter(r => !r.plan_ab || r.plan_ab === akt?.ab).map(r => ({ ...r, id: r.plan_ab ? undefined : r.id }));
    // In einer neuen Version fallen Regeln weg, die vor ihrem Beginn enden
    const giltNoch = r => altAb || !r.gueltig_bis || r.gueltig_bis >= abWert;
    const zeilen = () => [...wf.querySelectorAll('tbody tr')].map(tr => {
      const g = c => tr.querySelector(c).value || null;
      const r = { person_id: id, gueltig_ab: $('#w_ab').value, wochentag: +tr.dataset.d, von1: g('.v1'), bis1: g('.b1'), von2: g('.v2'), bis2: g('.b2') };
      if (!r.von1 || !r.bis1) { r.von1 = r.bis1 = r.von2 = r.bis2 = null; }
      if (!r.von2 || !r.bis2) { r.von2 = r.bis2 = null; }
      return r;
    });
    let abWert = $('#w_ab').value;
    const regelnZeigen = () => {
      $('#w_regeln').innerHTML = regelnHTML(planRegeln.map((r, i) => ({ ...r, id: i, plan_ab: abWert })).filter(giltNoch), true, 'e') || '<p class="small">Keine Regeln.</p>';
      dlg.querySelectorAll('[data-dele]').forEach(b => b.onclick = () => { planRegeln.splice(+b.dataset.dele, 1); regelnZeigen(); });
      dlg.querySelectorAll('[data-edite]').forEach(b => b.onclick = () => regelAuf(planRegeln[+b.dataset.edite]));
    };
    const regelZu = () => { $('#w_rform').hidden = true; $('#w_rform').innerHTML = ''; $('#w_rneu').hidden = false; };
    const regelAuf = alt => {
      regelFormular($('#w_rform'), { p, alt, plan: () => ({ tage: zeilen() }), ab: abWert, gilt: () => ({ ab: abWert, bis: versionBis(abWert, altAb) }), knopf: 'Regel übernehmen', abbrechen: () => { regelZu(); $('#w_rneu').focus(); },
        uebernehmen: r => { const i = planRegeln.indexOf(alt); if (i < 0) planRegeln.push(r); else planRegeln[i] = { ...r, id: alt.id }; $('#werr').textContent = ''; regelZu(); regelnZeigen(); $('#w_rneu').focus(); } });
      $('#w_rneu').hidden = true; $('#w_rform').hidden = false;
      $('#rf input[name="r_tag"]').focus(); $('#rf').scrollIntoView({ block: 'nearest' });
    };
    $('#w_rneu').onclick = () => regelAuf();
    // Regeln, die mit der Version beginnen, wandern mit, wenn sich das Startdatum ändert
    $('#w_ab').onchange = () => {
      const neu = $('#w_ab').value; if (!neu) return;
      planRegeln.forEach(r => { if (r.gueltig_von === abWert) r.gueltig_von = neu; });
      const rv = $('#r_von'); if (rv?.value === abWert) rv.value = neu;
      abWert = neu; regelnZeigen(); if (rv) rv.dispatchEvent(new Event('change', { bubbles: true }));
    };
    regelnZeigen();
    const calc = () => {
      let tot = 0;
      wf.querySelectorAll('tbody tr').forEach(tr => {
        const g = c => tr.querySelector(c).value || null;
        const h = stunden({ von1: g('.v1'), bis1: g('.b1'), von2: g('.v2'), bis2: g('.b2') });
        tr.classList.toggle('off', !g('.v1'));
        tr.querySelector('.t').textContent = h > 0 ? hm(h) : (g('.v1') ? '?' : 'frei');
        tot += Math.max(0, h);
      });
      const diff = tot - sollWoche(p);
      $('#w_tot').innerHTML = `<b>${hm(tot)} h</b>${Math.abs(diff) >= 0.25 ? ` <span class="warn">${diff > 0 ? '+' : '−'}${hm(Math.abs(diff))} zum Soll</span>` : ' <span class="okc">✓</span>'}`;
    };
    wf.addEventListener('input', calc); calc();
    wf.onsubmit = async e => {
      e.preventDefault(); $('#werr').textContent = '';
      const ab = $('#w_ab').value;
      if ($('#rf')) { $('#werr').textContent = 'Die Regel ist noch offen. Bitte zuerst übernehmen oder abbrechen.'; return; }
      const rows = zeilen();
      const bad = rows.find(r => (r.von1 && r.bis1 <= r.von1) || (r.von2 && (r.von2 < r.bis1 || r.bis2 <= r.von2)));
      if (bad) { $('#werr').textContent = `${DAYS_L[bad.wochentag - 1]}: Die Zeiten passen nicht (Ende vor Beginn oder Blöcke überschneiden sich).`; return; }
      const gueltig = planRegeln.filter(giltNoch);
      if (gueltig.some(r => r.gueltig_bis && r.gueltig_bis < r.gueltig_von)) { $('#werr').textContent = 'Bei einer Regel liegt das Enddatum vor dem Startdatum. Bitte bearbeiten oder löschen.'; return; }
      if (ab !== altAb && versionen.includes(ab) && !confirm(`Für den ${fd(ab)} gibt es schon eine Version. Mitsamt ihren Regeln überschreiben?`)) return;
      const knopf = dlg.querySelector('[form="wf"]'); knopf.disabled = true;
      try {
        must(await sb.rpc('wochenplan_speichern', { p: id, ab, alt: altAb || null, tage: rows, regeln: gueltig }));
        wahl.ab = ab; dlg.close(); toast('Wochenplan gespeichert'); neuLaden();
      } catch (er) { knopf.disabled = false; $('#werr').textContent = fehler(er); }
    };
    dlg.showModal(); $('#w_ab').focus();
  };
  $('#w_neu').onclick = () => versionDialog();
  app.querySelectorAll('[data-editv]').forEach(b => b.onclick = () => versionDialog(b.dataset.editv));
  app.querySelectorAll('[data-rneu]').forEach(b => b.onclick = () => regelDialog(p, versionVon(b.dataset.rneu), neuLaden));
  app.querySelectorAll('[data-editr]').forEach(b => b.onclick = () => { const r = regeln.find(x => x.id === b.dataset.editr); regelDialog(p, versionVon(r.plan_ab), neuLaden, r); });
  document.querySelectorAll('[data-delr]').forEach(b => b.onclick = async () => {
    if (!confirm('Regel löschen? Sie gilt dann auch rückwirkend nicht mehr. Soll sie nur ab einem Datum aufhören, bearbeite sie und setze ein Enddatum.')) return;
    try { must(await sb.from('wochenplan_regeln').delete().eq('id', b.dataset.delr)); toast('Gelöscht'); neuLaden(); }
    catch (er) { toast(fehler(er)); }
  });
  document.querySelectorAll('[data-delv]').forEach(b => b.onclick = async () => {
    const n = regeln.filter(r => r.plan_ab === b.dataset.delv).length;
    if (!confirm(`Version ab ${fd(b.dataset.delv)} löschen?${n ? ` ${n === 1 ? 'Ihre Regel wird' : `Ihre ${n} Regeln werden`} ebenfalls gelöscht.` : ''}`)) return;
    try { must(await sb.rpc('wochenplan_loeschen', { p: id, ab: b.dataset.delv })); toast('Gelöscht'); neuLaden(); }
    catch (er) { toast(fehler(er)); }
  });
}

/* ---------- Los ---------- */
let gestartet = false;
sb.auth.onAuthStateChange((ev, session) => {
  if (ev === 'INITIAL_SESSION' || ev === 'SIGNED_IN' || ev === 'SIGNED_OUT') {
    if (ev === 'SIGNED_IN' && gestartet && me) return; // Token-Erneuerung o. ä.
    gestartet = true;
    setTimeout(() => start(session), 0);
  }
});
