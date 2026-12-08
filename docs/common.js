/* Gemeinsame Hilfen für Formular und HR-Seite */
const CFG = window.APP_CONFIG || {};
const DEMO = !CFG.apiUrl;
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ds = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parseD = s => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const fd = s => { if (!s) return '–'; const [y, m, d] = String(s).slice(0, 10).split('-'); return d + '.' + m + '.' + y; };
// Gesprächstermin: Notion liefert «2027-01-15T14:00:00.000+01:00», das Formular «2027-01-15T14:00»
const fdt = s => { if (!s) return '–'; const [dp, tp] = String(s).split('T'); return WD[parseD(dp).getDay()] + ', ' + fd(dp) + (tp ? ', ' + tp.slice(0, 5) + ' Uhr' : ''); };
const fts = iso => { if (!iso) return '–'; const d = new Date(iso); return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear() + ', ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ' Uhr'; };
const first = n => String(n || '').trim().split(/\s+/)[0];
let toastT;
function toast(t) { let el = $('.toast'); if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.append(el); } el.textContent = t; clearTimeout(toastT); toastT = setTimeout(() => el.remove(), 3600); }
async function copy(text, msg) { try { await navigator.clipboard.writeText(text); toast(msg || 'Kopiert'); } catch { prompt('Bitte kopieren:', text); } }

let F = null;
async function loadFragen() { if (!F) { const r = await fetch('fragen.json', { cache: 'no-cache' }); F = await r.json(); } return F; }
const modsFor = area => F.MODULES.filter(m => m.mod === 'core' || (m.mod === 'ws' && (area === 'ws' || area === 'both')) || (m.mod === 'shop' && (area === 'shop' || area === 'both')));
const critFor = area => modsFor(area).flatMap(m => m.crit);
const applies = (lv, level) => lv === 'alle' || (lv === 'fk' && level !== 'jun') || (lv === 'sr' && level === 'sr') || (lv === 'fksr' && level !== 'jun');

async function api(method, path, body, auth) {
  if (DEMO) return Demo.handle(method, path, body, auth);
  let res;
  try {
    res = await fetch(CFG.apiUrl.replace(/\/+$/, '') + path, {
      method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(auth ? { Authorization: 'Bearer ' + auth } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw Object.assign(new Error('Keine Verbindung zum Server. Bitte prüfen Sie die Internetverbindung und versuchen Sie es nochmals.'), { status: 0 }); }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(j.error || 'Fehler ' + res.status), { status: res.status });
  return j;
}

/* ---------- Demo-Modus: alles bleibt in diesem Browser ---------- */
const Demo = {
  key: 'fg-demo-db',
  db() {
    let d = JSON.parse(localStorage.getItem(this.key) || 'null');
    if (!d) {
      d = { reviews: [] };
      d.reviews.push(this.mk({ emp: 'Luca Meier', mgr: 'Anna Brunner', hr: 'Sandra Keller', period: '1. Halbjahr 2027', area: 'ws', level: 'fk', due: ds(new Date(Date.now() + 9 * 864e5)), meeting: ds(new Date(Date.now() + 14 * 864e5)) + 'T14:00' }));
      d.reviews.push(this.mk({ emp: 'Nina Graf', mgr: 'Anna Brunner', hr: 'Sandra Keller', period: '1. Halbjahr 2027', area: 'shop', level: 'jun', due: ds(new Date(Date.now() + 9 * 864e5)), meeting: ds(new Date(Date.now() + 15 * 864e5)) + 'T09:30' }));
      this.save(d);
    }
    return d;
  },
  save(d) { localStorage.setItem(this.key, JSON.stringify(d)); },
  mk(r) { const id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/-/g, '').slice(0, 32).padEnd(32, '0'); return { id, url: '#', title: r.emp + ' – ' + r.period, ...r, status: 'Formulare offen', sub: { ma: null, vg: null }, answers: { ma: null, vg: null }, created: new Date().toISOString() }; },
  link(r, role) { return location.href.replace(/[^/]*([?#].*)?$/, '') + `index.html?g=${r.id}&r=${role}&t=demo`; },
  pub(r) { const { answers, ...x } = r; return { ...x, links: { ma: this.link(r, 'ma'), vg: this.link(r, 'vg') } }; },
  async handle(method, path, body, auth) {
    await new Promise(r => setTimeout(r, 250));
    const d = this.db(); const err = (s, m) => { throw Object.assign(new Error(m), { status: s }); };
    const url = new URL(path, 'http://x'); const p = url.pathname;
    if (p.startsWith('/api/hr/') && !auth) err(401, 'Das Passwort ist falsch.');
    const find = id => d.reviews.find(r => r.id === id) || err(404, 'Dieses Gespräch gibt es nicht mehr.');
    if (p === '/api/hr/login') return { ok: true };
    if (p === '/api/hr/list') return { reviews: d.reviews.map(r => this.pub(r)) };
    if (p === '/api/hr/create') { const r = this.mk(body); d.reviews.unshift(r); this.save(d); return { review: this.pub(r) }; }
    if (p === '/api/hr/reopen') { const r = find(body.g); r.sub[body.r] = null; r.status = 'Formulare offen'; this.save(d); return { ok: true }; }
    if (p === '/api/hr/rebuild') return { ok: true };
    if (p === '/api/form') {
      const q = method === 'GET' ? Object.fromEntries(url.searchParams) : body;
      const r = find(q.g); const role = q.r; if (!['ma', 'vg'].includes(role)) err(400, 'Dieser Link ist unvollständig.');
      const info = { role, emp: r.emp, mgr: r.mgr, hr: r.hr, period: r.period, area: r.area, level: r.level, due: r.due, meeting: r.meeting, state: r.status === 'Abgeschlossen' ? 'closed' : r.sub[role] ? 'submitted' : 'open', submitted: r.sub[role] };
      if (method === 'GET') return { ...info, answers: r.answers[role] };
      if (info.state !== 'open') err(409, 'Dieses Formular wurde bereits abgegeben. Für Änderungen wenden Sie sich bitte an HR.');
      const now = new Date().toISOString(); r.answers[role] = body.answers; r.sub[role] = now;
      if (r.sub.ma && r.sub.vg) r.status = 'Bereit fürs Gespräch';
      this.save(d); return { ok: true, submitted: now, answers: body.answers };
    }
    err(404, 'Nicht gefunden');
  },
};

function demoBanner(text) { if (!DEMO) return; const b = document.createElement('div'); b.className = 'demo'; b.innerHTML = text; document.body.prepend(b); }
