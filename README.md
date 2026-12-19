# Brújula · brujula.org.mx

Static website for Brújula. No build step: Cloudflare serves the files in `public/` as they are (Worker with static assets, see `wrangler.jsonc`).

- `public/index.html` is the whole site (Spanish first, English toggle).
- `public/site-data.json` holds every public figure, donation entry and approved testimony. Edit it to update the site; never put names, places or case details in it.
- `public/_headers` sets security and cache headers on Cloudflare.
- `public/fonts/` holds the self-hosted fonts (no Google Fonts, for visitor privacy).

Every push to `main` goes live on brujula.org.mx automatically.

## Payments

`src/worker.js` runs on the same Cloudflare Worker and creates Stripe Checkout Sessions. Keys are Cloudflare secrets, never committed. See [STRIPE_INTEGRATION_TODO.md](STRIPE_INTEGRATION_TODO.md).
