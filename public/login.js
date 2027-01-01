// Private panel. Everything visitors or donors typed is added as text (never as HTML).
const $ = id => document.getElementById(id);
const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids.flat().filter(k => k != null && k !== '' && k !== false)); return e; };
const link = (href, text, cls) => { const a = el('a', cls, text); a.href = href; if (!href.startsWith('mailto:')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } return a; };
const button = (text, cls, fn) => { const b = el('button', 'btn ' + cls, text); b.type = 'button'; b.onclick = () => fn(b); return b; };

let lang = localStorage.getItem('bj-admin-lang') || (navigator.language.startsWith('es') ? 'es' : 'en');
const T = (es, en) => lang === 'es' ? es : en;
const money = (n, cur) => n == null ? '—' : new Intl.NumberFormat(lang === 'es' ? 'es-MX' : 'en-US', { style: 'currency', currency: cur, currencyDisplay: 'code' }).format(n / 100);
const when = t => new Intl.DateTimeFormat(lang === 'es' ? 'es-MX' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(t);
const day = t => new Intl.DateTimeFormat(lang === 'es' ? 'es-MX' : 'en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(t);

let me = null, tab = 'home', cache = {}, run = 0;
const TABS = { home: () => T('Resumen', 'Overview'), gifts: () => T('Donativos', 'Donations'), monthly: () => T('Mensuales', 'Monthly'), forms: () => T('Mensajes', 'Messages'), voices: () => T('Testimonios', 'Testimonies'), site: () => T('Sitio web', 'Website') };

async function api(path, data) {
  const r = await fetch('/api/admin/' + path, data ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) } : {});
  const j = await r.json().catch(() => ({ error: 'server' }));
  if (!r.ok) {
    if (j.error === 'signed_out' && me) { me = null; cache = {}; draw(); }
    throw Object.assign(new Error(j.message || j.error), { code: j.error });
  }
  return j;
}
const get = path => cache[path] ||= api(path).catch(e => { delete cache[path]; throw e; });
// One failing source must not blank the page: each part shows its own error.
const safe = p => p.catch(e => ({ failed: e }));
const failed = x => el('p', 'err', x.failed.code === 'stripe' ? T('Stripe no respondió: ', 'Stripe did not answer: ') + x.failed.message : T('No se pudo cargar. Inténtalo de nuevo.', 'Could not load. Please try again.'));

// ---------- pieces ----------
const empty = t => el('p', 'empty', t);
const tag = (t, c = '') => el('span', 'tag ' + c, t);
const stat = (label, values, note) => el('div', 'card', el('p', 'mute', label), ...(values.length ? values : ['0']).map(v => el('p', 'num' + (values.length > 1 ? ' small' : ''), v)), note && el('p', 'mute small', note));
const list = (items, fn, none) => items.length ? el('ul', 'rows', items.map(fn)) : empty(none);
const sums = (items, amount, cur) => { const m = {}; for (const i of items) { const a = amount(i); if (a != null) m[cur(i)] = (m[cur(i)] || 0) + a; } return Object.entries(m).map(([c, n]) => money(n, c)); };
const place = i => [i.city, i.country].filter(Boolean).join(', ');
const paid = g => g.status === 'succeeded';

const GIFT = { succeeded: () => tag(T('Pagado', 'Paid'), 'good'), pending: () => tag(T('En proceso', 'Pending')), failed: () => tag(T('Falló', 'Failed'), 'bad') };
function gift(g) {
  return el('li', '',
    el('div', '', el('b', '', g.name || T('Sin nombre', 'No name')),
      el('div', 'mute small', [when(g.at), place(g), g.method].filter(Boolean).join(' · ')),
      g.email && el('div', 'small', link('mailto:' + g.email, g.email)),
      g.reason && el('div', 'small err', g.reason),
      el('div', '', GIFT[g.status] ? GIFT[g.status]() : tag(g.status), g.monthly && tag(T('Mensual', 'Monthly')), g.anonymous && tag(T('No mostrar su nombre', 'Keep name private')), g.refunded > 0 && tag(T('Reembolsado ', 'Refunded ') + money(g.refunded, g.currency), 'bad'), g.disputed && tag(T('En disputa', 'Disputed'), 'bad'))),
    el('div', 'r', el('b', '', money(g.amount, g.currency)),
      g.fee != null && el('div', 'mute small', T('Comisión ', 'Fee ') + money(g.fee, g.settled)),
      g.net != null && el('div', 'mute small', T('Neto ', 'Net ') + money(g.net, g.settled)),
      el('div', 'small', link(g.link, T('Ver en Stripe', 'Open in Stripe')))));
}

