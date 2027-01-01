// Private admin panel at /login: sign-in, form inbox and read-only Stripe views.
// The accounts are Cloudflare secrets, never in this repo (it is public). Each one is "Name:password":
//   ADMIN_LOGIN_1, ADMIN_LOGIN_2
// Form messages, sessions and the sign-in log live in one SQLite-backed Durable Object (AdminStore).
import { DurableObject } from 'cloudflare:workers';

const COOKIE = '__Host-bj_admin';
const MIN = 60e3, HOUR = 60 * MIN;
const SESSION_MS = 12 * HOUR;
const IP_TRIES = 5, IP_WINDOW = 15 * MIN;       // wrong tries from one connection
const USER_TRIES = 20, USER_WINDOW = HOUR;      // wrong tries on one account, from anywhere
const FORMS_PER_HOUR = 20, MAX_FORMS = 20000;

const enc = new TextEncoder();
const sha = s => crypto.subtle.digest('SHA-256', enc.encode(s));
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const same = async (a, b) => crypto.subtle.timingSafeEqual(await sha(a), await sha(b));

function accounts(env) {
  const out = new Map();
  for (const v of [env.ADMIN_LOGIN_1, env.ADMIN_LOGIN_2]) {
    const i = String(v || '').indexOf(':');
    if (i < 1) continue;
    const name = v.slice(0, i).trim(), password = v.slice(i + 1).trim();
    if (name && password) out.set(name.toLowerCase(), { name, password });
  }
  return out;
}

// One IPv6 customer usually holds a whole /64, so count that as one connection.
function network(ip) {
  if (!ip || !ip.includes(':')) return ip || 'unknown';
  const [a, b = ''] = ip.split('::');
  const head = a ? a.split(':') : [], tail = b ? b.split(':') : [];
  const full = ip.includes('::') ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return full.slice(0, 4).join(':');
}

const ROLES = ['fam', 'vol', 'don', 'ally', 'oth'];
function publicParts(fields) {
  const f = JSON.parse(fields);
  return { text: f.Testimonio || '', sig: f.Firma && f.Firma !== '—' ? f.Firma : '', role: ROLES.includes(f.Rol) ? f.Rol : 'oth' };
}

