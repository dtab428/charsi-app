# Social connections + claim queue (spec §36)

Dan, Dec 25, ~01:20am EST: a user signs up with Discord but can connect
their Instagram, Facebook, X, eBay, and Reddit accounts. Charsi should
(a) import that person's listings from those platforms onto Charsi, and
(b) collect cards being sold on Instagram, X, Reddit, Facebook, and eBay —
the untapped markets — so those sales live on Charsi too. If a found
listing/sale matches a connected Charsi account, it goes into that
account. If the seller is NOT registered with Charsi, NEVER create a
listing on their behalf — instead a claim system: the seller can claim
those listings on Charsi's side.

This doc is the design. Phase 1 (this build) ships what works without new
keys; Phase 2 is the keyed part, listed with its exact key/approval needs.

## 36.1 Identity: one user, many handles

Charsi identity IS Discord (`users.id` is the Discord user id, migration
018). Social identities link onto that one row — never a second account.
Migration 018 already reserved `users.linked_identities` JSONB for this
("future chat identities ... link onto this same user"); Phase 1 supersedes
it with a real table, `connected_accounts` (migration 046), and leaves the
JSONB column untouched for compatibility.

`connected_accounts`:
- `user_id` — the Discord id. `provider` — reddit | instagram | x |
  facebook | ebay. `handle` — normalized (lowercased, `@` stripped,
  `u/` stripped for Reddit), unique per provider across the platform:
  one handle belongs to one Charsi user; a second user connecting the
  same handle gets an error (first claim wins; disputes go to Dan).
- `status` — `pending` | `verified` | `failed`. `claim_code` —
  `CHARSI-XXXXXX`, generated at connect time. `verified_at`,
  `last_checked_at`, `connected_at`.

No OAuth tokens are stored anywhere in Phase 1. There is no token
custody decision yet, and storing user OAuth tokens in Neon plaintext
would be the wrong default. Verification is by claim code (below), not
by keeping a login.

## 36.2 Verification: prove you own the handle

The only proof that counts is something only the account owner can do:
put the claim code somewhere public on that account, and let Charsi read
it. Per provider, Phase 1:

| Provider | Public read available? | Phase 1 verification |
|---|---|---|
| reddit | Mirror (arctic-shift) is dead from our network (301/empty, and the Trades-tab feed already 500s on it); reddit.com JSON is 403 anonymous. Official Reddit API (free app, client-credentials) reads it. | Claim code in the Reddit profile description, checked via the official API **once `REDDIT_CLIENT_ID` + `REDDIT_CLIENT_SECRET` exist**. Without them: stays `pending`, claims go to admin review. |
| ebay | Public seller page `ebay.com/usr/{name}` reads without a key (best-effort; eBay may wall it). | Existence check only — proves the username exists, not ownership. Ownership stays `pending`; claims go to admin review. |
| x | X oEmbed is dead (301/empty); the API is paid. No public read. | No automatic verification in Phase 1. Claims go to admin review. |
| instagram | oEmbed needs a token since 2023. No public read. | Same as X. |
| facebook | Graph API needs an app + token. No public read. | Same as X. |

Admin review (Phase 1 backstop): a claim on an unverified connection
lands as `pending_review`. Dan approves or denies it on `/claims`
(gated by `ADMIN_DISCORD_USER_ID`, the same convention as the admin
panel). Dan knows these sellers; manual review is the safe default
until the keyed checks exist.

## 36.3 Finds and the claim queue — the hard rule

`social_finds` — one row per post Charsi has seen offering a card for
sale on a social source. Unique on `(source, source_post_id)`: the same
post found twice is one row, forever. Fields: source, source_post_id,
source_url, author_handle, author_user_id (set only when auto-matched
to a VERIFIED connection), card_id (nullable — an unmatched find is
still a find), title, price_cents (nullable — priceless finds are Best
Offer, same as Discord), status
(`unclaimed` | `claimed` | `pending_review` | `dismissed` |
`expired`), claimed_by, claimed_at, listing_id (the draft a claim
created), raw JSONB (the source payload, for audit), found_at.

**The hard rule, tested:** a find becomes a listing ONLY through a
claim, and only in two cases:
1. The claimer is the Charsi user whose VERIFIED connected account
   matches the find's author handle (case-insensitive), or
2. Dan (admin) approves a `pending_review` claim.
An unregistered seller never gets a listing created on their behalf, by
any path. An unclaimed find is never a listing, never attributed to
anyone, and never shows in the marketplace. The claim creates a DRAFT
(`status: "draft"`, `source: <platform>`, `originRef: <post URL>`,
`origin: "auto"`, via the same `createListing` the Discord import
uses) under the claimer's Discord id — they review and publish it like
any Discord draft. Unmatched finds (no card identified) stay
unmatched until the claimer picks a card on review, same as Discord.

