# Marketplace slice 3 — listing photos, graded cards, and the Reddit import prototype

Branch `marketplace/slice-3`, cut from `marketplace/slice-2`. Main untouched, no merges.

## What it adds

### Listing photos (required)
- A listing cannot be created without photos. The seller uploads their own photos of the actual card/slab (`POST /api/listings/photos`, up to 6, JPEG/PNG/WebP, 700 KB each), and the listing shows those photos instead of the generic card-art placeholder. The placeholder is only a fallback.
- **Storage: Vercel Blob, Hobby free tier** (verified Dec 2026): 1 GB storage, 10 GB data transfer/month, 10,000 simple operations + 2,000 advanced operations/month (each put counts), hard caps — over the cap, Blob is blocked until the 30-day window resets. At 700 KB a photo, 1 GB holds ~1,400 photos. Hobby is non-commercial use. Setup: create a Blob store in Vercel → Storage, connect it to charsi-app, and Vercel injects `BLOB_READ_WRITE_TOKEN`. Until it is set, the upload route answers 503 with setup instructions instead of failing.
- Uploaded photos are orphaned if the listing is never created — the form uploads at submit time, so that window is seconds.
- Listings gained `photos TEXT[]`, `cert_number`, `source` (default `'charsi'`), and `origin_ref` — see `db/migrations/004_listing_photos.sql`. **Run migration 004 in Neon before this code deploys** (listing reads select the new columns).

### Graded cards and cert numbers
- Graded listings keep the grade (PSA 9, etc.) through the listing and detail views, and the detail page shows a "Cert #" row with a link to the grader's cert verification page when a cert number is present.
- **Cert auto-fill:** when a seller uploads a slab photo for a graded card, the cert number is read off the image with Tesseract OCR (server-side, the same engine `/api/identify` already uses — no API key, no extra cost) and pre-fills the cert field. The seller confirms or edits it. `POST /api/ocr` takes the image (≤700 KB) and the company, and answers `{ certNumber }`.
  - OCR limits: it reads printed label text, not handwriting; a blurry, angled, or cropped label misses, and then the seller types the number in. PSA certs are 8 digits; BGS are 10 digits (often with a leading digit the label prints small); TAG certs are 1 letter + 7 digits. The extractor normalizes common OCR confusions (O→0, l/I→1, S→5) and validates the shape per company.
- **Raw cards:** no cert number; condition is required (Near Mint, Lightly Played, Moderately Played, Heavily Played, Damaged — the `WEAR` options already in `src/lib/wear.ts`). A raw collection entry always carries a wear; the listing form asks for one only when the entry has none.