export class AdminStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS forms (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, fields TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0, status TEXT, decided INTEGER);
      CREATE TABLE IF NOT EXISTS hits (at INTEGER NOT NULL, what TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS hits_what ON hits (what, at);
      CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS signins (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, name TEXT, ok INTEGER NOT NULL, country TEXT);
    `);
  }
  count(what, since) { return this.sql.exec('SELECT COUNT(*) n FROM hits WHERE what = ? AND at > ?', what, since).one().n; }

  async login(user, password, ip, country) {
    const now = Date.now(), all = accounts(this.env);
    if (!all.size) return { error: 'not_configured' };
    const key = String(user).trim().toLowerCase(), acct = all.get(key);
    const ipHit = 'ip:' + network(ip), userHit = acct ? 'user:' + key : null;
    this.sql.exec('DELETE FROM hits WHERE at < ?', now - HOUR);
    if (this.count(ipHit, now - IP_WINDOW) >= IP_TRIES || (userHit && this.count(userHit, now - USER_WINDOW) >= USER_TRIES))
      return { error: 'locked' };
    // Count the try before checking it (no await in between), so parallel guesses can't slip past the limit.
    this.sql.exec('INSERT INTO hits VALUES (?, ?)', now, ipHit);
    if (userHit) this.sql.exec('INSERT INTO hits VALUES (?, ?)', now, userHit);
    const ok = (await same(String(password), acct ? acct.password : crypto.randomUUID())) && !!acct;
    this.sql.exec('INSERT INTO signins (at, name, ok, country) VALUES (?, ?, ?, ?)', now, acct ? acct.name : null, ok ? 1 : 0, country || null);
    this.sql.exec('DELETE FROM signins WHERE id <= (SELECT MAX(id) FROM signins) - 200');
    if (!ok) return { error: 'wrong' };
    this.sql.exec('DELETE FROM hits WHERE what = ? OR what = ?', ipHit, userHit);
    const token = encodeURIComponent(key) + '.' + hex(crypto.getRandomValues(new Uint8Array(32)));
    const hash = await this.hash(token, acct);
    this.sql.exec('DELETE FROM sessions WHERE expires < ?', now);
    this.sql.exec('INSERT INTO sessions VALUES (?, ?)', hash, now + SESSION_MS);
    return { token, name: acct.name };
  }
  // The password is part of the hash, so changing it in Cloudflare signs that account out everywhere.
  async hash(token, acct) { return hex(await sha(token + '|' + acct.password)); }
  async session(token) {
    token = String(token);
    const acct = [...accounts(this.env)].find(([key]) => encodeURIComponent(key) === token.slice(0, token.lastIndexOf('.')))?.[1];
    if (!acct) return null;
    const hash = await this.hash(token, acct);
    const row = this.sql.exec('SELECT expires FROM sessions WHERE hash = ?', hash).toArray()[0];
    return row && row.expires > Date.now() ? { name: acct.name, hash } : null;
  }
  logout(hash) { this.sql.exec('DELETE FROM sessions WHERE hash = ?', hash); }
  signins() { return this.sql.exec('SELECT at, name, ok, country FROM signins ORDER BY id DESC LIMIT 30').toArray(); }

  addForm(kind, fields, ip) {
    const now = Date.now(), what = 'form:' + network(ip);
    this.sql.exec('DELETE FROM hits WHERE at < ?', now - HOUR);
    if (this.count(what, now - HOUR) >= FORMS_PER_HOUR) return false;
    if (this.sql.exec('SELECT COUNT(*) n FROM forms').one().n >= MAX_FORMS) return false;
    this.sql.exec('INSERT INTO hits VALUES (?, ?)', now, what);
    this.sql.exec('INSERT INTO forms (at, kind, fields) VALUES (?, ?, ?)', now, kind, JSON.stringify(fields));
    return true;
  }
  forms(before) {
    const rows = this.sql.exec("SELECT * FROM forms WHERE kind <> 'testimony' AND id < ? ORDER BY id DESC LIMIT 101", before || Number.MAX_SAFE_INTEGER).toArray();
    const n = this.sql.exec("SELECT COUNT(*) total, COALESCE(SUM(read = 0), 0) unread FROM forms WHERE kind <> 'testimony'").one();
    return { ...n, more: rows.length > 100, items: rows.slice(0, 100).map(r => ({ ...r, fields: JSON.parse(r.fields) })) };
  }
  markForm(id, read) { this.sql.exec('UPDATE forms SET read = ? WHERE id = ?', read ? 1 : 0, id); }
  // Testimonies wait here until someone signed in approves them. Only approved ones are ever public.
  testimonies() {
    return this.sql.exec("SELECT id, at, status, decided, fields FROM forms WHERE kind = 'testimony' ORDER BY id DESC LIMIT 300").toArray().map(({ fields, ...r }) => ({ ...r, ...publicParts(fields) }));
  }
  published() {
    return this.sql.exec("SELECT decided, fields FROM forms WHERE kind = 'testimony' AND status = 'approved' ORDER BY decided DESC LIMIT 100").toArray()
      .map(r => ({ ...publicParts(r.fields), at: new Date(r.decided).toISOString().slice(0, 10) }));
  }
  decide(id, status) { this.sql.exec("UPDATE forms SET status = ?, decided = ? WHERE id = ? AND kind = 'testimony'", status, Date.now(), id); }
  deleteForm(id) { this.sql.exec('DELETE FROM forms WHERE id = ?', id); }
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers } });
const store = env => env.ADMIN_STORE.get(env.ADMIN_STORE.idFromName('main'));
const sameOrigin = request => request.headers.get('origin') === new URL(request.url).origin;
const cookie = (value, age) => `${COOKIE}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`;

async function body(request, max = 20000) {
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) return null;
  const text = await request.text();
  if (text.length > max) return null;
  try { const b = JSON.parse(text); return b && typeof b === 'object' ? b : null; } catch { return null; }
}

// ---------- Public: the website's three forms also save a copy here ----------
const KINDS = { Contacto: 'contact', Testimonio: 'testimony', 'Avísame': 'news' };
const FIELDS = { Nombre: 120, Correo: 200, Soy: 80, Firma: 60, Mensaje: 5000, Testimonio: 1500, Rol: 4, Idioma: 5, Consentimiento: 300 };
export async function saveForm(request, env) {
  if (!sameOrigin(request)) return json({ error: 'forbidden' }, 403);
  const b = await body(request);
  const kind = b && KINDS[String(b.Tipo || '').split(' ')[0]];
  if (!kind) return json({ error: 'bad_request' }, 400);
  const fields = {};
  for (const [k, max] of Object.entries(FIELDS)) if (typeof b[k] === 'string' && b[k].trim()) fields[k] = b[k].trim().slice(0, max);
  if (!fields.Correo && !fields.Testimonio) return json({ error: 'bad_request' }, 400);
  const ok = await store(env).addForm(kind, fields, request.headers.get('cf-connecting-ip'));
  return ok ? json({ ok: true }) : json({ error: 'limit' }, 429);
}

// Public: approved testimonies, shown on /transparencia.
export async function publicTestimonies(env) {
  return json({ testimonies: await store(env).published() }, 200, { 'cache-control': 'public, max-age=60' });
}

// ---------- Stripe, read only ----------
async function payments(env, stripe) {
  const items = [];
  let after = '', more = true;
  for (let i = 0; i < 5 && more; i++) { // newest 500
    const page = await stripe(env, 'GET', `/charges?limit=100&expand[]=data.balance_transaction${after && '&starting_after=' + after}`);
    items.push(...page.data);
    more = page.has_more && page.data.length > 0;
    if (more) after = page.data.at(-1).id;
  }
  return {
    more,
    items: items.map(c => {
      const d = c.billing_details || {}, m = c.metadata || {}, t = c.balance_transaction, card = c.payment_method_details || {};
      return {
        id: c.id, at: c.created * 1000, amount: c.amount, currency: c.currency, refunded: c.amount_refunded,
        status: c.status === 'succeeded' && !c.captured ? 'pending' : c.status, disputed: !!c.disputed,
        reason: c.status === 'failed' ? c.failure_message || '' : '',
        fee: t && typeof t === 'object' ? t.fee : null, net: t && typeof t === 'object' ? t.net : null, settled: t && typeof t === 'object' ? t.currency : null,
        name: d.name || '', email: d.email || c.receipt_email || '', country: m.country || (d.address && d.address.country) || '', city: m.city || '',
        anonymous: m.hide_name === 'yes', monthly: /^Subscription/.test(c.description || ''),
        method: card.card ? `${(card.card.wallet && card.card.wallet.type || card.card.brand || '').replace(/_/g, ' ')} ·${card.card.last4}` : (card.type || '').replace(/_/g, ' '),
        link: `https://dashboard.stripe.com/${c.livemode ? '' : 'test/'}payments/${c.payment_intent || c.id}`,
      };
    }),
  };
}

