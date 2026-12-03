# Marketplace — slice 2

Branch `marketplace/slice-2`, off `marketplace/slice-1` at `13bc233`.
Nothing touches `main`; Dan reviews in Grok Build first, and Vercel builds
a preview per push. Slice 1's scope rule still holds: Muse only does what
Dan says, Charsi work on a branch only.

This slice was built by three builders in separate worktrees and merged by
a coordinator — one branch per piece, all merged clean, then verified
together (114/114 tests, build, lint, and a production smoke test).

## What slice 2 does

### 1. Listings filters + pagination

- Server-side pagination on `/listings`: `page` + `pageSize` params,
  page sizes 10/20/50, default 20. **No infinite scroll** — Dan's call.
- Sidebar filters, all as GET params so a filtered view is a shareable
  URL: year printed, set, print/edition, kind (raw/graded), grading
  company + grade, price min/max. Year and set come from the catalog;
  the rest are listing columns. Invalid params fall back to defaults,
  never a 500. The existing `?card=` param still works.
- The listings API (`GET /api/listings`) takes the same params and returns
  `{ listings, total, page, pageSize, totalPages }`. The old
  `limit`/`offset` path still returns exactly `{ listings }`, so the card
  page's "For sale on Charsi" (limit=6) is unaffected.

### 2. Favorites notifications

- **Blue dot — "new since last visit."** Each favorited card on the
  wishlist shows a blue dot + "N new" when active listings appeared for
  it since that user's last visit. Per-user last-seen timestamps live in
  Postgres (`favorite_last_seen`); no last-seen row means everything
  counts as new until the first view, then it is marked seen. The dot is
  personal — what is new for one user is not new for another.
- **Email alerts.** A daily cron checks new listings against every
  user's favorites and sends one summary email per user (Resend, free
  tier, 100/day) — only for users who opted in with an alert email on the
  account page. Discord sign-in carries no email, so the alert address is
  opt-in and stored in `user_alerts`. A `listing_alerts` log means the
  cron never mails the same listing twice. Without `RESEND_API_KEY` the
  cron reports unconfigured and sends nothing.
- Browser push notifications are explicitly **later** — not built here.

### 3. SoldComps recent solds (free tier, live-tested Dec 2)

- `src/lib/soldcomps.ts` calls SoldComps `GET /v1/sold` with the key from
  `SOLDCOMPS_API_KEY`. **Per-print queries only — raw and graded never
  mix in one median** (the live test proved raw 1st Ed holo Dragonite
  median $300 vs PSA 9 median $2,600 for the same card). Without the key
  it returns unconfigured and the section stays empty.
- The card page shows a "recent solds" section for the selected print:
  median, p25–p75 middle half, sale count, date, and the required
  attribution "Sold data by SoldComps.io" with a followed link, plus the
  note "Sold prices are what past listings ended at — not a guaranteed
  price." A few wrong rows still slip into raw results (a non-holo, a
  graded copy, a French copy in the test), so the section shows the
  median and lets the user eyeball the range.

### 4. Daily price history charts (favorites only)

- `price_history` caches one sold-price row per print per day (median,
  p25, p75, sale count, source). A daily cron refreshes **favorited
  prints only** — one fetch per favorited print per day maximum, shared
  across all users watching that print. One user favoriting a card
  unlocks its chart for everyone; the chart grows over time from
  community interest. No backfill of thousands of cards, no bulk
  fetching. The chart reuses the existing `PriceChart` component.

## What slice 2 does NOT do

- **No fee model change.** Dan thought out loud about lower seller fees
  and a buyer/seller fee split, but made no decision. It is recorded
  here as an open design question only — nothing was implemented.
  (See "Open questions" below.)
- No real checkout, no Stripe Connect, no eBay import — those are still
  slices 3/4 from the slice-1 plan, unchanged.
- No browser push notifications (later, if Dan wants them).
- No seller onboarding or payouts.

## Getting it running (Dan)

1. **Migrations.** In the Neon SQL Editor (or Vercel's Query editor —
   the Neon console asked for email verification last time, so the Query
   editor is the fallback), run in order:
   `db/migrations/002_price_history.sql`, then
   `db/migrations/003_favorites.sql`. 003 must run after 001 (its
   `listing_alerts` table references `listings`). All three are safe to
   run twice.
2. **SoldComps key.** Free account at https://www.soldcomps.io (2,000
   credits/month, no card) → copy the key into Vercel as
   `SOLDCOMPS_API_KEY` (Production + Preview). Until then, recent solds
   stays empty and the refresh cron reports unconfigured. Never paste the
   key into code, docs, or chat — it lives only in Vercel env vars.
