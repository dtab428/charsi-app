-- Charsi platform, slice 14 — sell-anything catalog (spec §16.3).
-- Apply after db/migrations/021_slice13_live_drops.sql (or after 016
-- when the unmerged slices land — every statement here is independent
-- of the other slices' migrations).
-- In the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS / IF EXISTS.
-- No real user data is created here.
--
-- listings.product_type: what the listing sells — 'card' (the default,
-- every listing that exists today) or 'digital_download', 'license_key',
-- 'physical_item', 'service'. Same listing model, same checkout, same
-- storefront: cards stay the default vertical (pokemon_cards, §19.3)
-- and the catalog stops being Pokémon-only.
--
-- listings.title: the seller's title for a non-card listing (required
-- there — a download or a service has no card name to show). Null for
-- cards, which show the card name instead.
--
-- listings.product_details (JSONB): the minimal type-specific data —
-- digital_download {downloadUrl, fileName?}, license_key {licenseKey},
-- physical_item {shippingNotes?}, service {serviceIncludes}. Cards
-- store {} — they carry grade/cert/photos already. The license key /
-- download URL is NEVER selected by the public listing reads
-- (LISTING_COLS in marketplace-store.ts leaves product_details out on
-- purpose): only the payment-confirmed delivery path reads it
-- (getListingProductDetails), and only the buyer of a paid order ever
-- sees the delivered value, on their own order page.
--
-- listings.card_id becomes nullable: a non-card listing has no card.
-- The store writes NULL there and coerces it back to "" for the
-- card-only code paths. print_slug stays NOT NULL with "" for
-- non-cards.
--
-- listings.kind gains 'other': a non-card listing is neither raw nor
-- graded. Card listings keep 'raw' / 'graded' exactly as before.
--
-- product_deliveries: one row per paid order that delivers a file or a
-- key. Written ONLY by the payment-confirmed webhook path
-- (deliverProductPurchase, src/lib/product-delivery.ts) — never before
-- payment confirms, never twice for the same order (order_id is the
-- primary key, and the insert is ON CONFLICT DO NOTHING). Physical
-- items and services have no delivery row: the item ships, or the
-- seller coordinates with the buyer.

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS product_type TEXT NOT NULL DEFAULT 'card'
    CHECK (product_type IN ('card', 'digital_download', 'license_key', 'physical_item', 'service'));

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS title TEXT;

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS product_details JSONB NOT NULL DEFAULT '{}'::jsonb;

-- A non-card listing has no card. (Dropping NOT NULL is a no-op when
-- run twice.)
ALTER TABLE listings ALTER COLUMN card_id DROP NOT NULL;

-- A non-card listing is neither raw nor graded. The 001 check was
-- created inline, so Postgres named it listings_kind_check; drop it
-- only if it is there, then re-add it with 'other' included.
ALTER TABLE listings DROP CONSTRAINT IF EXISTS listings_kind_check;
ALTER TABLE listings ADD CONSTRAINT listings_kind_check
  CHECK (kind IN ('raw', 'graded', 'other'));

CREATE INDEX IF NOT EXISTS listings_product_type_idx ON listings (product_type, status);

CREATE TABLE IF NOT EXISTS product_deliveries (
  order_id UUID PRIMARY KEY REFERENCES orders (id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  product_type TEXT NOT NULL CHECK (product_type IN ('digital_download', 'license_key')),
  delivery_url TEXT,
  delivery_key TEXT,
  delivered_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS product_deliveries_listing_idx ON product_deliveries (listing_id);