Claim notifications (slice 22 seam, no duplicate system): two new
`NotificationType`s — `claim_available` (a find matched your verified
account) and `claim_confirmed` (your claim created a draft) — emitted
through the existing `emitNotification`, one event → one row → fan out.
The claim queue itself lives at `/claims`: search finds by handle,
claim your matched finds, see your claims, paste a link to add a find,
and (admin only) the review queue. Account linking lives in the
Account page ("Connected accounts" section): connect a handle, see the
claim code, verify, unlink. Admin review (`reviewClaim`) resolves the
original claimer's identity from the `users` table itself — the draft
is created under the seller, never under whoever clicked approve.
The claim decision itself is pure and unit-tested (`decideClaim` /
`decideReview` in `src/lib/social-finds.ts`): verified match → draft
at once; anything else → `pending_review`, nothing created.

## 36.4 Collectors — one per source, polite by construction

Framework (`src/lib/social-collectors.ts`): one runner per source —
`runRedditCollector(deps)` / `runEbayCollector(userIds, deps)` — each
fetching a small batch, mapping posts to finds through the shared
matcher, storing via `storeSocialFind`, and writing a run row to
`social_collector_runs` (started/finished, fetched, new finds, matched,
sales recorded, error, status ok/failed/walled). `runSocialCollectors`
runs both and returns both outcomes. Deps are injectable throughout so
the collectors test without a network or a database. A wall (429/403/
5xx) is recorded on the run and the collector backs off — never hammer
a walled source (eBay already bot-walled the scanner twice; same
lesson applies to X/Instagram).

Phase 1 collectors:
- **reddit** — reuses the existing `recentTrades()` mirror fetch plus
  `reddit-import` matching (card + price + attributes). Adds the
  official-API transport when `REDDIT_CLIENT_ID`/`REDDIT_CLIENT_SECRET`
  are set. Polls r/pkmntcgtrades (the list is a constant; more
  subreddits later). Sold detection is conservative: a post whose
  title/body carries a `[sold]` marker (or equivalent) AND a matched
  card AND a price is recorded as a sale through the slice-18
  normalizer (`storeCanonicalSales`, source `reddit`, deduped by
  `(source, source_item_id)` like every other source) — watching IS
  collecting. A mere listing is a find, never a sale.
- **ebay** — connected eBay accounts only: Browse search by seller
  (`filter=sellers:{username}`) on the existing eBay app token
  (already configured for the market feed). One seller search per
  connected account per run, max 5 accounts/run, 1s between calls.
  Active listings become finds only — sold detection stays with the
  SoldComps leg, so the same sale is never counted twice.