const SUB = { active: () => tag(T('Activo', 'Active'), 'good'), canceled: () => tag(T('Cancelado', 'Canceled')), past_due: () => tag(T('Pago atrasado', 'Payment late'), 'bad'), unpaid: () => tag(T('Sin pagar', 'Unpaid'), 'bad'), incomplete: () => tag(T('Sin terminar', 'Not finished')), incomplete_expired: () => tag(T('Nunca se completó', 'Never completed')) };
function sub(s) {
  return el('li', '',
    el('div', '', el('b', '', s.name || s.email || T('Sin nombre', 'No name')),
      el('div', 'mute small', [T('Desde ', 'Since ') + day(s.at), place(s)].filter(Boolean).join(' · ')),
      s.email && el('div', 'small', link('mailto:' + s.email, s.email)),
      el('div', '', SUB[s.status] ? SUB[s.status]() : tag(s.status), s.ending && s.status === 'active' && tag(T('Termina pronto', 'Ending soon')), s.anonymous && tag(T('No mostrar su nombre', 'Keep name private')))),
    el('div', 'r', el('b', '', money(s.amount, s.currency) + T(' al mes', ' a month')),
      s.status === 'active' && !s.ending && s.next && el('div', 'mute small', T('Próximo cobro ', 'Next payment ') + day(s.next)),
      el('div', 'small', link(s.link, T('Ver en Stripe', 'Open in Stripe')))));
}

const KIND = { contact: () => T('Contacto', 'Contact'), news: () => T('Quiere noticias', 'Wants news') };
function message(m, full) {
  const f = m.fields, text = f.Mensaje;
  const li = el('li', '',
    el('div', '', el('b', '', f.Nombre || f.Correo),
      el('div', 'mute small', [when(m.at), f.Soy].filter(Boolean).join(' · ')),
      f.Nombre && f.Correo && el('div', 'small', link('mailto:' + f.Correo, f.Correo))),
    el('div', 'r', !m.read && tag(T('Nuevo', 'New'), 'new'), tag(KIND[m.kind]())));
  if (full && text && text !== '—') { const t = el('div', 'text', text); t.style.gridColumn = '1/-1'; li.append(t); }
  if (full) li.append(el('div', 'acts',
    f.Correo && link('mailto:' + f.Correo, T('Responder', 'Reply'), 'btn s'),
    button(m.read ? T('Marcar como nuevo', 'Mark as new') : T('Marcar como leído', 'Mark as read'), 's', b => change(b, 'forms/read', { id: m.id, read: !m.read })),
    remove(m.id)));
  return li;
}
// Two presses instead of a pop-up: the first one asks, the second one deletes.
const remove = id => button(T('Borrar', 'Delete'), 's d', b => { if (b.dataset.sure) return change(b, 'forms/delete', { id }); b.dataset.sure = 1; b.textContent = T('¿Borrar para siempre?', 'Delete forever?'); });

const ROLE = { fam: () => T('Familiar de una persona desaparecida', 'Relative of a missing person'), vol: () => T('Voluntaria o voluntario', 'Volunteer'), don: () => T('Donante', 'Donor'), ally: () => T('Organización aliada', 'Partner organization'), oth: () => T('Testimonio', 'Testimony') };
function voice(v) {
  const decide = (text, cls, status) => button(text, cls, b => change(b, 'testimonies/decide', { id: v.id, status }));
  const quote = el('p', 'text', v.text);
  return el('li', 'one', quote,
    el('div', '', el('b', '', v.sig || ROLE[v.role]()), el('div', 'mute small', [v.sig && ROLE[v.role](), T('Enviado ', 'Sent ') + when(v.at)].filter(Boolean).join(' · '))),
    el('div', 'acts',
      v.status !== 'approved' && decide(T('Aprobar y publicar', 'Approve and publish'), 's p', 'approved'),
      v.status === 'approved' && decide(T('Quitar del sitio', 'Take off the website'), 's', null),
      !v.status && decide(T('Rechazar', 'Reject'), 's', 'rejected'),
      remove(v.id)));
}
async function change(b, path, data) {
  b.disabled = true;
  try { await api(path, data); delete cache.forms; delete cache.testimonies; show(); } catch { b.disabled = false; b.textContent = T('No se pudo. Reintentar', 'Failed. Try again'); }
}