3. **Resend key.** Free account at https://resend.com → API key into
   Vercel as `RESEND_API_KEY` (Production + Preview), plus optional
   `RESEND_FROM`. Until then, email alerts are off. Caveat: the free
   tier's default sender `onboarding@resend.dev` can only mail the
   Resend account owner's address until a domain is verified — alerts to
   other users need a verified sending domain.
4. **Cron.** Set `CRON_SECRET` in Vercel (any long random string) and add
   the two daily schedules — `vercel.json` already carries them
   (`/api/cron/favorites-alerts` 08:00 UTC, `/api/cron/refresh-prices`
   09:00 UTC). Without the secret, both cron routes answer 503.
5. Push the branch; Vercel builds a preview URL. Review it in Grok Build.

## Credit budget (SoldComps free tier)

- The cron asks for `limit=10` because SoldComps stats cover every
  matching sale regardless of limit: **30 credits per search** (20 +
  10), not 70 at the default 50. The free tier is 2,000 credits/month,
  so about **66 searches a month** — a daily refresh can afford about
  two searches a day (~60 credits/day, ~1,800/month).
- The refresh job therefore refreshes at most 2 prints per run,
  stalest first (see `MAX_REFRESH_PER_RUN` in `price-history.ts`):
  charts stay daily-fresh while the favorite set is small and degrade
  gracefully as it grows, instead of blowing the month's credits. The
  200-print cap is only an outer safety bound on enumeration. Worth
  watching on the SoldComps dashboard.

## Known limitations

- `price_history` has no grade dimension: a print favorited both raw and
  graded shares one daily row — whichever is enumerated first that day
  wins. A grade column would need a future migration.
- On a card URL with no printing segment, the solds sections show the
  default `"normal"` print, while the client-side picker may resolve a
  different active print. The sections hide while the picker asks "which
  printing?", but a single-variant non-normal card (e.g. holo-only) can
  mismatch until its URL carries the printing slug. Fixing that properly
  needs the server to know the feed's default print.
- Cron jobs on Vercel's free tier run at most once a day — which is all
  slice 2 needs.
- The migrations have never run against a real database in this VM (no
  Postgres here); they were verified by review against the 001 pattern
  and will be run in Neon per the steps above.

## Feature 2 — ownership verification on eBay import (Dec 3)

v1 is a description-token check and a trust badge, **not** a publish
gate. When a seller imports an eBay listing, the draft review page
offers a "Verify you own this listing" panel: Charsi issues a code
(`CHARSI-` + 6 unambiguous alphanumerics, no 0/O/1/I), the seller adds
it to their eBay listing description and clicks Check now. Charsi
re-fetches the listing through Browse `getItemByLegacyId` and looks
for the code in the description (case-insensitive, word-boundary
aware — a code inside a longer word does not match; description only,
never the title). Match → "Verified owner" badge on the listing
detail, for everyone to see. Miss → stays unverified with a plain
message and a retry. Codes expire after 7 days; an expired code needs
a fresh one. The draft + own-photo rule is still the only publish
gate — a hard gate would block legitimate imports where the seller
cannot edit the description (e.g. an auction about to end). Making it
a gate later is a product decision for Dan.

Description availability was verified before building: eBay's
`getItemByLegacyId` returns the listing `description` when the call
asks for `fieldgroups=PRODUCT` — that field group is what carries
`description` in the response. The check fetches with
`withDescription: true`; the plain import fetch does not, so it
carries no description. `src/lib/ebay-import.ts` gained a
`description` field on `EbayItem` and the `withDescription` option on
`fetchEbayItem`.

- `db/migrations/007_ebay_verify.sql` — `import_verifications`: one
  row per listing (`listing_id` PK, `ON DELETE CASCADE`), `user_id`,
  `code`, `status` (`pending`/`verified`/`expired`), `created_at`,
  `verified_at`. Apply in the Neon SQL Editor; until it is applied
  the verify route answers 503 and listings show as unverified.
- `src/lib/ebay-verify.ts` (+ test) — code generation, expiry,
  description matching, the eBay re-fetch check, the seller-only
  guard, and the `import_verifications` reads/writes.
- `src/app/api/imports/ebay/verify/route.ts` — POST `{ listingId }`
  issues/returns the code; POST `{ listingId, check: true }` runs the
  check. `guardWrite`, seller-only.
- `src/app/listings/[id]/page.tsx`, `src/components/listing-detail.tsx`
  — the verify panel (seller, eBay imports — draft and live, so a
  listing published unverified can still be verified later) and the
  "Verified owner" badge next to the seller name.

### Follow-up (NOT built): per-user eBay OAuth verification

