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
  if (/nicht freigeschaltet|Database error saving new user/i.test(m)) return 'Diese E-Mail-Adresse ist für das Personalportal nicht freigeschaltet. Wende dich an HR.';
  if (/rate limit|security purposes/i.test(m)) return 'Zu viele Versuche. Bitte warte kurz und versuche es dann nochmals.';
  if (/expired|invalid/i.test(m) && /token|otp/i.test(m)) return 'Der Code ist abgelaufen oder falsch. Fordere einen neuen an.';
  if (/personen_email_key|duplicate key.*email/i.test(m)) return 'Diese E-Mail-Adresse ist bereits erfasst.';
  if (/check constraint/i.test(m)) return 'Bitte prüfe die Eingaben (z. B. Zeiten, Pensum oder Daten).';
  if (/row-level security/i.test(m)) return 'Dafür fehlt dir die Berechtigung.';
  return m || 'Unbekannter Fehler';
}
const must = ({ data, error }) => { if (error) throw error; return data; };

/* ---------- Zustand ---------- */
let me = null, EIN = null;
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
// Ferienanspruch im Jahr, anteilig bei Ein-/Austritt, auf halbe Tage gerundet
function ferienAnspruch(p, jahr) {
  const basis = p.ferien_anspruch != null ? Number(p.ferien_anspruch) : Number(EIN.ferientage_vollzeit) * p.pensum / 100;
  const start = new Date(jahr, 0, 1), ende = new Date(jahr, 11, 31);
  const von = p.eintritt && pd(p.eintritt) > start ? pd(p.eintritt) : start;
  const bis = p.austritt && pd(p.austritt) < ende ? pd(p.austritt) : ende;
  if (bis < von) return 0;
  const tage = Math.round((bis - von) / 864e5) + 1, jt = Math.round((ende - start) / 864e5) + 1;
  return Math.round(basis * tage / jt * 2) / 2;
}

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
    const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true } });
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
  if (!session) { me = null; return loginView(); }
  try {
    me = must(await sb.from('personen').select('*').eq('user_id', session.user.id).maybeSingle());
    EIN = must(await sb.from('einstellungen').select('*').eq('id', 1).single());
  } catch (e) { app.innerHTML = `<div class="note bad">${esc(fehler(e))}</div>`; return; }
  if (!me) { await sb.auth.signOut(); return loginView('Dein Login ist keiner Person zugeordnet. Wende dich an HR.'); }
  $('#who').textContent = name(me);
  $('#logout').hidden = false;
  const nav = $('#nav'); nav.hidden = false;
  nav.innerHTML = `<a href="#/">Übersicht</a>${isChef() ? '<a href="#/team">Team</a>' : ''}${isAdmin() ? '<a href="#/admin">Admin</a>' : ''}`;
  route();
}
$('#logout').onclick = async () => { await sb.auth.signOut(); location.hash = ''; };

