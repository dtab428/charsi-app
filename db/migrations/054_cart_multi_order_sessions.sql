-- 054_cart_multi_order_sessions.sql — Cart checkout (Dec 25).
-- One Stripe Checkout Session can now pay for several listings from
-- one seller, so several orders share one session id. Migration 009
-- made stripe_checkout_session_id UNIQUE on its own, which forbids
-- that; replace it with a composite unique key on (session, listing)
-- so a retry still creates each order once, and keep a plain index
-- on the session id for the webhook's per-session lookup.
--
-- Rollout: the code (createOrder in src/lib/order-store.ts) falls
-- back to the legacy single-order conflict on a database where this
-- migration hasn't been applied yet, so single-listing checkout
-- keeps working until 054 is applied. Multi-item checkout 503s until
-- then — apply this in the Neon SQL Editor, then redeploy.
-- Idempotent (IF EXISTS / IF NOT EXISTS).

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_stripe_checkout_session_id_key;
DROP INDEX IF EXISTS orders_stripe_checkout_session_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS orders_session_listing_unique ON orders (stripe_checkout_session_id, listing_id);
CREATE INDEX IF NOT EXISTS orders_session_idx ON orders (stripe_checkout_session_id);
