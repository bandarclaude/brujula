// Brújula Worker: serves the static site from public/ and two small payment endpoints.
// Secrets live in Cloudflare (Settings → Variables and secrets), never in this repo:
//   STRIPE_SECRET_KEY       (secret)  sk_live_... or sk_test_...
//   STRIPE_PUBLISHABLE_KEY  (text)    pk_live_... or pk_test_...
//   ADMIN_LOGIN_1, ADMIN_LOGIN_2 (secrets) the /login accounts, see src/admin.js
import { adminApi, loginPage, publicTestimonies, saveForm } from './admin.js';
export { AdminStore } from './admin.js';

const API = 'https://api.stripe.com/v1';
// The publishable key is public by design; it may live here or in the STRIPE_PUBLISHABLE_KEY variable.
const PUBLISHABLE_KEY = 'pk_live_51UoODF7eWKJCjMc9ibQYFh5EL3DgSPlfotrqGXG8izzbPuFBauc7jBFOmFJvPjhE1zXkVoVRrTeEpCrHMFDupCH400e9On4vkA';
const STRIPE_VERSION = '2026-03-25.dahlia';
const SITES = ['https://brujula.org.mx', 'https://www.brujula.org.mx'];
const MIN = { usd: 1, eur: 1, mxn: 20 };
const MAX = { usd: 10000, eur: 10000, mxn: 200000 };
const LINES = { general: 'Fondo general' };

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

// Flatten {a:{b:[{c:1}]}} into Stripe's form encoding: a[b][0][c]=1
function form(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

async function stripe(env, method, path, body) {
  const r = await fetch(API + path, {
    method,
    headers: {
      authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      'stripe-version': STRIPE_VERSION,
      ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: body ? form(body) : undefined,
  });
  const data = await r.json();
  if (!r.ok) throw new Error((data.error && data.error.message) || 'Stripe error');
  return data;
}

const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);

async function createSession(request, env) {
  const here = new URL(request.url).origin;
  const site = SITES.includes(here) ? here : SITES[0];
  let b;
  try { b = await request.json(); } catch { return json({ error: 'bad_request' }, 400); }
  const currency = String(b.currency || '').toLowerCase();
  if (!MIN[currency]) return json({ error: 'currency' }, 400);
  const amount = Math.round(Number(b.amount) * 100) / 100;
  if (!(amount >= MIN[currency] && amount <= MAX[currency])) return json({ error: 'amount', min: MIN[currency], max: MAX[currency] }, 400);
  const monthly = b.frequency === 'm';
  const mode = monthly ? 'subscription' : 'payment';
  const line = clean(b.line, 40) || 'general';
  const lang = b.lang === 'en' ? 'en' : 'es';
  const metadata = {
    line,
    country: clean(b.country, 2).toUpperCase(),
    city: clean(b.city, 80),
    hide_name: b.anonymous === false ? 'no' : 'yes',
  };
  const name = monthly
    ? (lang === 'en' ? 'Monthly gift to Brújula' : 'Donativo mensual a Brújula')
    : (lang === 'en' ? 'Gift to Brújula' : 'Donativo a Brújula');
  const params = {
    ui_mode: 'form',
    mode,
    billing_address_collection: 'auto',
    phone_number_collection: { enabled: false },
    automatic_tax: { enabled: false },
    submit_type: monthly ? undefined : 'auto', // submit_type is only valid for one-time payments
    integration_identifier: 'custom_embedded_web_0001',
    locale: lang,
    return_url: `${site}/dona?session_id={CHECKOUT_SESSION_ID}`,
    line_items: [{
      quantity: 1,
      price_data: {
        currency,
        unit_amount: Math.round(amount * 100),
        product_data: { name },
        ...(monthly ? { recurring: { interval: 'month' } } : {}),
      },
    }],
    metadata,
    ...(monthly
      ? { payment_method_collection: 'always', subscription_data: { metadata } }
      : { payment_intent_data: { metadata } }),
  };
  // Checkout form (ui_mode "form") is a Stripe beta. If the account can't use it, fall back to
  // Embedded Checkout ("embedded_page"), which shows Stripe's full payment box on the same page.
  const tries = b.ui === 'embedded_page' ? ['embedded_page'] : ['form', 'embedded_page'];
  let last;
  for (const ui of tries) {
    const p = { ...params, ui_mode: ui };
    if (ui !== 'form') delete p.integration_identifier;
    try {
      const s = await stripe(env, 'POST', '/checkout/sessions', p);
      return json({ client_secret: s.client_secret, ui });
    } catch (e) { last = e; }
  }
  return json({ error: 'stripe', message: last && last.message }, 502);
}

async function sessionStatus(url, env) {
  const id = url.searchParams.get('session_id') || '';
  if (!/^cs_[A-Za-z0-9_]+$/.test(id)) return json({ error: 'bad_request' }, 400);
  try {
    const s = await stripe(env, 'GET', `/checkout/sessions/${id}`);
    return json({
      status: s.status,
      payment_status: s.payment_status,
      amount: s.amount_total,
      currency: s.currency,
      mode: s.mode,
      created: s.created,
      ref: String(s.payment_intent || s.subscription || s.id).slice(-10).toUpperCase(),
    });
  } catch (e) {
    return json({ error: 'stripe' }, 502);
  }
}


// ---------- Customer portal: donors manage or cancel monthly gifts themselves ----------
let portalLogin = null; // cached login-page URL for this isolate
async function portalLoginUrl(env) {
  if (portalLogin) return portalLogin;
  const list = await stripe(env, 'GET', '/billing_portal/configurations?active=true&limit=20');
  let cfg = (list.data || []).find(c => c.login_page && c.login_page.enabled && c.login_page.url);
  if (!cfg) {
    cfg = await stripe(env, 'POST', '/billing_portal/configurations', {
      business_profile: { headline: 'Brújula · Gestiona tu donativo mensual' },
      features: {
        subscription_cancel: { enabled: true, mode: 'immediately' },
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true },
      },
      login_page: { enabled: true },
    });
  }
  portalLogin = cfg.login_page.url;
  return portalLogin;
}

