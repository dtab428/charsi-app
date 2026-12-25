-- 043_saved_payment_methods.sql — saved cards for the server
-- subscription (Dan Dec 25, 2026, ~03:50am): the subscribe flow
-- offers "enter a new card" or "pick a saved card", and saved cards
-- are manageable (add, remove, set default) from the billing page.
--
-- Numbered 043: the community-nicknames branch staged
-- 041_card_aliases.sql first (unmerged at write time), and the
-- social-connections merge was told to take 042 next — so this
-- takes 043. Verified against main live before merging; renumber
-- if 043 is taken by then.
--
-- What Charsi stores: ONLY the Stripe payment-method id plus the
-- display fields Stripe returns (brand, last4, expiry month/year).
-- Card numbers never touch Charsi — the card is collected by
-- Stripe.js (Payment Element) against a SetupIntent, confirmed in
-- the browser, and the resulting payment-method id is what the API
-- records. Stripe is the source of truth for the card; this table
-- is the display cache + the default marker.
--
-- One Stripe Customer per user (stripe_customers, migration 009)
-- owns the payment methods, so a card saved at checkout is the same
-- card the subscription can use, and vice versa. The subscription
-- creation path (server-subscription.ts) now reuses that customer
-- instead of creating a fresh customer per guild.
--
-- Free-only rule (Dan Dec 25 ~03:51am): this uses Stripe's own
-- machinery only — SetupIntent + PaymentMethod + Customer, all part
-- of Stripe's no-monthly-fee pricing (per-transaction fees only).
-- No paid third-party service is introduced anywhere in this flow.
--
-- Safe to run twice: IF NOT EXISTS throughout.

CREATE TABLE IF NOT EXISTS saved_payment_methods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  stripe_customer_id TEXT NOT NULL,
  stripe_payment_method_id TEXT NOT NULL UNIQUE,
  brand TEXT,
  last4 TEXT NOT NULL,
  exp_month SMALLINT,
  exp_year SMALLINT,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS saved_payment_methods_user_idx
  ON saved_payment_methods (user_id, created_at DESC);

-- One default card per user, enforced by the database, not just code.
CREATE UNIQUE INDEX IF NOT EXISTS saved_payment_methods_one_default_idx
  ON saved_payment_methods (user_id) WHERE is_default;
