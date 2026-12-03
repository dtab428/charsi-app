# Marketplace database

Listings, offers and inquiries live in Postgres. The app reads the
connection string from `DATABASE_URL` and nothing else — no credential is
ever pasted into code or docs.

## Provisioning (Dan)

1. In Vercel: open the charsi-app project → **Storage** → install the
   **Neon** integration → create a database → **Connect a Project** and
   pick charsi-app with Production and Preview checked. Vercel injects
   `DATABASE_URL` automatically.
2. Manual alternative: create a database in the Neon Console, copy its
   connection string, and paste it into Vercel → Settings → Environment
   Variables as `DATABASE_URL` (Production + Preview), then redeploy.
3. Apply the migration once: open the Neon SQL Editor, paste
   `db/migrations/001_marketplace.sql` and run it. It is safe to run twice.
   Slice 2 adds two more, applied the same way and in order:
   `db/migrations/002_price_history.sql` (daily sold-price cache) and
   `db/migrations/003_favorites.sql` (favorite last-seen timestamps,
   alert-email settings, sent-alert log). 003 must run after 001 — its
   `listing_alerts` table references `listings`.
4. Optional demo data for local review: run `db/seeds/001_demo.sql` the
   same way. Do not run it against production — the sellers and prices are
   fake.

Until `DATABASE_URL` is set, the marketplace pages and APIs answer with a
clear "database not configured" message and setup instructions instead of
pretending to work. Collections and wishlists are unaffected — those still
use Upstash Redis when it is configured, or local files otherwise.

## Files

- `migrations/001_marketplace.sql` — `listings`, `offers`, `inquiries`.
- `migrations/002_price_history.sql` — `price_history`: one cached sold-price row per print per day (median, p25, p75, sale count, source). Written only by the price refresh job.
- `migrations/003_favorites.sql` — `favorite_last_seen` (per-user "new since last visit" timestamps), `user_alerts` (opt-in alert email), `listing_alerts` (sent-alert log so the cron never mails the same listing twice).
- `migrations/006_ebay_alerts.sql` — `ebay_listing_alerts` (which eBay items a user was emailed about), `ebay_favorite_checks` (last eBay search per favorite). Applied in the Neon SQL Editor, same as the others.
- `migrations/007_ebay_verify.sql` — `import_verifications` (one description-token code per imported eBay listing: `listing_id`, `user_id`, `code`, `status`, `created_at`, `verified_at`). Applied in the Neon SQL Editor, same as the others; until it is applied the verify route answers 503 and listings show as unverified.
- `seeds/001_demo.sql` — three demo Fossil Dragonite listings, fake sellers.
