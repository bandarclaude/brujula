// Brújula Worker: serves the static site from public/ and two small payment endpoints.
// Secrets live in Cloudflare (Settings → Variables and secrets), never in this repo:
//   STRIPE_SECRET_KEY       (secret)  sk_live_... or sk_test_...
//   STRIPE_PUBLISHABLE_KEY  (text)    pk_live_... or pk_test_...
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
    return_url: `${site}/?session_id={CHECKOUT_SESSION_ID}#dona`,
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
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
    return env.ASSETS.fetch(request);
  },
};