// ---------- pages ----------
const VIEWS = {
  async home() {
    const [p, m, b, f, v] = await Promise.all(['payments', 'monthly', 'money', 'forms', 'testimonies'].map(x => safe(get(x))));
    const now = new Date(), start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const ok = p.failed ? [] : p.items.filter(paid), net = g => g.amount - g.refunded, cur = g => g.currency;
    const active = m.failed ? [] : m.items.filter(s => s.status === 'active');
    return [
      el('div', 'grid',
        p.failed ? el('div', 'card', failed(p)) : stat(T('Recibido este mes', 'Received this month'), sums(ok.filter(g => g.at >= start), net, cur)),
        p.failed ? null : stat(p.more ? T('Recibido (últimos 500 pagos)', 'Received (latest 500 payments)') : T('Recibido en total', 'Received in total'), sums(ok, net, cur), ok.length + T(' donativos, antes de comisiones', ' donations, before fees')),
        m.failed ? el('div', 'card', failed(m)) : stat(T('Donantes mensuales', 'Monthly donors'), [String(active.length)], sums(active, s => s.amount, cur).join(' + ')),
        f.failed ? el('div', 'card', failed(f)) : stat(T('Mensajes nuevos', 'New messages'), [String(f.unread)], v.failed ? '' : v.items.filter(x => !x.status).length + T(' testimonios por aprobar', ' testimonies to approve'))),
      el('div', 'two',
        el('section', 'card', el('div', 'head', el('h2', '', T('Últimos donativos', 'Latest donations')), button(T('Ver todos', 'See all'), 's', () => go('gifts'))), p.failed ? failed(p) : list(p.items.slice(0, 5), gift, T('Todavía no hay donativos.', 'No donations yet.'))),
        el('section', 'card', el('div', 'head', el('h2', '', T('Últimos mensajes', 'Latest messages')), button(T('Ver todos', 'See all'), 's', () => go('forms'))), f.failed ? failed(f) : list(f.items.slice(0, 5), x => message(x), T('Todavía no hay mensajes.', 'No messages yet.')))),
      el('section', 'card', el('h2', '', T('Dinero en Stripe', 'Money in Stripe')), b.failed ? failed(b) : el('div', '',
        el('ul', 'rows',
          el('li', '', T('Disponible', 'Available'), el('b', 'r', b.available.map(x => money(x.amount, x.currency)).join(' + ') || '0')),
          el('li', '', T('En camino', 'On the way'), el('b', 'r', b.pending.map(x => money(x.amount, x.currency)).join(' + ') || '0')),
          b.payouts.map(x => el('li', '', T('Transferencia al banco · ', 'Bank transfer · ') + day(x.at), el('b', 'r', money(x.amount, x.currency) + ' · ' + ({ paid: T('enviada', 'sent'), pending: T('pendiente', 'pending'), in_transit: T('en camino', 'on the way'), failed: T('falló', 'failed'), canceled: T('cancelada', 'canceled') }[x.status] || x.status))))),
      )),
    ];
  },
  async gifts() {
    const p = await get('payments'), box = el('div'), pick = el('select');
    pick.setAttribute('aria-label', T('Filtrar donativos', 'Filter donations'));
    for (const [v, t] of [['all', T('Todos', 'All')], ['succeeded', T('Pagados', 'Paid')], ['failed', T('Fallidos', 'Failed')], ['refunded', T('Reembolsados', 'Refunded')]]) { const o = el('option', '', t); o.value = v; pick.append(o); }
    const fill = () => box.replaceChildren(list(p.items.filter(g => pick.value === 'all' || (pick.value === 'refunded' ? g.refunded > 0 : g.status === pick.value)), gift, T('Nada por aquí todavía.', 'Nothing here yet.')));
    pick.onchange = fill; fill();
    return [el('section', 'card', el('div', 'head', el('h2', '', T('Donativos', 'Donations')), pick), box, p.more && el('p', 'mute more', T('Se muestran los 500 más recientes. El resto está en Stripe.', 'Showing the latest 500. The rest is in Stripe.')))];
  },
  async monthly() {
    const m = await get('monthly');
    return [el('section', 'card', el('div', 'head', el('h2', '', T('Donativos mensuales', 'Monthly donations'))), list(m.items, sub, T('Todavía no hay donantes mensuales.', 'No monthly donors yet.')), m.more && el('p', 'mute more', T('Se muestran los 100 más recientes. El resto está en Stripe.', 'Showing the latest 100. The rest is in Stripe.')))];
  },
  async forms() {
    const f = await get('forms');
    const older = f.more && button(T('Ver anteriores', 'Show older'), 's more', async b => {
      b.disabled = true;
      try { const n = await api('forms?before=' + f.items.at(-1).id); f.items.push(...n.items); f.more = n.more; show(); } catch { b.disabled = false; }
    });
    return [el('section', 'card', el('div', 'head', el('h2', '', T('Mensajes del sitio', 'Messages from the website')), el('span', 'mute', f.unread + T(' nuevos de ', ' new of ') + f.total)),
      list(f.items, m => message(m, true), T('Todavía no hay mensajes. Los que llegaron antes de este panel están en el correo.', 'No messages yet. Those sent before this panel existed are in the email inbox.')), older)];
  },
  async voices() {
    const all = (await get('testimonies')).items, part = (title, note, items, none) => el('section', 'card gap', el('h2', '', title), el('p', 'mute small', note), list(items, voice, none));
    const no = all.filter(v => v.status === 'rejected');
    return [
      part(T('Por aprobar', 'Waiting for approval'), T('Nada se publica sin tu aprobación. No apruebes textos con nombres, lugares, fechas o detalles de casos.', 'Nothing is published without your approval. Do not approve texts with names, places, dates or case details.'), all.filter(v => !v.status), T('No hay testimonios por aprobar.', 'No testimonies waiting.')),
      part(T('Publicados', 'Published'), T('Se ven en la página de Transparencia. Un cambio puede tardar un minuto.', 'Shown on the Transparency page. A change can take a minute.'), all.filter(v => v.status === 'approved'), T('Todavía no hay testimonios publicados.', 'No published testimonies yet.')),
      no.length && part(T('Rechazados', 'Rejected'), T('Solo se ven aquí.', 'Only visible here.'), no, ''),
    ];
  },
  async site() {
    const s = await get('site'), a = s.account, d = s.data || {}, yes = (ok, t, f) => tag(ok ? t : f, ok ? 'good' : 'bad');
    const row = (k, v) => el('li', '', el('span', '', k), el('span', 'r', v));
    const usd = n => money((n || 0) * 100, d.currency || 'USD');
    return [
      el('div', 'two',
        el('section', 'card', el('h2', '', T('Estado de los pagos', 'Payment status')), !a ? el('p', 'err', T('Stripe no está conectado.', 'Stripe is not connected.')) : a.error ? el('p', 'err', T('Stripe no respondió: ', 'Stripe did not answer: ') + a.error) : el('ul', 'rows',
          row(T('Modo', 'Mode'), yes(s.live, T('Real', 'Live'), T('Prueba', 'Test'))),
          row(T('Puede recibir donativos', 'Can receive donations'), yes(a.charges, T('Sí', 'Yes'), 'No')),
          row(T('Puede enviar al banco', 'Can send to the bank'), yes(a.payouts, T('Sí', 'Yes'), 'No')),
          row(T('Datos que pide Stripe', 'Details Stripe is asking for'), yes(!a.due, T('Ninguno', 'None'), String(a.due))))),
        el('section', 'card', el('h2', '', T('Cifras publicadas en el sitio', 'Figures shown on the website')), !s.data ? el('p', 'err', T('No se pudo cargar.', 'Could not load.')) : el('ul', 'rows',
          row(T('Donativos', 'Donations'), `${d.donations?.count || 0} · ${usd(d.donations?.amount)}`),
          row(T('Entregado a colectivos', 'Given to collectives'), usd(d.distributedToCollectives)),
          row(T('Apoyo profesional', 'Professional support'), usd(d.professionalSupport)),
          row(T('Gastos de operación', 'Running costs'), usd(d.operatingExpenses)),
          row(T('Última actualización', 'Last updated'), d.asOf || '—')))),
      el('div', 'two',
        el('section', 'card', el('h2', '', T('Entradas al panel', 'Panel sign-ins')), list(s.signins, x => el('li', '', el('span', '', x.name || T('Usuario desconocido', 'Unknown user'), el('div', 'mute small', [when(x.at), x.country].filter(Boolean).join(' · '))), el('span', 'r', x.ok ? tag(T('Entró', 'Signed in'), 'good') : tag(T('Contraseña incorrecta', 'Wrong details'), 'bad'))), '—')),
        el('section', 'card', el('h2', '', T('Administrar', 'Manage')), el('ul', 'rows',
          [['https://dashboard.stripe.com/', 'Stripe', T('Pagos, reembolsos y banco', 'Payments, refunds and bank')], ['https://dash.cloudflare.com/?to=/:account/workers/services/view/brujula', 'Cloudflare', T('Alojamiento, contraseñas y dominio', 'Hosting, passwords and domain')], ['https://github.com/bandarclaude/brujula', 'GitHub', T('Código del sitio', 'Website code')], ['https://mail.google.com/', 'Gmail', T('Correo del sitio', 'Website inbox')]]
            .map(([h, n, t]) => el('li', '', el('span', '', link(h, n), el('div', 'mute small', t))))))),
    ];
  },
};