The stronger path is per-user eBay OAuth: register a RuName in the
eBay developer portal, request Trading/Inventory API scopes, have the
seller connect their eBay account, store the refresh token per user
encrypted at rest (no such pattern exists in the repo yet), and match
the eBay seller name from the Account/Trading API against the
importing user. That needs Dan: portal work + connecting his eBay
account. It replaces the description token rather than layering on
it — the token check stays as the no-portal fallback.

## Open questions (not built)

- **Fee model.** Lower seller fees than eBay's ~13.75%, or a
  buyer/seller fee split? Dan was thinking out loud; no decision. This
  needs a decision (and the tax question — Dan knows tax has to be
  charged) before any code.
- **The killer feature.** Dan is still hunting for the one thing that
  makes Charsi obviously different from eBay / PriceCharting / Card
  Ladder. The favorites alerts + per-print solds + price history in this
  slice are the current best candidates; the search continues.

## Files

- `src/lib/listing-filters.ts` (+ test) — pure filter/pagination param
  parsing and page math.
- `src/lib/marketplace-store.ts` — `listListingsPage()` (count + paged
  select, year/set via catalog candidate ids). `listListings()` untouched.
- `src/app/listings/page.tsx`, `src/components/listings.tsx` — filter
  sidebar, paginated grid, `Pagination` controls.
- `src/app/api/listings/route.ts` — filter + page/pageSize params.
- `db/migrations/003_favorites.sql` — `favorite_last_seen`,
  `user_alerts`, `listing_alerts`.
- `src/lib/favorites-store.ts` (+ test) — new-listing counts, mark seen,
  alert settings, cron helpers.
- `src/lib/email.ts` (+ test) — Resend client; unconfigured without a key.
- `src/app/api/favorites/new/route.ts`, `src/app/api/favorites/seen/route.ts`,
  `src/app/api/alerts/email/route.ts` — favorites + alert settings APIs.
- `src/app/api/cron/favorites-alerts/route.ts` — daily email alerts.
- `src/components/collection.tsx` (wishlist view), `src/app/account/page.tsx`
  (alert-email settings) — blue dots + opt-in form.
- `db/migrations/002_price_history.sql` — `price_history` cache.
- `src/lib/soldcomps.ts` (+ test) — per-print SoldComps queries, never
  mixing raw and graded.
- `src/lib/price-history.ts` (+ test) — cache reads, once-a-day refresh,
  favorited-prints enumeration.
- `src/app/api/cron/refresh-prices/route.ts` — daily price refresh.
- `src/components/recent-solds.tsx`, `src/components/price-history-chart.tsx`
  — card-page sections (cache only, never live-fetch on view).
- `src/app/card/[id]/[[...printing]]/page.tsx`, `src/components/card-page.tsx`
  — sections wired in after "For sale on Charsi".
- `src/lib/collection-store.ts`, `src/lib/market-guard.ts` (slice-2 base)
  — shared `listAllInBucket()` and `cronGuard()`.
- `vercel.json` — the two daily cron schedules. `package.json` — the five
  new test files added to the `test` script. `.env.example` —
  `RESEND_API_KEY`, `RESEND_FROM`, `SOLDCOMPS_API_KEY`, `CRON_SECRET`.
- `db/README.md` — 002/003 documented.
- `db/migrations/006_ebay_alerts.sql` (feature 1) — `ebay_listing_alerts`,
  `ebay_favorite_checks` for the eBay pass in the favorites-alerts cron.
- `db/migrations/007_ebay_verify.sql` (feature 2) — `import_verifications`
  for eBay import ownership codes. `src/lib/ebay-verify.ts` (+ test),
  `src/app/api/imports/ebay/verify/route.ts`, the verify panel + badge
  in `src/components/listing-detail.tsx`.

## Verification

- `npm test`: **114/114 pass** (75 existing + 11 filters + 12
  notifications + 16 solds).
- `npm run build`: passes; all new routes in the table.
- `npm run lint` and `npx tsc --noEmit`: clean. (The `LayoutProps`
  error the builders saw in `tsc` was pre-existing build-artifact noise —
  it disappears once the build generates `.next/types`.)
- Production smoke test (no DB, no keys): `/api/listings` → 503 with
  setup instructions; both cron routes → 503 unconfigured;
  `/listings`, `/wishlist`, `/account` → 200; card page
  `/card/base3-4` → 200 with the "No recent sold data yet" empty state
  and the SoldComps attribution.
- Not verified here: migrations against real Postgres, the cron jobs
  end-to-end (needs keys + Vercel schedule), email delivery (needs a
  Resend key + verified domain for non-owner recipients), live
  SoldComps fetching from the app (the API itself was live-tested Dec 2
  and passed).