async function monthly(env, stripe) {
  const page = await stripe(env, 'GET', '/subscriptions?status=all&limit=100&expand[]=data.customer');
  return {
    more: page.has_more,
    items: page.data.map(s => {
      const it = s.items.data[0] || {}, c = typeof s.customer === 'object' && s.customer || {}, m = s.metadata || {};
      return {
        id: s.id, at: s.created * 1000, status: s.status, ending: !!(s.cancel_at_period_end || s.cancel_at), ended: s.ended_at ? s.ended_at * 1000 : null,
        amount: it.price ? it.price.unit_amount : null, currency: s.currency, next: it.current_period_end ? it.current_period_end * 1000 : null,
        name: c.name || '', email: c.email || '', country: m.country || '', city: m.city || '', anonymous: m.hide_name === 'yes',
        link: `https://dashboard.stripe.com/${s.livemode ? '' : 'test/'}subscriptions/${s.id}`,
      };
    }),
  };
}

async function money(env, stripe) {
  const [b, p] = await Promise.all([stripe(env, 'GET', '/balance'), stripe(env, 'GET', '/payouts?limit=10')]);
  const pick = l => (l || []).map(x => ({ amount: x.amount, currency: x.currency }));
  return { available: pick(b.available), pending: pick(b.pending), payouts: p.data.map(x => ({ id: x.id, at: x.arrival_date * 1000, amount: x.amount, currency: x.currency, status: x.status })) };
}