### Official slab photos on the collection page
- For a graded card in the collection, when a cert number is known (typed in, or OCR'd from an uploaded slab photo), the tile shows the grader's own slab photo from the cert lookup instead of generic card art, with the cert number and a "Verify on PSA/TAG/CGC" link. A cert can be added or changed later from the tile itself (PATCH `/api/collection` or `/api/wishlist` with `{ certNumber }`).
- The resolved slab photo is cached on the collection entry (`slabPhotos`), so it isn't re-fetched on every load. A failed lookup keeps the cert and falls back to card art. **Never blocks adding a graded card** — no cert, no photo, still saves.
- **Verified cert patterns (Dec 3, 2026):**

  | Company | Cert page | Server-side image resolution |
  | --- | --- | --- |
  | PSA | `psacard.com/cert/{cert}` | **Yes, via the official public API** `GET https://api.psacard.com/publicapi/cert/GetByCertNumber/{cert}` with `Authorization: bearer <token>`; the response includes `ImageURL` (images.psacard.com). The token is free from a PSA account at psacard.com/publicapi — set `PSA_API_TOKEN`. Without it, lookup link only. The API shape is implemented but not verified live (no token yet). |
  | CGC | `cgccards.com/certlookup/{cert}/` | **No.** Cert pages return 403 / sit behind a Cloudflare bot check (confirmed by direct fetch Dec 3 and by an independent guide noting the same). No public image-CDN pattern could be verified. Lookup link only. |
  | TAG | `my.taggrading.com/card/{cert}` (cert = 1 letter + 7 digits, e.g. P5445154) | **No, not reliably.** The record page is a JS SPA shell with no data; its public detail API returns 403 FORBIDDEN_ACCESS to non-browser clients even with browser headers. Lookup link only. |
  | BGS / SGC | beckett.com/grading/card-lookup, gosgc.com/cert-code-lookup | No official per-cert image endpoint verified. Lookup links only. |

### Listings inherit slab photos
- When a card is listed from the collection, the listing automatically carries over the slab photos resolved from the cert number — real cert pictures on the listing with no re-upload. Seller-uploaded photos still take priority (they come first in the photo order); the generic placeholder is last. A listing shows real slab photos by default whenever they exist.

### Mobile layout
- Filters collapse behind a "Filters (n)" toggle on phones and are always visible on desktop (`FiltersCollapse`); the listings grid is a single column on phones; card titles and prices shrink on small screens; the detail page title is smaller on mobile. No JS framework change — the toggle is one small client component.

## Reddit import prototype (tried, not just noted)

The rails idea, first cut: Reddit first, because the site already reads r/pkmntcgtrades for the trades page.

### How it works
1. **Read-only preview** — `POST /api/imports/reddit { postUrl }` (or the form at `/listings/import`). The post id is pulled from a reddit.com / old.reddit.com / redd.it URL, the post is fetched read-only — first Reddit's public `.json` endpoint, falling back to the same photon-reddit mirror the trades page already uses — and the title is read the way the trades page reads it (`resolveText`, strips the `[H]`/`[W]` brackets, up to 4 cards, group posts refused). Price comes from the first `$` amount in the title or body; pictures come from the post. The preview shows the matches, the price, and a note about anything unclear.
2. **Draft, never auto-published** — confirming creates a listing with `status: 'draft'`, `source: 'reddit'`, `origin_ref: <post URL>`, photos = the post's pictures. Drafts never appear in the public browse (it filters `status = 'active'`); the seller sees them in My listings ("draft — review to publish") and on the listing page.
3. **Review and publish** — the draft page shows the Reddit photos labeled "From Reddit", lets the seller upload their own photos, reprice, and publish. Publishing requires at least one seller-owned photo (an upload or a slab photo — Reddit/Imgur-hosted photos don't count); the publish button stays disabled until then. Discarding cancels the draft.
4. **Sync-back, dry-run** — marking an imported listing sold (`PATCH /api/listings/{id} { status: "sold" }`, seller only) returns the sync-back plan in the response and shows it on the page. The plan is the exact round trip: `POST https://oauth.reddit.com/api/selectflair` (link `t3_<id>`, the subreddit's Sold flair template) then `POST https://oauth.reddit.com/api/comment` (a "Sold on Charsi" comment on the thread). **Nothing is posted in the prototype** — live sync-back needs the seller's own Reddit OAuth (scopes `flair` + `submit`) and the subreddit's Sold flair template id, and no real accounts are connected. The code that would execute it is deliberately not wired; the dry-run proves the mechanics (parse → draft → publish → sold → plan).

### What the prototype proves and what it doesn't
- Proves: a trade post can be read without Reddit auth, its cards/price/photos identified with the existing resolver, a draft created and reviewed, publishing gated on the seller's own photos, and the sold event mapped to the exact Reddit calls.
- Doesn't prove: live Reddit posting (not attempted), the `.json` endpoint's reliability under load (Reddit rate-limits unauthenticated JSON; the photon mirror fallback only covers recent posts), or card identification from photos (the prototype reads cards from the title, like the trades page — multi-card photos are not split apart, and a post whose title doesn't name the card can't be drafted).
- Needs before it goes beyond a prototype: the seller's Reddit OAuth for sync-back, a decision on whether the `.json` endpoint or the mirror is the fetch path, and the sold event wired to real checkout instead of the seller's manual "Mark as sold".

### Listing model notes for the import idea
- `source` (default `'charsi'`) and `origin_ref` (the original post URL) trace an imported listing back to its origin — the sync-back reads `origin_ref`. A future Facebook import would use `source: 'facebook'` the same way.
- Drafts are a real status (`db/migrations/005_draft_listings.sql` rebuilds the status CHECK to include `'draft'`). Status transitions are enforced in `updateListing`: draft → active (publish, needs a seller-owned photo), draft → cancelled, active/reserved → cancelled, active/reserved → sold. Sold and cancelled never change.

## Facebook Marketplace feasibility (investigated, not built)

- **No public API.** Meta's Graph API has no endpoint for reading Marketplace listings, and there is no public Marketplace data API (confirmed by multiple independent guides, Nov 2026). The official routes are narrower: the Commerce Partner / Commerce Platform API is for approved partners pushing and managing *their own* listings, and the Meta Content Library is open only to researchers at academic and qualifying non-profit institutions.
- **Scraping is not a legitimate path.** Third-party "Marketplace APIs" are scrapers behind the scenes; Facebook's terms restrict automated data collection without permission, and scraping risks IP blocks and account restrictions. **No scraper was built.**
- What is legitimately possible:
  - **Manual paste:** the seller pastes their own Marketplace listing URL and Charsi drafts from what the seller provides — no auto-fetch, no scraping. The `source`/`origin_ref` model already supports this.
  - **Commerce Partner program (later, if worth it):** as an approved partner, Charsi could push its own listings *to* Marketplace — the sync direction, not the read direction. Needs a business application and approval.
  - **A browser extension (later):** runs as the user in their own browser. Still a gray area under Facebook's terms for automated extraction, so it would need legal review before any build.
- Bottom line: Reddit import is prototypeable because Reddit has public read endpoints; Facebook import is not, and stays a manual-paste design until a legitimate channel exists.

## Setup checklist for this slice
1. Run `db/migrations/004_listing_photos.sql` and `db/migrations/005_draft_listings.sql` in Neon (Vercel → Storage → Neon → Query editor, one statement at a time — the DO blocks count as one statement each).
2. In Vercel, create a Blob store (Storage → Create → Blob), connect it to charsi-app, and redeploy so `BLOB_READ_WRITE_TOKEN` is injected. Photo uploads 503 until then.
3. Optional: create a free PSA API token at psacard.com/publicapi and set `PSA_API_TOKEN` in Vercel for PSA slab photos. CGC/TAG stay lookup-only.
4. No new cron jobs. No Stripe changes. No emails sent by this slice.

## Tests
`npm test` — new files `src/lib/cert.test.ts`, `src/lib/slab.test.ts`, `src/lib/marketplace.test.ts` (photo ownership), `src/lib/reddit-import.test.ts` (URL parsing, price, print slugs, title reading, the `.json` fetch with a stub), `src/lib/reddit-sync.test.ts` (the sync-back plan shape, dry-run only).
