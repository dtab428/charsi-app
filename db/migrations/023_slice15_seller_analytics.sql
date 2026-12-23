-- Charsi seller analytics + growth, slice 15 (spec §16.3 + §24).
-- Apply after db/migrations/022_slice14_sell_anything.sql (unmerged) or
-- after 016 on main — every statement is IF NOT EXISTS, so order
-- against the other unmerged slice migrations does not matter. No real
-- user data is created here.
--
-- seller_coupons: one coupon model. A seller creates a code (percent
-- off or a fixed amount off, optional expiry / usage limit); a buyer
-- applies it at checkout (test mode). The checkout route is the ONE
-- place a coupon use is reserved (see src/lib/coupons.ts); the order
-- records the code + discount so the dashboard can count coupon sales.
-- A use is counted when checkout starts, not when payment confirms —
-- if the buyer abandons checkout the use stays spent. That is the v1
-- rule; say so on the dashboard rather than silently reclaiming uses.
--
-- orders.coupon_code / discount_cents / referrer_id: attribution
-- recorded on the order at checkout time, best-effort (see
-- recordOrderAttribution in order-store.ts). A pre-023 database
-- answers as if no coupon or referrer was ever attached — checkout
-- never fails for it.
--
-- referrer_id is the Discord user id of whoever shared the link that
-- brought the buyer (usually the seller themself, via /r/<sellerId>).
-- It is NOT a second account system: the referrer is the same single
-- Discord-OAuth identity every other id in the app is. No separate
-- referral-codes table — the seller's user id IS the code, and it is
-- already public on their listings.
--
-- giveaways / giveaway_entries: a seller runs a giveaway for one of
-- their listings. Entry is one click, one entry per person. The draw
-- picks uniformly at random from the entries (drawGiveaway in
-- src/lib/giveaways.ts is the ONE place a winner is picked) and the
-- winner is recorded on the giveaway row — never re-drawn, never
-- edited. The mechanism is stated plainly on the giveaway page.
--
-- §25 seam (slice 22 wires the notification feed in): coupon use and
-- giveaway wins are the notifiable events this slice creates. Their
-- creation already lives in exactly one place each (coupons.ts
-- reserveCouponUse / giveaways.ts drawGiveaway) with seam comments
-- naming the event types (coupon.used, giveaway.won). No
-- notifications table, feed, or bell is built here.

CREATE TABLE IF NOT EXISTS seller_coupons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id TEXT NOT NULL,
  code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('percent', 'fixed')),
  -- percent: 1–100. fixed: cents off, at least 1.
  amount INT NOT NULL CHECK (amount > 0),
  expires_at TIMESTAMPTZ,
  usage_limit INT CHECK (usage_limit IS NULL OR usage_limit > 0),
  used_count INT NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (seller_id, code)
);

CREATE INDEX IF NOT EXISTS seller_coupons_seller_idx ON seller_coupons (seller_id);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS coupon_code TEXT;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS discount_cents INT NOT NULL DEFAULT 0;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS referrer_id TEXT;

CREATE TABLE IF NOT EXISTS giveaways (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id TEXT NOT NULL,
  listing_id UUID NOT NULL REFERENCES listings (id),
  title TEXT NOT NULL,
  ends_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'drawn')),
  winner_id TEXT,
  drawn_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS giveaways_seller_idx ON giveaways (seller_id);
CREATE INDEX IF NOT EXISTS giveaways_listing_idx ON giveaways (listing_id);

CREATE TABLE IF NOT EXISTS giveaway_entries (
  giveaway_id UUID NOT NULL REFERENCES giveaways (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  entered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (giveaway_id, user_id)
);
