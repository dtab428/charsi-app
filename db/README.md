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
4. Optional demo data for local review: run `db/seeds/001_demo.sql` the
   same way. Do not run it against production — the sellers and prices are
   fake.

Until `DATABASE_URL` is set, the marketplace pages and APIs answer with a
clear "database not configured" message and setup instructions instead of
pretending to work. Collections and wishlists are unaffected — those still
use Upstash Redis when it is configured, or local files otherwise.

## Files

- `migrations/001_marketplace.sql` — `listings`, `offers`, `inquiries`.
- `seeds/001_demo.sql` — three demo Fossil Dragonite listings, fake sellers.
