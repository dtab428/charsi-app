-- 009_payments.sql — Charsi payments (feature 4).
-- Apply in the Neon SQL Editor after 001–008, BEFORE the payments code
-- runs: the webhook, checkout and Connect routes answer 503 until these
-- tables exist. Idempotent (IF NOT EXISTS).
--
-- Money model (design Q3): destination charges on the seller's Stripe
-- Connect account — Charsi never holds buyer funds. Charsi stores only
-- Stripe references (account / customer / session / charge ids), never
-- card numbers, bank details, or tax ids.

-- One row per seller (Discord user id). The table is a cache of the
-- Connect account's flags; Stripe is the source of truth and the
-- account page refreshes the flags from the API on demand.
CREATE TABLE IF NOT EXISTS connect_accounts (
  user_id TEXT PRIMARY KEY,
  stripe_account_id TEXT NOT NULL UNIQUE,
  onboarding_status TEXT NOT NULL DEFAULT 'not_started'
    CHECK (onboarding_status IN ('not_started', 'incomplete', 'pending', 'ready')),
  charges_enabled BOOLEAN NOT NULL DEFAULT false,
  payouts_enabled BOOLEAN NOT NULL DEFAULT false,
  details_submitted BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per buyer (Discord user id), created lazily at first checkout.
-- Saved payment methods live on the Stripe Customer; Charsi stores no
-- card data.
CREATE TABLE IF NOT EXISTS stripe_customers (
  user_id TEXT PRIMARY KEY,
  stripe_customer_id TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The real order table. Statuses: unpaid (reservation open / session
-- created) → paid → shipped → delivered; refunded; cancelled (never
-- paid, or an auction winner released); disputed. status_before_dispute
-- remembers the pre-dispute status so a won dispute returns the order
-- to it. refund_requested / refund_reason track a buyer's refund
-- request while the seller (or Charsi) decides. buyer_name is the
-- buyer's display name at purchase time, so the seller sees who bought.
CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES listings (id),
  buyer_id TEXT NOT NULL,
  buyer_name TEXT,
  seller_id TEXT NOT NULL,
  final_cents INTEGER NOT NULL CHECK (final_cents >= 50),
  fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  seller_receives_cents INTEGER NOT NULL CHECK (seller_receives_cents >= 0),
  status TEXT NOT NULL DEFAULT 'unpaid'
    CHECK (status IN ('unpaid', 'paid', 'shipped', 'delivered', 'refunded', 'cancelled', 'disputed')),
  status_before_dispute TEXT
    CHECK (status_before_dispute IS NULL OR status_before_dispute IN ('unpaid', 'paid', 'shipped', 'delivered', 'refunded', 'cancelled', 'disputed')),
  refund_requested BOOLEAN NOT NULL DEFAULT false,
  refund_reason TEXT,
  stripe_checkout_session_id TEXT UNIQUE,
  stripe_payment_intent_id TEXT,
  stripe_charge_id TEXT,
  -- Payment method as reported by the charge (e.g. "Visa ••4242",
  -- "Apple Pay") — filled by the webhook from Stripe, never typed in.
  payment_method TEXT,
  shipping_carrier TEXT,
  shipping_tracking TEXT,
  shipping_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS orders_buyer_idx ON orders (buyer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_seller_idx ON orders (seller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_listing_idx ON orders (listing_id, created_at DESC);

-- Ledger / audit trail: one row per money event. stripe_event_id is
-- UNIQUE so the webhook handler skips an event id it already processed
-- (Stripe retries deliveries). order_id is nullable: payout and account
-- events belong to a Connect account, not to one order.
CREATE TABLE IF NOT EXISTS payment_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID REFERENCES orders (id),
  type TEXT NOT NULL
    CHECK (type IN ('checkout_completed', 'payment_succeeded', 'payment_failed', 'refund', 'dispute_opened', 'dispute_closed', 'payout_paid', 'payout_failed', 'transfer_created')),
  stripe_event_id TEXT UNIQUE,
  amount_cents INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_events_order_idx ON payment_events (order_id, created_at DESC);

-- Soft reservations (design Q1): a listing being paid for is reserved
-- for the buyer until reserved_until passes; the cron sweep releases
-- stale ones back to active. reserved_by is the buyer holding it.
ALTER TABLE listings ADD COLUMN IF NOT EXISTS reserved_until TIMESTAMPTZ;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS reserved_by TEXT;
