/* ==========================================================================
   Feedbackgespräche – Cloudflare Worker
   Nimmt die Formulare entgegen und schreibt sie in die Notion-Datenbank
   «Feedbackgespräche». Bedient ausserdem die HR-Seite (mit Passwort).

   Secrets (in Cloudflare unter Settings → Variables and Secrets, Typ «Secret»):
     NOTION_TOKEN   Schlüssel der internen Notion-Integration (ntn_…)
     HR_PASSWORD    Passwort für die HR-Seite
     LINK_SECRET    langer Zufallswert, sichert die persönlichen Links
   ========================================================================== */

const NOTION_DB = '43084b8ef89f817cae43ea9496c9389f';
const APP_URL = 'https://mareitz.github.io/hr-portal/';
const ALLOWED_ORIGINS = ['https://mareitz.github.io', 'http://localhost:8765', 'http://127.0.0.1:8765'];

const NOTION_VERSION = '2022-06-28';
const STATUS_OPEN = 'Formulare offen', STATUS_READY = 'Bereit fürs Gespräch', STATUS_DONE = 'Abgeschlossen';
const H_START = 'Gegenüberstellung', H_END = 'Abschluss';
const ROLES = { ma: 'MA', vg: 'VG' };

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const sleep = ms => new Promise(r => setTimeout(r, ms));

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      for (const k of ['NOTION_TOKEN', 'HR_PASSWORD', 'LINK_SECRET'])
        if (!env[k]) throw new HttpError(500, `Der Worker ist noch nicht fertig eingerichtet: Secret ${k} fehlt.`);
      const url = new URL(req.url);
      const path = url.pathname.replace(/\/+$/, '');
      const body = req.method === 'POST' ? await req.json().catch(() => { throw new HttpError(400, 'Ungültige Anfrage'); }) : null;
      let out;
      if (path === '' ) out = { ok: true, service: 'Feedbackgespräche' };
      else if (path === '/api/form' && req.method === 'GET') out = await formGet(env, Object.fromEntries(url.searchParams));
      else if (path === '/api/form' && req.method === 'POST') out = await formPost(env, body);
      else if (path.startsWith('/api/hr/')) {
        await checkHR(req, env);
        const a = path.slice(8);
        if (a === 'login') out = { ok: true };
        else if (a === 'list' && req.method === 'GET') out = await hrList(env);
        else if (a === 'create' && req.method === 'POST') out = await hrCreate(env, body);
        else if (a === 'reopen' && req.method === 'POST') out = await hrReopen(env, body);
        else if (a === 'rebuild' && req.method === 'POST') out = await hrRebuild(env, body);
        else throw new HttpError(404, 'Nicht gefunden');
      } else throw new HttpError(404, 'Nicht gefunden');
      return json(out, 200, cors);
    } catch (e) {
      if (!e.status) console.error(e);
      return json({ error: e.status ? e.message : 'Interner Fehler: ' + (e.message || e) }, e.status || 500, cors);
    }
  },
};

