# Brújula · brujula.org.mx

Static website for Brújula. No build step: Cloudflare serves the files in `public/` as they are (Worker with static assets, see `wrangler.jsonc`).

- `public/index.html` is the whole site (Spanish first, English toggle).
- `public/site-data.json` holds every public figure, donation entry and approved testimony. Edit it to update the site; never put names, places or case details in it.
- `public/_headers` sets security and cache headers on Cloudflare.
- `public/fonts/` holds the self-hosted fonts (no Google Fonts, for visitor privacy).

Every push to `main` goes live on brujula.org.mx automatically.

## Payments

`src/worker.js` runs on the same Cloudflare Worker and creates Stripe Checkout Sessions. Keys are Cloudflare secrets, never committed. See [STRIPE_INTEGRATION_TODO.md](STRIPE_INTEGRATION_TODO.md).

## Private panel

`brujula.org.mx/login` shows donations, monthly donors, form messages and site status to signed-in people only. Code: `src/admin.js` (server) and `public/login.*` (page).

- **Accounts** are two Cloudflare secrets, `ADMIN_LOGIN_1` and `ADMIN_LOGIN_2`, each written as `Name:password` (Workers & Pages → brujula → Settings → Variables and secrets). This repository is public: never put a name or password here. Changing a secret signs that person out everywhere.
- **Sign-in** lasts 12 hours. Five wrong tries from one connection lock it for 15 minutes; 20 wrong tries on one account lock it for up to an hour.
- **Form messages** are saved in the Worker's own storage (`AdminStore`, a Durable Object) as well as emailed through Web3Forms. Keep the `migrations` entry in `wrangler.jsonc`; removing the class would delete the messages.
- **Testimonies** wait in the panel until someone approves them. Approved ones are public at `/api/testimonies` and show on `/transparencia`; they can be taken off or deleted at any time.
- **Stripe** is read only here. Refunds and cancellations are done in Stripe.