function go(t) { tab = t; history.replaceState(null, '', '#' + t); draw(); }
async function show() {
  const mine = ++run;
  let out;
  try { out = await VIEWS[tab](); } catch (e) { out = [el('div', 'card', failed({ failed: e }), button(T('Reintentar', 'Try again'), 's more', () => draw()))]; }
  if (mine === run && me) $('view').replaceChildren(...out.filter(Boolean));
}
function draw() {
  document.documentElement.lang = lang;
  document.title = T('Panel privado · Brújula', 'Private panel · Brújula');
  $('lang').textContent = lang === 'es' ? 'English' : 'Español';
  $('out').textContent = T('Salir', 'Sign out');
  $('f-h').textContent = T('Entrar', 'Sign in'); $('l-u').textContent = T('Usuario', 'Username'); $('l-p').textContent = T('Contraseña', 'Password'); $('f-b').textContent = T('Entrar', 'Sign in');
  $('f-e').textContent = '';
  $('signin').hidden = !!me; $('panel').hidden = $('out').hidden = !me; $('who').textContent = me || '';
  if (!me) { run++; $('view').replaceChildren(); return; }
  $('tabs').replaceChildren(...Object.entries(TABS).map(([k, n]) => { const b = button(n(), 's', () => go(k)); if (k === tab) b.setAttribute('aria-current', 'page'); return b; }),
    button(T('Actualizar', 'Refresh'), 's', () => { cache = {}; draw(); }));
  $('view').replaceChildren(empty(T('Cargando…', 'Loading…')));
  show();
}