const json = (obj, status, headers) => new Response(JSON.stringify(obj), { status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

/* ---------- Sicherheit ---------- */
async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const normId = s => { const id = String(s || '').replace(/-/g, '').toLowerCase(); return /^[0-9a-f]{32}$/.test(id) ? id : null; };
const linkToken = async (env, id, role) => (await hmac(env.LINK_SECRET, `link|${id}|${role}`)).slice(0, 24);
const linkFor = async (env, id, role) => `${APP_URL}?g=${id}&r=${role}&t=${await linkToken(env, id, role)}`;

async function checkHR(req, env) {
  const h = req.headers.get('Authorization') || '';
  const pw = h.startsWith('Bearer ') ? h.slice(7) : '';
  const [a, b] = await Promise.all([hmac(env.LINK_SECRET, 'pw|' + pw), hmac(env.LINK_SECRET, 'pw|' + env.HR_PASSWORD)]);
  if (!pw || a !== b) { await sleep(800); throw new HttpError(401, 'Das Passwort ist falsch.'); }
}

/* ---------- Notion ---------- */
async function notion(env, method, path, body) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch('https://api.notion.com/v1/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + env.NOTION_TOKEN, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if ((res.status === 429 || res.status >= 500) && attempt < 2) { await sleep(800 * (attempt + 1)); continue; }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) throw new HttpError(502, 'Notion lehnt den Schlüssel ab. Bitte NOTION_TOKEN im Worker prüfen.');
      if (res.status === 404) throw new HttpError(404, 'Nicht gefunden. Ist die Datenbank «Feedbackgespräche» in Notion für die Integration freigegeben?');
      throw new HttpError(502, 'Notion: ' + (j.message || res.status));
    }
    return j;
  }
}
async function listChildren(env, id) {
  const all = []; let cursor;
  do {
    const j = await notion(env, 'GET', `blocks/${id}/children?page_size=100` + (cursor ? `&start_cursor=${cursor}` : ''));
    all.push(...j.results); cursor = j.has_more ? j.next_cursor : null;
  } while (cursor);
  return all;
}
const plain = rt => (rt || []).map(t => t.plain_text ?? t.text?.content ?? '').join('');
const chunk = (s, n) => { const out = []; for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n)); return out; };
const T = (s, o = {}) => chunk(String(s ?? ''), 1900).map(c => ({ type: 'text', text: { content: c }, annotations: { bold: !!o.b, italic: !!o.i, color: o.color || 'default' } }));
const P = rich => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: rich } });
const H = (n, s) => ({ object: 'block', type: 'heading_' + n, ['heading_' + n]: { rich_text: T(s) } });
const DIV = () => ({ object: 'block', type: 'divider', divider: {} });
const CALLOUT = (rich, emoji, color) => ({ object: 'block', type: 'callout', callout: { rich_text: rich, icon: { type: 'emoji', emoji }, color: color || 'gray_background' } });
const TABLE = rows => ({ object: 'block', type: 'table', table: { table_width: rows[0].length, has_column_header: true, has_row_header: false,
  children: rows.map(cells => ({ object: 'block', type: 'table_row', table_row: { cells: cells.map(c => Array.isArray(c) ? c : T(c)) } })) } });

/* ---------- Fragen (eine Quelle: docs/fragen.json) ---------- */
let FR = null, FRt = 0;
async function fragen() {
  if (FR && Date.now() - FRt < 300000) return FR;
  const r = await fetch(APP_URL + 'fragen.json', { cf: { cacheTtl: 300 } });
  if (!r.ok) throw new HttpError(502, 'Die Fragen konnten nicht geladen werden.');
  FR = await r.json(); FRt = Date.now(); return FR;
}
const modsFor = (F, area) => F.MODULES.filter(m => m.mod === 'core' || (m.mod === 'ws' && (area === 'ws' || area === 'both')) || (m.mod === 'shop' && (area === 'shop' || area === 'both')));
const critFor = (F, area) => modsFor(F, area).flatMap(m => m.crit);
const keyOf = (map, label) => Object.keys(map).find(k => map[k] === label) || null;