- **discord** — already done (import pipeline, PR #70). The framework
  lists it as a completed source; nothing new is built for it.
- **x / instagram / facebook** — NO automated collector in Phase 1:
  no free public read, no keys. Covered instead by link-fed intake
  (§36.5) and Phase 2 (§36.6).

Cron: Vercel Schedule `social-collectors`, every 30 minutes,
`/api/cron/social-collectors`. Small batches by design; the run table
makes a dead collector obvious (the "never lose eyes" rule).

## 36.5 Link-fed intake — capturing X/Instagram sales TODAY

A user (or Dan) pastes a post URL — X, Instagram, Facebook, Reddit,
eBay — into the `/claims` page form (POST `/api/social-finds`). The
server parses the source + post id from the URL (`parseSocialUrl`) and
stores an unclaimed find. No fetch of the post body is attempted for
X/IG/FB (nothing readable without keys); the URL is the evidence, and
the submitter supplies the card + price when they know them (optional
`cardId` + `priceCents` fields) — otherwise the find waits unmatched
until the claimer picks the card on draft review.
This is how Dan captures a sale he sees on X or Instagram right now,
with zero keys: paste the link, it becomes a claimable find, and the
seller claims it on Charsi's side. Every link-fed find feeds the same
store and the same claim flow as a collected one.

## 36.6 Phase 2 — what needs keys, whose approval

| Need | Key / approval | What it unlocks |
|---|---|---|
| Reddit app | Dan creates a free app at reddit.com/prefs/apps (read-only, client-credentials); `REDDIT_CLIENT_ID` + `REDDIT_CLIENT_SECRET` in Vercel (Production + Preview) | Reliable Reddit collector + claim-code verification via profile description |
| X API | X Developer Basic, $200/mo (Dan's spend decision) — `X_BEARER_TOKEN` | Automated X collector + claim-code verification via bio/post read |
| Instagram Graph | Facebook app + Instagram Business/Creator account + app review (Dan's accounts) — `INSTAGRAM_ACCESS_TOKEN` | Automated Instagram collector + verification |
| Facebook Graph | Same Facebook app — `FACEBOOK_ACCESS_TOKEN` | Facebook/Marketplace collector + verification |
| eBay developer | Already configured (market feed app token) — nothing new | Seller-filter search is Phase 1; full seller sync (orders, sold) is Phase 2, no new key |
| OAuth token custody | Dan's call: whether Charsi stores user OAuth refresh tokens (encrypted) to act on their behalf (auto-import, auto-post) | True auto-import from connected accounts; Phase 1 deliberately stores NO tokens |

Until those exist, X/Instagram/Facebook collection is link-fed only, and
their verification is admin review. Nothing in Phase 2 changes the hard
rule (§36.3): no listing on behalf of an unregistered seller, ever.

## 36.7 What this deliberately does NOT build

- No OAuth login with X/Instagram/Facebook/Reddit (no token storage,
  no provider apps) — connect is handle + claim code in Phase 1.
- No auto-posting to any platform, no sync-back (marking the original
  post sold when it sells on Charsi) — Phase 2, after the collectors
  prove themselves.
- No second notification system — events go through slice 22's feed.
- No reputation import yet (Dec 22 decision: Facebook/Marketplace,
  Reddit, eBay reputations aggregate into a starting reputation) —
  the connected accounts are the identity half of that; the
  reputation half is a separate build.
- No scraping of X/Instagram/Facebook HTML — walled, ToS-hostile, and
  the lesson from the eBay scanner is not to hammer sources that
  fight back.

## 36.8 Phase 1 — what shipped (branch `social-claims`)

- `db/migrations/046_social_connections_claims.sql` — `connected_accounts`, `social_finds`, `social_collector_runs`. Staged copy at
  `~/workspace/neon-migrations-apply/046_social_connections_claims.sql` — **NOT applied** (only the parent can apply Neon migrations).
  Note: this build renumbered twice — 036 → 037 (ticket automation took 036 on main, PR #73), then 037 → 046 (slice-18C took 037 on main, PR #75; backfill took 038, PR #76). In-flight numbers at merge time: 039 subscription-cancel, 040 fake-watch, 041 card aliases, 042 rich-alert image URL, 043 wishlist digest, 044 seller Discord username, 045 sample orders. 046 was the next free number; merge order decides if any of those land first.
- `src/lib/social-accounts.ts` — provider registry, `normalizeHandle`, `generateClaimCode`, `parseSocialUrl`, `connectAccount` (returns
  `{account} | {error}`), `getConnectedAccount` (one of the user's own, by provider + handle), `unlinkAccount(userId, accountId)`,
  `verifyAccount(userId, accountId)`, Reddit app token + claim-code check, eBay existence check.
- `src/lib/social-finds.ts` — `storeSocialFind` (auto-match only to VERIFIED connections), `claimFind(userId, claimer, findId)`,
  `reviewClaim(adminId, findId, approve)`, `dismissFind(userId, findId)`, `decideClaim` / `decideReview` (pure, tested).
- `src/lib/social-collectors.ts` — Reddit + eBay collectors, `runSocialCollectors`, `canonicalSaleFromSocial` (returns the sale + its
  `printKey`/`scope`/`cardId` for the store call).
- `src/lib/notifications.ts` — two new types only: `claim_available`, `claim_confirmed` (slice 22's system untouched otherwise).
- Routes: `POST/GET/DELETE /api/connected-accounts`, `POST /api/connected-accounts/verify`, `GET/POST /api/claims`,
  `GET/POST /api/social-finds`, `GET /api/cron/social-collectors` (cronGuard, every 30 min — `social-collectors` in `vercel.json`).
- UI: "Connected accounts" section on `/account` (connect + claim code + verify + unlink), `/claims` (queue search, link-fed intake,
  your claims, Dan's review queue).
- Tests: `social-accounts.test.ts`, `social-finds.test.ts`, `social-collectors.test.ts` — 20 tests, all passing (node:test via tsx).
  The hard rule is tested at the decision layer: unverified claims wait on Dan and create nothing; verified claims draft at once.
- Verification status: scoped `tsc` (all Phase 1 files + their import graph) is clean; full-repo `tsc` and `next build` could not run in
  this sandbox — the box was OOM-killed twice (8 GB shared, ~700 MB free at the time). The merge agent should run full `tsc` + build
  on a machine with headroom before merging.