async function route() {
  if (!me) return;
  const h = location.hash.replace(/^#/, '') || '/';
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', h === a.getAttribute('href').slice(1) || (h.startsWith('/person') && a.getAttribute('href') === (isAdmin() ? '#/admin' : '#/team'))));
  app.innerHTML = '<p class="small">Wird geladen …</p>';
  try {
    if (h === '/team' && isChef()) return await teamView();
    if (h === '/admin' && isAdmin()) return await adminView();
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
  const [wm, chef, fei] = await Promise.all([
    sb.from('wochenmuster').select('*').eq('person_id', me.id).then(must),
    me.vorgesetzt_id ? sb.from('personen').select('vorname,nachname,email').eq('id', me.vorgesetzt_id).maybeSingle().then(must) : null,
    sb.rpc('feiertage', { j: jahr }).then(must),
  ]);
  const akt = musterAm(wm);
  const ist = akt ? akt.tage.reduce((a, r) => a + stunden(r), 0) : 0;
  const kommende = fei.filter(f => f.datum >= today());
  app.innerHTML = `<h1>Hallo ${esc(me.vorname)}</h1><p class="sub">${esc(ROLLEN[me.rolle])} · Pensum ${n1(me.pensum)} %${chef ? ' · vorgesetzt: ' + esc(name(chef)) : ''}</p>
   <div class="stats">
    <div class="stat"><small>Ferienanspruch ${jahr}</small><b>${n1(ferienAnspruch(me, jahr))} Tage</b></div>
    <div class="stat"><small>Soll pro Woche</small><b>${hm(sollWoche(me))} h</b></div>
    <div class="stat"><small>Geplant pro Woche</small><b>${akt ? hm(ist) + ' h' : '–'}</b></div>
   </div>
   <p class="small">Ferienanträge und Zeiterfassung folgen in einer nächsten Version.</p>
   <h2>Dein Wochenplan</h2>${akt ? planTabelle(akt) : '<div class="empty">Für dich ist noch kein Wochenplan hinterlegt.</div>'}
   <h2>Feiertage ${jahr} (Thurgau)</h2>
   ${kommende.length ? `<table class="tbl">${kommende.map(f => `<tr><td class="nowrap">${fd(f.datum)}</td><td>${esc(f.name)}</td></tr>`).join('')}</table>` : `<p class="small">Keine weiteren Feiertage in diesem Jahr.</p>`}`;
}
function planTabelle(akt) {
  return `<p class="small">Gültig ab ${fd(akt.ab)}</p><table class="tbl"><thead><tr><th>Tag</th><th>Zeiten</th><th class="num">Stunden</th></tr></thead><tbody>
   ${akt.tage.map((r, i) => `<tr><td>${DAYS_L[i]}</td><td>${r?.von1 ? esc(r.von1.slice(0, 5) + '–' + r.bis1.slice(0, 5)) + (r.von2 ? ' · ' + esc(r.von2.slice(0, 5) + '–' + r.bis2.slice(0, 5)) : '') : '<span class="small">frei</span>'}</td><td class="num">${r?.von1 ? hm(stunden(r)) : ''}</td></tr>`).join('')}
   </tbody></table>`;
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
  app.innerHTML = `<h1>Dein Team</h1><p class="sub">Personen, für die du als vorgesetzte Person eingetragen bist. Klicke auf eine Person, um ihren Wochenplan anzupassen.</p>${listeHTML(rows, false)}`;
  rowLinks();
}

async function adminView() {
  const rows = await personenListe(false);
  app.innerHTML = `<h1>Admin</h1><p class="sub">Personen verwalten. Nur erfasste Personen können sich anmelden.</p>
   <div class="btns"><a class="btn" href="#/admin/neu">Person hinzufügen</a></div><br>${listeHTML(rows, true)}
   <h2>Einstellungen</h2>
   <form id="ef" class="form"><div class="fgrid">
    <div class="field"><label for="e_vz">Wochenstunden bei 100 %</label><input type="number" id="e_vz" step="0.5" min="1" max="60" value="${esc(EIN.vollzeit_stunden)}" required></div>
    <div class="field"><label for="e_ft">Ferientage pro Jahr bei 100 %</label><input type="number" id="e_ft" step="0.5" min="0" max="60" value="${esc(EIN.ferientage_vollzeit)}" required></div>
   </div><button class="btn ghost" type="submit">Einstellungen speichern</button><div class="err" id="eerr" role="alert"></div></form>`;
  rowLinks();
  $('#ef').onsubmit = async e => {
    e.preventDefault();
    try { EIN = must(await sb.from('einstellungen').update({ vollzeit_stunden: +$('#e_vz').value, ferientage_vollzeit: +$('#e_ft').value }).eq('id', 1).select().single()); toast('Gespeichert'); adminView(); }
    catch (er) { $('#eerr').textContent = fehler(er); }
  };
}

/* ---------- Person bearbeiten + Wochenmuster ---------- */
async function personView(id) {
  const p = id ? must(await sb.from('personen').select('*').eq('id', id).single()) : { vorname: '', nachname: '', email: '', rolle: 'mitarbeitend', pensum: 100 };
  const chefs = isAdmin() ? must(await sb.from('personen').select('id,vorname,nachname,rolle').in('rolle', ['vorgesetzt', 'admin']).order('nachname')) : [];
  const wm = id ? must(await sb.from('wochenmuster').select('*').eq('person_id', id)) : [];
  const versionen = [...new Set(wm.map(r => r.gueltig_ab))].sort().reverse();
  const akt = musterAm(wm), back = isAdmin() ? '#/admin' : '#/team';
  const ro = !isAdmin() ? 'disabled' : '';

  app.innerHTML = `<p><a href="${back}" class="small">← zurück</a></p><h1>${id ? esc(name(p)) : 'Neue Person'}</h1>
   ${id && !p.user_id ? '<p class="sub">Hat sich noch nie angemeldet. Sie kann sich mit ihrer E-Mail-Adresse unter dieser Seite anmelden.</p>' : '<p class="sub"></p>'}
   <form id="pf" class="form">
    <div class="fgrid">
     <div class="field"><label for="p_vn">Vorname</label><input type="text" id="p_vn" value="${esc(p.vorname)}" required ${ro}></div>
     <div class="field"><label for="p_nn">Nachname</label><input type="text" id="p_nn" value="${esc(p.nachname)}" required ${ro}></div>
     <div class="field"><label for="p_em">E-Mail-Adresse (für die Anmeldung)</label><input type="email" id="p_em" value="${esc(p.email)}" required ${ro}></div>
     <div class="field"><label for="p_ro">Rolle</label><select id="p_ro" ${ro}>${Object.entries(ROLLEN).map(([k, v]) => `<option value="${k}" ${p.rolle === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
     <div class="field"><label for="p_vg">Vorgesetzte Person (genehmigt Ferien)</label><select id="p_vg" ${ro}><option value="">– keine –</option>${chefs.filter(c => c.id !== id).map(c => `<option value="${c.id}" ${p.vorgesetzt_id === c.id ? 'selected' : ''}>${esc(name(c))}</option>`).join('')}${!isAdmin() && p.vorgesetzt_id ? `<option selected>${esc(name(me))}</option>` : ''}</select></div>
     <div class="field"><label for="p_pe">Pensum in %</label><input type="number" id="p_pe" min="1" max="100" step="5" value="${esc(p.pensum)}" required ${ro}></div>
     <div class="field"><label for="p_ei">Eintritt</label><input type="date" id="p_ei" value="${esc(p.eintritt || '')}" ${ro}></div>
     <div class="field"><label for="p_au">Austritt</label><input type="date" id="p_au" value="${esc(p.austritt || '')}" ${ro}></div>
     <div class="field"><label for="p_fa">Ferientage pro Jahr (leer = ${n1(Number(EIN.ferientage_vollzeit))} × Pensum)</label><input type="number" id="p_fa" min="0" max="60" step="0.5" value="${esc(p.ferien_anspruch ?? '')}" ${ro}></div>
    </div>
    ${isAdmin() ? `<div class="btns"><button class="btn" type="submit">${id ? 'Speichern' : 'Person anlegen'}</button>${id && p.user_id !== me.user_id ? '<button class="btn ghost" type="button" id="del">Person löschen</button>' : ''}</div>` : ''}
    <div class="err" id="perr" role="alert"></div>
   </form>
   ${id ? `<h2>Wochenplan</h2>
    <p class="small">Soll bei ${n1(p.pensum)} %: <b>${hm(sollWoche(p))} h</b> pro Woche. Ein Tag ohne Zeiten ist frei. Für eine Änderung eine neue Version mit Startdatum erfassen, damit vergangene Wochen unverändert bleiben.</p>
    ${akt ? planTabelle(akt) : '<div class="empty">Noch kein Wochenplan.</div>'}
    <h3 style="margin-top:24px">Neue Version erfassen</h3>
    <form id="wf"><div class="field" style="max-width:240px"><label for="w_ab">Gültig ab</label><input type="date" id="w_ab" value="${today()}" required></div>
     <table class="wm"><thead><tr><th>Tag</th><th>Von</th><th>Bis</th><th class="opt">Von</th><th class="opt">Bis</th><th class="num">Std.</th></tr></thead><tbody>
     ${DAYS.map((d, i) => { const r = akt?.tage[i]; return `<tr data-d="${i + 1}"><td class="d">${d}</td>
       <td><input type="time" class="v1" value="${esc(r?.von1?.slice(0, 5) || '')}" aria-label="${DAYS_L[i]} von"></td><td><input type="time" class="b1" value="${esc(r?.bis1?.slice(0, 5) || '')}" aria-label="${DAYS_L[i]} bis"></td>
       <td class="opt"><input type="time" class="v2" value="${esc(r?.von2?.slice(0, 5) || '')}" aria-label="${DAYS_L[i]} von (2. Block)"></td><td class="opt"><input type="time" class="b2" value="${esc(r?.bis2?.slice(0, 5) || '')}" aria-label="${DAYS_L[i]} bis (2. Block)"></td>
       <td class="num t"></td></tr>`; }).join('')}
     </tbody><tfoot><tr><td></td><td colspan="4" class="small">Total pro Woche</td><td class="num t" id="w_tot"></td></tr></tfoot></table>
     <p class="small">Zweiter Block z. B. für den Nachmittag nach der Mittagspause. Am Handy quer halten, um ihn zu sehen.</p>
     <div class="btns"><button class="btn" type="submit">Version speichern</button></div><div class="err" id="werr" role="alert"></div></form>
    ${versionen.length ? `<h3 style="margin-top:24px">Alle Versionen</h3><table class="tbl">${versionen.map(v => { const tot = wm.filter(r => r.gueltig_ab === v).reduce((a, r) => a + stunden(r), 0);
      return `<tr><td>ab ${fd(v)}${akt?.ab === v ? ' <span class="chip ok">aktuell</span>' : v > today() ? ' <span class="chip">geplant</span>' : ''}</td><td class="num">${hm(tot)} h</td><td class="num"><button class="btn ghost sm" data-delv="${v}">Löschen</button></td></tr>`; }).join('')}</table>` : ''}` : ''}`;

  if (isAdmin()) {
    $('#pf').onsubmit = async e => {
      e.preventDefault(); $('#perr').textContent = '';
      const rec = { vorname: $('#p_vn').value.trim(), nachname: $('#p_nn').value.trim(), email: $('#p_em').value.trim().toLowerCase(), rolle: $('#p_ro').value,
        vorgesetzt_id: $('#p_vg').value || null, pensum: +$('#p_pe').value, eintritt: $('#p_ei').value || null, austritt: $('#p_au').value || null,
        ferien_anspruch: $('#p_fa').value === '' ? null : +$('#p_fa').value };
      try {
        const saved = must(id ? await sb.from('personen').update(rec).eq('id', id).select().single() : await sb.from('personen').insert(rec).select().single());
        if (saved.id === me.id) me = saved;
        toast('Gespeichert'); id ? personView(id) : location.hash = '#/person/' + saved.id;
      } catch (er) { $('#perr').textContent = fehler(er); }
    };
    const del = $('#del');
    if (del) del.onclick = async () => {
      if (!confirm(`${name(p)} wirklich löschen? Wochenplan und alle weiteren Daten dieser Person werden ebenfalls gelöscht. Das kann nicht rückgängig gemacht werden.`)) return;
      try { must(await sb.from('personen').delete().eq('id', id)); toast('Gelöscht'); location.hash = '#/admin'; } catch (er) { $('#perr').textContent = fehler(er); }
    };
  }
  if (!id) return;

  const wf = $('#wf');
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
    const rows = [...wf.querySelectorAll('tbody tr')].map(tr => {
      const g = c => tr.querySelector(c).value || null;
      const r = { person_id: id, gueltig_ab: ab, wochentag: +tr.dataset.d, von1: g('.v1'), bis1: g('.b1'), von2: g('.v2'), bis2: g('.b2') };
      if (!r.von1 || !r.bis1) { r.von1 = r.bis1 = r.von2 = r.bis2 = null; }
      if (!r.von2 || !r.bis2) { r.von2 = r.bis2 = null; }
      return r;
    });
    const bad = rows.find(r => (r.von1 && r.bis1 <= r.von1) || (r.von2 && (r.von2 < r.bis1 || r.bis2 <= r.von2)));
    if (bad) { $('#werr').textContent = `${DAYS_L[bad.wochentag - 1]}: Die Zeiten passen nicht (Ende vor Beginn oder Blöcke überschneiden sich).`; return; }
    if (versionen.includes(ab) && !confirm(`Für den ${fd(ab)} gibt es schon eine Version. Überschreiben?`)) return;
    try {
      must(await sb.from('wochenmuster').delete().eq('person_id', id).eq('gueltig_ab', ab));
      must(await sb.from('wochenmuster').insert(rows));
      toast('Wochenplan gespeichert'); personView(id);
    } catch (er) { $('#werr').textContent = fehler(er); }
  };
  document.querySelectorAll('[data-delv]').forEach(b => b.onclick = async () => {
    if (!confirm(`Version ab ${fd(b.dataset.delv)} löschen?`)) return;
    try { must(await sb.from('wochenmuster').delete().eq('person_id', id).eq('gueltig_ab', b.dataset.delv)); toast('Gelöscht'); personView(id); }
    catch (er) { $('#werr').textContent = fehler(er); }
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