function portalFallback(lang) {
  const es = lang !== 'en';
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Brújula</title>
<body style="font:17px/1.55 system-ui,sans-serif;background:#0e0e0f;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px">
<main style="max-width:460px"><h1 style="font-size:26px">${es ? 'No pudimos abrir el portal' : 'We could not open the portal'}</h1>
<p>${es ? 'Escríbenos a <a style="color:#ff7a9c" href="mailto:brujula.familia@gmail.com?subject=Cancelar%20donativo%20mensual">brujula.familia@gmail.com</a> con el correo que usaste al donar y cancelamos tu donativo mensual el mismo día.' : 'Email <a style="color:#ff7a9c" href="mailto:brujula.familia@gmail.com?subject=Cancel%20monthly%20gift">brujula.familia@gmail.com</a> from the address you used to give and we will cancel your monthly gift the same day.'}</p>
<p><a style="color:#ff7a9c" href="/dona">${es ? 'Volver a Brújula' : 'Back to Brújula'}</a></p></main>`;
  return new Response(html, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

async function portalForSession(url, env) {
  const id = url.searchParams.get('session_id') || '';
  if (!/^cs_[A-Za-z0-9_]+$/.test(id)) return null;
  const s = await stripe(env, 'GET', `/checkout/sessions/${id}`);
  if (!s.customer || s.mode !== 'subscription') return null;
  const here = url.origin;
  const site = SITES.includes(here) ? here : SITES[0];
  const p = await stripe(env, 'POST', '/billing_portal/sessions', { customer: s.customer, return_url: `${site}/dona` });
  return p.url;
}

// ---------- Real page addresses ----------
const PAGES = {
  '/mision': {
    title: 'Nuestra misión · Brújula',
    desc: 'Por qué existe Brújula, qué hacemos y qué no hacemos para apoyar a los colectivos de madres buscadoras en México.',
  },
  '/transparencia': {
    title: 'Impacto y transparencia · Brújula',
    desc: 'Lo que recibimos, a dónde va y cómo lo comprobamos. Cada entrega a los colectivos, publicada con su comprobante.',
  },
  '/dona': {
    title: 'Cómo ayudar · Brújula',
    desc: 'Dona una vez o cada mes a los colectivos de madres buscadoras en México. Pago seguro con Stripe. Proyecto estudiantil: no deducible de impuestos.',
  },
};

async function servePage(request, env, path) {
  const meta = PAGES[path];
  const res = await env.ASSETS.fetch(new Request(new URL('/', request.url), request));
  const canon = 'https://brujula.org.mx' + path;
  const set = (attr, val) => ({ element(e) { e.setAttribute(attr, val); } });
  return new HTMLRewriter()
    .on('title', { element(e) { e.setInnerContent(meta.title); } })
    .on('link[rel="canonical"]', set('href', canon))
    .on('meta[property="og:url"]', set('content', canon))
    .on('meta[name="description"]', set('content', meta.desc))
    .on('meta[property="og:title"]', set('content', meta.title))
    .on('meta[property="og:description"]', set('content', meta.desc))
    .on('meta[name="twitter:title"]', set('content', meta.title))
    .on('meta[name="twitter:description"]', set('content', meta.desc))
    .transform(res);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Always use HTTPS on the real domain (Cloudflare's own setting needs dashboard access).
    const visitor = request.headers.get('cf-visitor') || '';
    if (url.hostname.endsWith('brujula.org.mx') && (url.protocol === 'http:' || visitor.includes('"http"'))) {
      url.protocol = 'https:';
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === '/login') return loginPage(request, env);
    if (url.pathname.startsWith('/api/admin/')) return adminApi(request, env, url, stripe);
    if (url.pathname === '/api/testimonies' && request.method === 'GET') return publicTestimonies(env);
    if (url.pathname === '/api/form' && request.method === 'POST') return saveForm(request, env);
    if (url.pathname.startsWith('/api/') && url.pathname !== '/api/manage') {
      const pk = env.STRIPE_PUBLISHABLE_KEY || PUBLISHABLE_KEY;
      const ready = !!(env.STRIPE_SECRET_KEY && pk);
      if (url.pathname === '/api/config' && request.method === 'GET')
        return json({ ready, publishableKey: ready ? pk : null });
      if (!ready) return json({ error: 'not_configured' }, 503);
      if (url.pathname === '/api/create-checkout-session' && request.method === 'POST') {
        const origin = request.headers.get('origin');
        if (origin && origin !== new URL(request.url).origin) return json({ error: 'forbidden' }, 403);
        return createSession(request, env);
      }
      if (url.pathname === '/api/session-status' && request.method === 'GET') return sessionStatus(url, env);
      return json({ error: 'not_found' }, 404);
    }

    if (url.pathname === '/api/manage' && request.method === 'GET') {
      const lang = url.searchParams.get('lang') === 'en' ? 'en' : 'es';
      try {
        const direct = url.searchParams.get('session_id') ? await portalForSession(url, env) : null;
        return Response.redirect(direct || await portalLoginUrl(env), 303);
      } catch (e) {
        return portalFallback(lang);
      }
    }
    const clean = url.pathname.replace(/\/+$/, '') || '/';
    if (clean !== url.pathname && PAGES[clean]) return Response.redirect(new URL(clean + url.search, url).toString(), 301);
    if (url.pathname === '/inicio' || url.pathname === '/index.html') return Response.redirect(new URL('/' + url.search, url).toString(), 301);
    if (PAGES[url.pathname]) return servePage(request, env, url.pathname);
    return env.ASSETS.fetch(request);
  },
};