/* ---------- Gespräch lesen ---------- */
const sel = p => p?.select?.name || '';
const dateOf = p => p?.date?.start || null;
function review(page, F) {
  const p = page.properties;
  return {
    id: normId(page.id), url: page.url,
    title: plain(p['Gespräch']?.title), emp: plain(p['Mitarbeiter/in']?.rich_text), mgr: plain(p['Vorgesetzte/r']?.rich_text),
    hr: plain(p['HR']?.rich_text), period: plain(p['Periode']?.rich_text),
    area: keyOf(F.AREAS, sel(p['Funktion'])), level: keyOf(F.LEVELS, sel(p['Erfahrungsstufe'])),
    due: dateOf(p['Abgabe bis']), meeting: dateOf(p['Gesprächstermin']),
    status: sel(p['Status']) || STATUS_OPEN,
    sub: { ma: dateOf(p['MA abgegeben']), vg: dateOf(p['VG abgegeben']) },
    created: page.created_time,
  };
}
async function getPage(env, id) {
  const page = await notion(env, 'GET', 'pages/' + id);
  if (page.archived || page.in_trash || normId(page.parent?.database_id) !== NOTION_DB) throw new HttpError(404, 'Dieses Gespräch gibt es nicht mehr.');
  return page;
}
async function readAnswers(env, page, role) {
  const prop = page.properties['Antworten ' + ROLES[role]];
  if (!prop) return null;
  let s;
  if ((prop.rich_text || []).length < 25) s = plain(prop.rich_text);
  else {
    const parts = []; let cursor;
    do {
      const j = await notion(env, 'GET', `pages/${page.id}/properties/${prop.id}` + (cursor ? `?start_cursor=${cursor}` : ''));
      for (const it of j.results || []) parts.push(it.rich_text?.plain_text || '');
      cursor = j.has_more ? j.next_cursor : null;
    } while (cursor);
    s = parts.join('');
  }
  if (!s) return null;
  try { return JSON.parse(s); } catch { return null; }
}
function answersProp(obj) {
  const parts = chunk(JSON.stringify(obj), 1900);
  if (parts.length > 100) throw new HttpError(413, 'Die Antworten sind zu lang. Bitte kürze die Bemerkungen.');
  return { rich_text: parts.map(c => ({ type: 'text', text: { content: c } })) };
}

/* ---------- Formular ---------- */
async function openByLink(env, q) {
  const id = normId(q.g), role = q.r;
  if (!id || !ROLES[role] || !q.t) throw new HttpError(400, 'Dieser Link ist unvollständig. Bitte verwende den Link aus deiner Einladung.');
  if (q.t !== await linkToken(env, id, role)) throw new HttpError(403, 'Dieser Link ist ungültig. Bitte verwende den Link aus deiner Einladung.');
  return { id, role, page: await getPage(env, id) };
}
function publicInfo(r, role) {
  return { role, emp: r.emp, mgr: r.mgr, hr: r.hr, period: r.period, area: r.area, level: r.level, due: r.due, meeting: r.meeting,
    state: r.status === STATUS_DONE ? 'closed' : r.sub[role] ? 'submitted' : 'open', submitted: r.sub[role] };
}
async function formGet(env, q) {
  const F = await fragen();
  const { role, page } = await openByLink(env, q);
  const r = review(page, F);
  return { ...publicInfo(r, role), answers: await readAnswers(env, page, role) };
}
function cleanAnswers(F, role, area, a) {
  if (!a || typeof a !== 'object') throw new HttpError(400, 'Ungültige Antworten');
  const s = v => String(v ?? '').slice(0, 4000).trim();
  const out = {}, miss = [];
  for (const c of critFor(F, area)) {
    const x = a[c.id] || {}; const r = Number.isInteger(x.r) && x.r >= 0 && x.r <= 5 ? x.r : null; const cm = s(x.c);
    if (r == null || (r !== 0 && !cm)) miss.push(c.id);
    out[c.id] = { r, c: r === 0 ? '' : cm };
  }
  if (role === 'ma') for (const p of F.PARTS) {
    for (const it of p.items) { const x = a[it.id] || {}; const r = Number.isInteger(x.r) && x.r >= 1 && x.r <= 5 ? x.r : null; const cm = s(x.c); if (r == null || !cm) miss.push(it.id); out[it.id] = { r, c: cm }; }
    for (const tx of p.texts) { const t = s((a[tx.id] || {}).t); if (!t) miss.push(tx.id); out[tx.id] = { t }; }
  }
  if (miss.length) throw new HttpError(400, miss.length === 1 ? 'Eine Angabe fehlt noch.' : `Es fehlen noch ${miss.length} Angaben.`);
  return out;
}
async function formPost(env, b) {
  const F = await fragen();
  const { id, role, page } = await openByLink(env, b || {});
  const r = review(page, F);
  if (r.status === STATUS_DONE) throw new HttpError(409, 'Das Gespräch ist bereits abgeschlossen.');
  if (r.sub[role]) throw new HttpError(409, 'Dieses Formular wurde bereits abgegeben. Für Änderungen melde dich bitte bei HR.');
  const answers = cleanAnswers(F, role, r.area, b.answers);
  const now = new Date().toISOString();
  const other = role === 'ma' ? 'vg' : 'ma';
  const props = { ['Antworten ' + ROLES[role]]: answersProp(answers), [ROLES[role] + ' abgegeben']: { date: { start: now } } };
  if (r.sub[other]) props['Status'] = { select: { name: STATUS_READY } };
  await notion(env, 'PATCH', 'pages/' + id, { properties: props });
  r.sub[role] = now;
  const both = { [role]: answers, [other]: r.sub[other] ? await readAnswers(env, page, other) : null };
  let warning = null;
  try { await rebuild(env, id, r, F, both.ma, both.vg); }
  catch (e) { console.error('rebuild', e); warning = 'Die Antworten sind gespeichert. Die Übersicht in Notion konnte nicht aktualisiert werden.'; }
  return { ok: true, submitted: now, answers, warning };
}