$('lang').onclick = () => { lang = lang === 'es' ? 'en' : 'es'; localStorage.setItem('bj-admin-lang', lang); draw(); };
$('out').onclick = async b => { try { await api('logout', {}); } catch {} me = null; cache = {}; draw(); $('u').focus(); };
$('f').onsubmit = async e => {
  e.preventDefault(); $('f-b').disabled = true; $('f-e').textContent = '';
  try { me = (await api('login', { user: $('u').value, password: $('p').value })).name; $('f').reset(); draw(); }
  catch (x) {
    $('p').value = '';
    $('f-e').textContent = { wrong: T('Usuario o contraseña incorrectos.', 'Wrong username or password.'), locked: T('Demasiados intentos. Espera y vuelve a probar en una hora.', 'Too many tries. Wait and try again in an hour.'), not_configured: T('Falta guardar las cuentas en Cloudflare.', 'The accounts have not been saved in Cloudflare yet.') }[x.code] || T('No se pudo entrar. Inténtalo de nuevo.', 'Could not sign in. Please try again.');
  }
  $('f-b').disabled = false;
};
if (TABS[location.hash.slice(1)]) tab = location.hash.slice(1);
api('me').then(r => { me = r.name; }, () => {}).then(() => { draw(); if (!me) $('u').focus(); });
