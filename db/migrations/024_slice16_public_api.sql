-- Charsi platform, slice 16 — Buy button + public API (spec §16.3).
-- Apply after db/migrations/023_slice15_seller_analytics.sql.
-- In the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS. No real user
-- data is created here.
--
-- api_keys: per-seller API keys for the public REST API
-- (POST /api/v1/checkouts, /api/v1/orders, /api/v1/listings). Only the
-- SHA-256 hash is stored — the key itself is shown once at creation
-- and never again. key_prefix (e.g. "ck_9f2c…") is the display fragment
-- so a seller can tell keys apart. Revocation is a timestamp, not a
-- delete, so an old key's audit trail survives. Scopes are a plain
-- text array checked by the API routes ("checkout:create",
-- "orders:read", "listings:read").
--
-- webhook_endpoints: where Charsi delivers signed webhook events for a
-- seller (or a server: guild_id is the Discord guild the endpoint
-- belongs to, null for a seller-level endpoint). secret is the HMAC
-- signing secret for this endpoint — shown once at creation, stored
-- so Charsi can sign deliveries, never returned by reads. events is
-- the subscribed subset of sale.completed / subscription.renewed /
-- subscription.cancelled.
--
-- webhook_events: the emission log. One row per emitted event, with a
-- dedupe_key UNIQUE so the same sale (or the same subscription event)
-- is never emitted twice — the Stripe webhook can redeliver, and the
-- API confirm path can re-run, and both funnel through the same key.
-- This is also the payload of record for a delivery: receivers verify
-- the HMAC signature against this payload.
--
-- webhook_deliveries: one row per (endpoint, event). attempts is
-- bounded at 3; after that the delivery stays "failed" with its last
-- error recorded — failures are logged, never silently dropped. The
-- daily /api/cron/webhook-deliveries sweep retries rows whose
-- next_attempt_at has passed.
--
-- Subscription events are record-only (spec §16.3): Charsi emits
-- subscription.renewed / subscription.cancelled when Stripe reports
-- them, but never creates a subscription, charge, or payout — billing
-- state is slice 12's state machine, not this slice. No live payments
-- anywhere in this slice: Stripe stays in test mode.

CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id TEXT NOT NULL,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['checkout:create', 'orders:read', 'listings:read'],
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS api_keys_seller_id_idx ON api_keys (seller_id);

CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id TEXT NOT NULL,
  guild_id TEXT,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  events TEXT[] NOT NULL DEFAULT ARRAY['sale.completed', 'subscription.renewed', 'subscription.cancelled'],
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS webhook_endpoints_seller_id_idx ON webhook_endpoints (seller_id);
CREATE INDEX IF NOT EXISTS webhook_endpoints_guild_id_idx ON webhook_endpoints (guild_id);

CREATE TABLE IF NOT EXISTS webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS webhook_events_type_idx ON webhook_events (event_type);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint_id UUID NOT NULL REFERENCES webhook_endpoints (id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES webhook_events (id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts INT NOT NULL DEFAULT 0,
  last_status INT,
  last_error TEXT,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (endpoint_id, event_id)
);

CREATE INDEX IF NOT EXISTS webhook_deliveries_due_idx ON webhook_deliveries (next_attempt_at)
  WHERE status <> 'delivered';