async function site(request, env, stripe) {
  const data = await env.ASSETS.fetch(new Request(new URL('/site-data.json', request.url))).then(r => r.json()).catch(() => null);
  let account = null;
  if (env.STRIPE_SECRET_KEY) {
    try {
      const a = await stripe(env, 'GET', '/account');
      const r = a.requirements || {};
      account = { charges: a.charges_enabled, payouts: a.payouts_enabled, due: [...new Set([...(r.past_due || []), ...(r.currently_due || [])])].length };
    } catch (e) { account = { error: e.message }; }
  }
  return { data, live: /^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY || ''), account, signins: await store(env).signins() };
}

// ---------- /api/admin/* ----------
export async function adminApi(request, env, url, stripe) {
  const path = url.pathname.slice('/api/admin/'.length), post = request.method === 'POST';
  if (!post && request.method !== 'GET') return json({ error: 'method' }, 405);
  if (post && !sameOrigin(request)) return json({ error: 'forbidden' }, 403);
  const db = store(env);

  if (path === 'login' && post) {
    const b = await body(request, 2000);
    if (!b) return json({ error: 'bad_request' }, 400);
    const r = await db.login(String(b.user || ''), String(b.password || ''), request.headers.get('cf-connecting-ip'), request.cf && request.cf.country);
    if (r.error) return json({ error: r.error }, { wrong: 401, locked: 429 }[r.error] || 503);
    return json({ name: r.name }, 200, { 'set-cookie': cookie(r.token, SESSION_MS / 1000) });
  }

  const found = (request.headers.get('cookie') || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='));
  const me = found ? await db.session(found.slice(COOKIE.length + 1)) : null;
  if (!me) return json({ error: 'signed_out' }, 401);

  if (post) {
    if (path === 'logout') { await db.logout(me.hash); return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) }); }
    const b = await body(request, 2000), id = b && Number(b.id);
    if (!Number.isInteger(id)) return json({ error: 'bad_request' }, 400);
    if (path === 'forms/read') { await db.markForm(id, !!b.read); return json({ ok: true }); }
    if (path === 'forms/delete') { await db.deleteForm(id); return json({ ok: true }); }
    if (path === 'testimonies/decide') {
      if (!['approved', 'rejected', null].includes(b.status)) return json({ error: 'bad_request' }, 400);
      await db.decide(id, b.status);
      return json({ ok: true });
    }
    return json({ error: 'not_found' }, 404);
  }
  if (path === 'me') return json({ name: me.name });
  if (path === 'forms') return json(await db.forms(Number(url.searchParams.get('before')) || 0));
  if (path === 'testimonies') return json({ items: await db.testimonies() });
  if (path === 'site') return json(await site(request, env, stripe));
  const view = { payments, monthly, money }[path];
  if (!view) return json({ error: 'not_found' }, 404);
  if (!env.STRIPE_SECRET_KEY) return json({ error: 'stripe', message: 'STRIPE_SECRET_KEY' }, 503);
  try { return json(await view(env, stripe)); } catch (e) { return json({ error: 'stripe', message: e.message }, 502); }
}

// ---------- /login page: strict headers, never cached or indexed ----------
export async function loginPage(request, env) {
  const res = await env.ASSETS.fetch(request);
  const out = new Response(res.body, res);
  out.headers.set('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  out.headers.set('x-frame-options', 'DENY');
  out.headers.set('x-robots-tag', 'noindex, nofollow');
  out.headers.set('referrer-policy', 'no-referrer');
  out.headers.set('cache-control', 'no-store');
  return out;
}
