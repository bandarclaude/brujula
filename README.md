# Brújula · brujula.org.mx

Static website for Brújula. No build step: Cloudflare Pages serves the files in this folder as they are.

- `index.html` is the whole site (Spanish first, English toggle).
- `site-data.json` holds every public figure, donation entry and approved testimony. Edit it to update the site; never put names, places or case details in it.
- `_headers` sets security and cache headers on Cloudflare Pages.
- `fonts/` holds the self-hosted fonts (no Google Fonts, for visitor privacy).

Every push to `main` goes live on brujula.org.mx automatically.
