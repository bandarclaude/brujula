var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/worker.js
var API = "https://api.stripe.com/v1";
var PUBLISHABLE_KEY = "pk_live_51UoODF7eWKJCjMc9ibQYFh5EL3DgSPlfotrqGXG8izzbPuFBauc7jBFOmFJvPjhE1zXkVoVRrTeEpCrHMFDupCH400e9On4vkA";
var STRIPE_VERSION = "2026-03-25.dahlia";
var SITES = ["https://brujula.org.mx", "https://www.brujula.org.mx"];
var MIN = { usd: 1, eur: 1, mxn: 20 };
var MAX = { usd: 1e4, eur: 1e4, mxn: 2e5 };
var json = /* @__PURE__ */ __name((data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } }), "json");
function form(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === void 0 || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}
__name(form, "form");
async function stripe(env, method, path, body) {
  const r = await fetch(API + path, {
    method,
    headers: {
      authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      "stripe-version": STRIPE_VERSION,
      ...body ? { "content-type": "application/x-www-form-urlencoded" } : {}
    },
    body: body ? form(body) : void 0
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error && data.error.message || "Stripe error");
  return data;
}
__name(stripe, "stripe");
var clean = /* @__PURE__ */ __name((s, n) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n), "clean");
async function createSession(request, env) {
  const here = new URL(request.url).origin;
  const site = SITES.includes(here) ? here : SITES[0];
  let b;
  try {
    b = await request.json();
  } catch {
    return json({ error: "bad_request" }, 400);
  }
  const currency = String(b.currency || "").toLowerCase();
  if (!MIN[currency]) return json({ error: "currency" }, 400);
  const amount = Math.round(Number(b.amount) * 100) / 100;
  if (!(amount >= MIN[currency] && amount <= MAX[currency])) return json({ error: "amount", min: MIN[currency], max: MAX[currency] }, 400);
  const monthly = b.frequency === "m";
  const mode = monthly ? "subscription" : "payment";
  const line = clean(b.line, 40) || "general";
  const lang = b.lang === "en" ? "en" : "es";
  const metadata = {
    line,
    country: clean(b.country, 2).toUpperCase(),
    city: clean(b.city, 80),
    hide_name: b.anonymous === false ? "no" : "yes"
  };
  const name = monthly ? lang === "en" ? "Monthly gift to Br\xFAjula" : "Donativo mensual a Br\xFAjula" : lang === "en" ? "Gift to Br\xFAjula" : "Donativo a Br\xFAjula";
  const params = {
    ui_mode: "form",
    mode,
    billing_address_collection: "auto",
    phone_number_collection: { enabled: false },
    automatic_tax: { enabled: false },
    submit_type: monthly ? void 0 : "auto",
    // submit_type is only valid for one-time payments
    integration_identifier: "custom_embedded_web_0001",
    locale: lang,
    return_url: `${site}/dona?session_id={CHECKOUT_SESSION_ID}`,
    line_items: [{
      quantity: 1,
      price_data: {
        currency,
        unit_amount: Math.round(amount * 100),
        product_data: { name },
        ...monthly ? { recurring: { interval: "month" } } : {}
      }
    }],
    metadata,
    ...monthly ? { payment_method_collection: "always", subscription_data: { metadata } } : { payment_intent_data: { metadata } }
  };
  const tries = b.ui === "embedded_page" ? ["embedded_page"] : ["form", "embedded_page"];
  let last;
  for (const ui of tries) {
    const p = { ...params, ui_mode: ui };
    if (ui !== "form") delete p.integration_identifier;
    try {
      const s = await stripe(env, "POST", "/checkout/sessions", p);
      return json({ client_secret: s.client_secret, ui });
    } catch (e) {
      last = e;
    }
  }
  return json({ error: "stripe", message: last && last.message }, 502);
}
__name(createSession, "createSession");
async function sessionStatus(url, env) {
  const id = url.searchParams.get("session_id") || "";
  if (!/^cs_[A-Za-z0-9_]+$/.test(id)) return json({ error: "bad_request" }, 400);
  try {
    const s = await stripe(env, "GET", `/checkout/sessions/${id}`);
    return json({
      status: s.status,
      payment_status: s.payment_status,
      amount: s.amount_total,
      currency: s.currency,
      mode: s.mode,
      created: s.created,
      ref: String(s.payment_intent || s.subscription || s.id).slice(-10).toUpperCase()
    });
  } catch (e) {
    return json({ error: "stripe" }, 502);
  }
}
__name(sessionStatus, "sessionStatus");
var portalLogin = null;
async function portalLoginUrl(env) {
  if (portalLogin) return portalLogin;
  const list = await stripe(env, "GET", "/billing_portal/configurations?active=true&limit=20");
  let cfg = (list.data || []).find((c) => c.login_page && c.login_page.enabled && c.login_page.url);
  if (!cfg) {
    cfg = await stripe(env, "POST", "/billing_portal/configurations", {
      business_profile: { headline: "Br\xFAjula \xB7 Gestiona tu donativo mensual" },
      features: {
        subscription_cancel: { enabled: true, mode: "immediately" },
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true }
      },
      login_page: { enabled: true }
    });
  }
  portalLogin = cfg.login_page.url;
  return portalLogin;
}
__name(portalLoginUrl, "portalLoginUrl");
function portalFallback(lang) {
  const es = lang !== "en";
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Br\xFAjula</title>
<body style="font:17px/1.55 system-ui,sans-serif;background:#0e0e0f;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px">
<main style="max-width:460px"><h1 style="font-size:26px">${es ? "No pudimos abrir el portal" : "We could not open the portal"}</h1>
<p>${es ? 'Escr\xEDbenos a <a style="color:#ff7a9c" href="mailto:brujula.familia@gmail.com?subject=Cancelar%20donativo%20mensual">brujula.familia@gmail.com</a> con el correo que usaste al donar y cancelamos tu donativo mensual el mismo d\xEDa.' : 'Email <a style="color:#ff7a9c" href="mailto:brujula.familia@gmail.com?subject=Cancel%20monthly%20gift">brujula.familia@gmail.com</a> from the address you used to give and we will cancel your monthly gift the same day.'}</p>
<p><a style="color:#ff7a9c" href="/dona">${es ? "Volver a Br\xFAjula" : "Back to Br\xFAjula"}</a></p></main>`;
  return new Response(html, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
__name(portalFallback, "portalFallback");
async function portalForSession(url, env) {
  const id = url.searchParams.get("session_id") || "";
  if (!/^cs_[A-Za-z0-9_]+$/.test(id)) return null;
  const s = await stripe(env, "GET", `/checkout/sessions/${id}`);
  if (!s.customer || s.mode !== "subscription") return null;
  const here = url.origin;
  const site = SITES.includes(here) ? here : SITES[0];
  const p = await stripe(env, "POST", "/billing_portal/sessions", { customer: s.customer, return_url: `${site}/dona` });
  return p.url;
}
__name(portalForSession, "portalForSession");
var PAGES = {
  "/mision": {
    title: "Nuestra misi\xF3n \xB7 Br\xFAjula",
    desc: "Por qu\xE9 existe Br\xFAjula, qu\xE9 hacemos y qu\xE9 no hacemos para apoyar a los colectivos de madres buscadoras en M\xE9xico."
  },
  "/transparencia": {
    title: "Impacto y transparencia \xB7 Br\xFAjula",
    desc: "Lo que recibimos, a d\xF3nde va y c\xF3mo lo comprobamos. Cada entrega a los colectivos, publicada con su comprobante."
  },
  "/dona": {
    title: "C\xF3mo ayudar \xB7 Br\xFAjula",
    desc: "Dona una vez o cada mes a los colectivos de madres buscadoras en M\xE9xico. Pago seguro con Stripe. Proyecto estudiantil: no deducible de impuestos."
  }
};
async function servePage(request, env, path) {
  const meta = PAGES[path];
  const res = await env.ASSETS.fetch(new Request(new URL("/", request.url), request));
  const canon = "https://brujula.org.mx" + path;
  const set = /* @__PURE__ */ __name((attr, val) => ({ element(e) {
    e.setAttribute(attr, val);
  } }), "set");
  return new HTMLRewriter().on("title", { element(e) {
    e.setInnerContent(meta.title);
  } }).on('link[rel="canonical"]', set("href", canon)).on('meta[property="og:url"]', set("content", canon)).on('meta[name="description"]', set("content", meta.desc)).on('meta[property="og:title"]', set("content", meta.title)).on('meta[property="og:description"]', set("content", meta.desc)).on('meta[name="twitter:title"]', set("content", meta.title)).on('meta[name="twitter:description"]', set("content", meta.desc)).transform(res);
}
__name(servePage, "servePage");
var worker_default = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const visitor = request.headers.get("cf-visitor") || "";
    if (url.hostname.endsWith("brujula.org.mx") && (url.protocol === "http:" || visitor.includes('"http"'))) {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname.startsWith("/api/") && url.pathname !== "/api/manage") {
      const pk = env.STRIPE_PUBLISHABLE_KEY || PUBLISHABLE_KEY;
      const ready = !!(env.STRIPE_SECRET_KEY && pk);
      if (url.pathname === "/api/config" && request.method === "GET")
        return json({ ready, publishableKey: ready ? pk : null });
      if (!ready) return json({ error: "not_configured" }, 503);
      if (url.pathname === "/api/create-checkout-session" && request.method === "POST") {
        const origin = request.headers.get("origin");
        if (origin && origin !== new URL(request.url).origin) return json({ error: "forbidden" }, 403);
        return createSession(request, env);
      }
      if (url.pathname === "/api/session-status" && request.method === "GET") return sessionStatus(url, env);
      return json({ error: "not_found" }, 404);
    }
    if (url.pathname === "/api/manage" && request.method === "GET") {
      const lang = url.searchParams.get("lang") === "en" ? "en" : "es";
      try {
        const direct = url.searchParams.get("session_id") ? await portalForSession(url, env) : null;
        return Response.redirect(direct || await portalLoginUrl(env), 303);
      } catch (e) {
        return portalFallback(lang);
      }
    }
    const clean2 = url.pathname.replace(/\/+$/, "") || "/";
    if (clean2 !== url.pathname && PAGES[clean2]) return Response.redirect(new URL(clean2 + url.search, url).toString(), 301);
    if (url.pathname === "/inicio" || url.pathname === "/index.html") return Response.redirect(new URL("/" + url.search, url).toString(), 301);
    if (PAGES[url.pathname]) return servePage(request, env, url.pathname);
    return env.ASSETS.fetch(request);
  }
};

// ../../../root/.npm/_npx/c943b712072b77c4/node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// ../../../root/.npm/_npx/c943b712072b77c4/node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    const body = JSON.stringify(error);
    const headers = {
      "Content-Type": "application/json",
      "MF-Experimental-Error-Stack": "true"
    };
    const encoded = encodeURIComponent(body);
    if (encoded.length <= 8192) {
      headers["MF-Experimental-Error-Stack-Payload"] = encoded;
    }
    return new Response(body, { status: 500, headers });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-8vDYfy/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = worker_default;

// ../../../root/.npm/_npx/c943b712072b77c4/node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-8vDYfy/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  scheduledTime;
  cron;
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=worker.js.map