/* ---------- Notion-Seite aufbauen ---------- */
const fmtDT = iso => iso ? new Date(iso).toLocaleString('de-CH', { timeZone: 'Europe/Zurich', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
const rv = (ans, id) => { const r = ans?.[id]?.r; return r == null ? '–' : r === 0 ? 'n.b.' : String(r); };
// Gewichteter Durchschnitt: Summe(Bewertung × Faktor) / Summe(Faktoren), ohne n.b.
const wOf = c => c.w || 1;
function wavg(pairs) {
  const v = pairs.filter(([r]) => r >= 1 && r <= 5);
  const sw = v.reduce((a, [, w]) => a + w, 0);
  return sw ? (Math.round(v.reduce((a, [r, w]) => a + r * w, 0) / sw * 10) / 10).toFixed(1) : '–';
}
function avg(ans, crit) {
  if (!ans) return '–';
  return wavg(crit.map(c => [ans[c.id]?.r, wOf(c)]));
}
const finalNum = rt => { const t = (rt || []).map(x => x.text?.content ?? x.plain_text ?? '').join('').trim(); return /^[1-5]$/.test(t) ? +t : null; };

function initialBody(r) {
  return [
    H(1, H_START),
    P(T('Noch keine Formulare abgegeben. Sobald die Mitarbeiterin / der Mitarbeiter oder die/der Vorgesetzte das Formular abgibt, erscheinen die Antworten hier.', { i: true })),
    DIV(),
    H(1, H_END),
    H(2, 'Vereinbarungen bis zum nächsten Gespräch'),
    P(T('Wird im Gespräch gemeinsam ausgefüllt. Im nächsten Gespräch wird zuerst auf diese Vereinbarungen zurückgeschaut.', { i: true })),
    TABLE([['Ziel / Massnahme', 'Verantwortlich', 'Bis wann'], ['', '', ''], ['', '', ''], ['', '', '']]),
    H(2, 'Bemerkungen'),
    P(T('Mitarbeiter/in:', { b: true })), P([]),
    P(T('Vorgesetzte/r:', { b: true })), P([]),
    P(T('HR:', { b: true })), P([]),
    H(2, 'Unterschriften'),
    TABLE([['Rolle', 'Name', 'Datum', 'Unterschrift'], ['Mitarbeiter/in', r.emp, '', ''], ['Vorgesetzte/r', r.mgr, '', ''], ['HR', r.hr, '', '']]),
    P(T('Mit der Unterschrift bestätigt die Mitarbeiterin / der Mitarbeiter, dass das Gespräch stattgefunden hat und die finale Bewertung besprochen wurde. Abweichende Meinungen können unter «Bemerkungen» festgehalten werden.', { i: true })),
  ];
}

function comparison(r, F, ma, vg, finals) {
  const crit = critFor(F, r.area);
  const st = role => r.sub[role] ? 'abgegeben am ' + fmtDT(r.sub[role]) : 'noch offen';
  const out = [
    P([...T('Mitarbeiter/in: ', { b: true }), ...T(st('ma')), ...T('   ·   Vorgesetzte/r: ', { b: true }), ...T(st('vg'))]),
    P(T(`Funktion: ${F.AREAS[r.area] || '–'} · Erfahrungsstufe: ${F.LEVELS[r.level] || '–'}. Faktor = Gewicht im Durchschnitt (×1, ×2, ×3). MA = Selbsteinschätzung · VG = Einschätzung Vorgesetzte/r · Final = im Gespräch gemeinsam festgelegt (von HR eintragen). ⚠️ = Abweichung von 2 oder mehr Stufen. n.b. = nicht beurteilbar.`, { i: true })),
    H(2, 'Teil A – Persönliche Leistung'),
  ];
  for (const m of modsFor(F, r.area)) {
    out.push(H(3, m.title));
    out.push(TABLE([['Kriterium', 'Faktor', 'MA', 'VG', 'Final', 'Beispiele MA', 'Beispiele VG'],
      ...m.crit.map(c => {
        const a = ma?.[c.id]?.r, b = vg?.[c.id]?.r;
        const dev = a >= 1 && b >= 1 && Math.abs(a - b) >= 2;
        return [T((dev ? '⚠️ ' : '') + c.no + '. ' + c.t, { b: true }), '×' + wOf(c), rv(ma, c.id), rv(vg, c.id), finals[String(c.no)] || [], ma?.[c.id]?.c || '', vg?.[c.id]?.c || ''];
      })]));
  }
  out.push(H(3, 'A4 Gesamtbewertung persönliche Leistung'));
  const fin = crit.map(c => [finalNum(finals[String(c.no)]), wOf(c)]);
  const finAvg = fin.some(([r]) => r) ? wavg(fin) : null;
  out.push(TABLE([['', 'MA', 'VG', 'Final'], ['Gewichteter Durchschnitt aller beurteilten Kriterien (ohne n.b., auf eine Kommastelle gerundet)', avg(ma, crit), avg(vg, crit), finAvg ? T(finAvg, { b: true }) : (finals.avg || [])]]));
  out.push(P(T('Der Final-Durchschnitt wird beim Neuaufbau aus den Final-Werten berechnet. Für den Bonus zählt nur die Spalte «Final».', { i: true })));
  for (const p of F.PARTS) {
    out.push(H(2, p.title));
    if (!ma) { out.push(P(T('Wird von der Mitarbeiterin / dem Mitarbeiter ausgefüllt, noch nicht abgegeben.', { i: true }))); continue; }
    out.push(TABLE([['Aussage', '1–5', 'Bemerkungen'],
      ...p.items.map(it => [T(it.t, { b: !!it.key }), rv(ma, it.id), ma[it.id]?.c || '']),
      ...p.texts.map(tx => [T(tx.t, { b: true }), '', ma[tx.id]?.t || ''])]));
  }
  out.push(DIV());
  return out;
}

// Ersetzt den Bereich zwischen «Gegenüberstellung» und «Abschluss». Bereits eingetragene Final-Werte bleiben erhalten.
async function rebuild(env, id, r, F, ma, vg) {
  const blocks = await listChildren(env, id);
  const isH1 = (b, t) => b.type === 'heading_1' && plain(b.heading_1.rich_text).trim() === t;
  let iStart = blocks.findIndex(b => isH1(b, H_START));
  let anchor;
  if (iStart < 0) {
    const j = await notion(env, 'PATCH', `blocks/${id}/children`, { children: [H(1, H_START)] });
    anchor = j.results[0].id; iStart = blocks.length;
  } else anchor = blocks[iStart].id;
  let iEnd = blocks.findIndex((b, i) => i > iStart && isH1(b, H_END));
  if (iEnd < 0) iEnd = blocks.length;
  const range = blocks.slice(iStart + 1, iEnd);

  const finals = {};
  for (const b of range.filter(b => b.type === 'table' && b.has_children)) {
    const rows = await listChildren(env, b.id);
    const fi = (rows[0]?.table_row?.cells || []).findIndex(c => plain(c) === 'Final');
    if (fi < 0) continue;
    for (const row of rows.slice(1)) {
      const cells = row.table_row.cells, label = plain(cells[0]);
      const key = /Durchschnitt/.test(label) ? 'avg' : (label.match(/(\d+)\./) || [])[1];
      if (key && plain(cells[fi]).trim()) finals[key] = cells[fi].map(t => ({ type: 'text', text: { content: t.plain_text }, annotations: t.annotations }));
    }
  }
  for (let i = 0; i < range.length; i += 5)
    await Promise.all(range.slice(i, i + 5).map(b => notion(env, 'DELETE', 'blocks/' + b.id)));

  const content = comparison(r, F, ma, vg, finals);
  for (let i = 0; i < content.length; i += 90) {
    const j = await notion(env, 'PATCH', `blocks/${id}/children`, { children: content.slice(i, i + 90), after: anchor });
    anchor = j.results[j.results.length - 1].id;
  }
}

/* ---------- HR ---------- */
async function withLinks(env, r) { return { ...r, links: { ma: await linkFor(env, r.id, 'ma'), vg: await linkFor(env, r.id, 'vg') } }; }
async function hrList(env) {
  const F = await fragen();
  const j = await notion(env, 'POST', `databases/${NOTION_DB}/query`, { page_size: 100, sorts: [{ timestamp: 'created_time', direction: 'descending' }] });
  return { reviews: await Promise.all(j.results.map(p => withLinks(env, review(p, F)))) };
}
async function hrCreate(env, b) {
  const F = await fragen();
  const s = (v, n = 120) => String(v ?? '').trim().slice(0, n);
  const r = { emp: s(b.emp), mgr: s(b.mgr), hr: s(b.hr), period: s(b.period), area: b.area, level: b.level, due: s(b.due, 10), meeting: s(b.meeting, 16) };
  if (!r.emp || !r.mgr || !r.hr || !r.period) throw new HttpError(400, 'Bitte alle Namen und die Periode ausfüllen.');
  if (!F.AREAS[r.area] || !F.LEVELS[r.level]) throw new HttpError(400, 'Bitte Funktion und Erfahrungsstufe wählen.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.due)) throw new HttpError(400, 'Bitte das Abgabedatum angeben.');
  if (r.meeting && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(r.meeting)) throw new HttpError(400, 'Der Gesprächstermin ist ungültig.');
  const props = {
    'Gespräch': { title: T(`${r.emp} – ${r.period}`) },
    'Mitarbeiter/in': { rich_text: T(r.emp) }, 'Vorgesetzte/r': { rich_text: T(r.mgr) }, 'HR': { rich_text: T(r.hr) }, 'Periode': { rich_text: T(r.period) },
    'Funktion': { select: { name: F.AREAS[r.area] } }, 'Erfahrungsstufe': { select: { name: F.LEVELS[r.level] } },
    'Abgabe bis': { date: { start: r.due } }, 'Status': { select: { name: STATUS_OPEN } },
  };
  if (r.meeting) props['Gesprächstermin'] = { date: { start: r.meeting + ':00', time_zone: 'Europe/Zurich' } };
  const page = await notion(env, 'POST', 'pages', { parent: { database_id: NOTION_DB }, icon: { type: 'emoji', emoji: '🚲' }, properties: props, children: initialBody(r) });
  return { review: await withLinks(env, review(page, F)) };
}
async function hrReopen(env, b) {
  const F = await fragen();
  const id = normId(b?.g), role = b?.r;
  if (!id || !ROLES[role]) throw new HttpError(400, 'Ungültige Anfrage');
  const r = review(await getPage(env, id), F);
  if (r.status === STATUS_DONE) throw new HttpError(409, 'Das Gespräch ist abgeschlossen. Setz zuerst in Notion den Status zurück.');
  await notion(env, 'PATCH', 'pages/' + id, { properties: { [ROLES[role] + ' abgegeben']: { date: null }, 'Status': { select: { name: STATUS_OPEN } } } });
  return { ok: true };
}
async function hrRebuild(env, b) {
  const F = await fragen();
  const id = normId(b?.g);
  if (!id) throw new HttpError(400, 'Ungültige Anfrage');
  const page = await getPage(env, id);
  const r = review(page, F);
  const ma = r.sub.ma ? await readAnswers(env, page, 'ma') : null;
  const vg = r.sub.vg ? await readAnswers(env, page, 'vg') : null;
  await rebuild(env, id, r, F, ma, vg);
  return { ok: true };
}
