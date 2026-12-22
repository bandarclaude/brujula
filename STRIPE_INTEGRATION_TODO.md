# Stripe integration: what's left to do

The site runs on a Cloudflare Worker. Stripe's embedded payment form ("Checkout form", `ui_mode: "form"`) loads on the donate page, and the Worker creates the Checkout Session with your secret key. No keys live in this repository.

## Values to Replace

None. The amount, currency (USD, MXN, EUR) and frequency come from the donate form on the site, so there are no `price_...` IDs to fill in.

**Files with the Checkout Session call:**
- [src/worker.js](src/worker.js)

| Field | Current value | Notes |
|-------|---------------|-------|
| mode | `payment` for "Una vez", `subscription` for "Mensual" | Chosen by the donor on the form. |
| return_url | `https://brujula.org.mx/dona?session_id={CHECKOUT_SESSION_ID}` | The site shows "Gracias" or "not completed" based on the session status. |
| line_items | One item with `price_data` (amount × 100 in the chosen currency; monthly items add `recurring.interval = month`) | Limits: USD/EUR 1–10,000; MXN 20–200,000. |

## Configured Parameters

These come from Checkout Studio and are set exactly as given.

**Files containing these parameters:**
- [src/worker.js](src/worker.js) (server)
- [public/index.html](public/index.html) (client: Stripe.js Dahlia, `initCheckoutFormSdk`, appearance, `createForm({layout:'expanded'})`)

| Parameter | Value |
|-----------|-------|
| ui_mode | form |
| billing_address_collection | auto |
| phone_number_collection | `{ enabled: false }` |
| automatic_tax | `{ enabled: false }` |
| payment_method_collection | always (monthly gifts only, as Stripe requires) |
| submit_type | auto (one-time gifts only; Stripe rejects it on subscriptions) |
| integration_identifier | custom_embedded_web_0001 |
| API version | 2026-03-25.dahlia |

## Setup (you do this once, in Cloudflare)

1. Stripe Dashboard → Developers → API keys. Copy the **Publishable key** (`pk_...`) and the **Secret key** (`sk_...`). Start with the **test** keys.
2. Cloudflare → Workers & Pages → **brujula** → **Settings** → **Variables and secrets** → **Add**:
   - `STRIPE_PUBLISHABLE_KEY`: type *Text*, value `pk_...`
   - `STRIPE_SECRET_KEY`: type *Secret*, value `sk_...`
3. Click **Deploy**. Never paste the secret key into chat, email or GitHub.

## How it works

1. A donor picks the amount, currency and frequency, then presses the pay button.
2. The page calls `POST /api/create-checkout-session` on the Worker, which asks Stripe for a Checkout Session and returns its `client_secret`.
3. The page loads Stripe.js from `js.stripe.com` (only at that moment) and mounts Stripe's form. Card numbers only ever go into Stripe's iframe.
4. After paying, Stripe returns the donor to `/dona?session_id=...`, and the page asks `GET /api/session-status` to show "Gracias".

## Turning payments on

- **Private test:** open `https://brujula.org.mx/dona?prueba=3tffB1yv`. A yellow "MODO PRUEBA" badge appears and the pay button opens Stripe's form. `?prueba=off` turns it off. With test keys, use card `4242 4242 4242 4242`, any future date and any CVC. Other test cards: https://docs.stripe.com/testing
- **Public:** `PAY.live` is `true` in `public/index.html`, so everyone can donate once the keys are set. Set it to `false` to pause donations.

## Next steps

- Switch to the **live** keys in Cloudflare after the test works. Stripe must have finished verifying the account first.
- Optional: add a Stripe webhook for `checkout.session.completed` so the site's figures (`public/site-data.json` → `gifts`) can be updated automatically. For now, copy totals from the Stripe Dashboard by hand.
- Monthly donors can cancel by writing to brujula.familia@gmail.com; you cancel in the Stripe Dashboard → Subscriptions. (Stripe's customer portal can be added later.)

## Resources

- https://support.stripe.com
- https://docs.stripe.com/mcp

## Monthly gifts: self-service cancel

`/api/manage` sends donors to Stripe's customer portal login page (they sign in with the email they gave with).
The Worker creates a portal configuration with the login page turned on the first time it is needed.
After a monthly gift, the thank-you receipt links to `/api/manage?session_id=...`, which opens the portal for that donor directly.
If the Stripe key can't do this (a restricted key needs "Customer portal: write" and "Checkout Sessions: read"), the page asks the donor to email brujula.familia@gmail.com instead.
