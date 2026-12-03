# Marketplace — slice 1

Branch `marketplace/slice-1`, off `main` at `8ae0309`. Nothing touches `main`;
Dan reviews with Cursor first, and Vercel builds a preview per push. This
slice was rebuilt fresh in the repo — the staged files from November are not
used and were never read for this work.

## What slice 1 does

- **Prints are first-class.** A print is one card plus one edition/finish,
  keyed `<cardId>::<slug>` — e.g. `fossil-4::1st-edition-holo`. Search still
  returns one result per card; the buyer picks the print in the UI; the
  listing stores the exact print. See `src/lib/prints.ts`.
- **Listings.** A seller lists a copy from My Collection in one click
  ("List this copy" on a collection tile): price, notes, quantity. The
  server reads the collection entry, so a listing can never describe a card
  the seller does not hold. Listings are browsable at `/listings`, shown on
  the card page ("For sale on Charsi"), and manageable from `/account`.
- **Make an offer / contact seller.** Buyers can offer a price or message
  the seller. Accepting an offer reserves the listing and declines the other
  open offers. There is no messaging yet — the inquiry reply hands the buyer
  the seller's Discord name.
- **Stripe, test mode only.** The client refuses to start unless
  `STRIPE_SECRET_KEY` starts with `sk_test_`; a live key is treated as
  misconfiguration. `POST /api/checkout` opens a test Checkout page. No real
  money moves and no order is recorded yet.
- **Account page** with the seller's listings and offers, Stripe test-mode
  status, and order history from clearly-labelled demo data
  (`src/lib/seed-orders.ts`).

## What slice 1 does NOT do

- No real checkout: no webhook, no order record, no marking a listing sold.
  That is slice 3.
- No inventory reservation: a listed copy stays in the seller's collection
  until it sells. Overselling the same copy twice is possible until the
  reservation work lands.
- No seller onboarding, payouts, or Stripe Connect. That is slice 2.
- No eBay import. That is slice 4.
- No photo uploads. Listing photos are the catalog scans for now.
- No build-time print catalog. Edition data still comes from the live price
  feed: the prints listed for a card are the ones the feed reports. A
  catalog that enumerates one row per print is the follow-up to this slice.

## Files

- `src/lib/prints.ts` (+ test) — print identity.
- `src/lib/db.ts` — Postgres via `DATABASE_URL`; 503 with setup steps when
  it is not set.
- `src/lib/stripe.ts` — test-mode-only Stripe client.
- `src/lib/marketplace.ts` — listing/offer/inquiry types and validation.
- `src/lib/marketplace-store.ts` — the queries (server only).
- `src/lib/market-guard.ts` — auth / same-origin / rate-limit guards.
- `src/app/api/listings/**` — listings, offers, inquiries.
- `src/app/api/checkout/route.ts`, `src/app/api/stripe/status/route.ts`.
- `src/app/listings/**`, `src/app/account/page.tsx` and the components
  `listings.tsx`, `listing-detail.tsx`, `list-copy-form.tsx`,
  `charsi-listings.tsx`, `cancel-listing-button.tsx`.
- `db/migrations/001_marketplace.sql`, `db/seeds/001_demo.sql`, `db/README.md`.

## Getting it running (Dan)

1. **Database.** Vercel → charsi-app → Storage → install the Neon
   integration → create a database → connect it to charsi-app (Production
   and Preview). Vercel injects `DATABASE_URL` automatically. Then paste
   `db/migrations/001_marketplace.sql` into the Neon SQL Editor and run it
   once. Optional demo listings: run `db/seeds/001_demo.sql` the same way —
   never against production.
2. **Stripe (optional for now).** Stripe dashboard in test mode →
   Developers → API keys → copy the test secret key (`sk_test_…`) into
   Vercel as `STRIPE_SECRET_KEY` (Production + Preview). Without it,
   checkout answers 503 and everything else still works.
3. Push the branch; Vercel builds a preview URL. Review it in Cursor.

## Next slices

- **Slice 2 — Stripe Connect onboarding.** Sellers connect a Stripe Express
  account; store the account id on the seller profile. No charges yet.
- **Slice 3 — Checkout.** Webhook handler, `orders` table, listing → sold
  on payment, idempotency keys. Decide the funds model first (direct charge
  vs hold-until-delivery) with legal input.
- **Slice 4 — eBay import.** Per-user eBay OAuth, Inventory API read,
  title→catalog matching with a human confirm step.
