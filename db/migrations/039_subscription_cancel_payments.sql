-- Charsi platform — server subscription cancel + plan payment history
-- (Dec 25, 2026 — Dan: a server owner must be able to cancel their plan,
-- and every plan purchase / renewal must show in their order history.)
-- Numbered 039: 036 (ticket automation), 037 (Discord backfills) and
-- 038 (notification image URL) were already claimed in the staging
-- area when this was written, so this takes the next clear number; the
-- numbers need not be contiguous. In the Neon SQL Editor, paste this
-- whole file and run it. Safe to run twice.
--
-- DESIGN (documented choice): cancelling is cancel-at-period-end, not
-- immediate. The storefront stays live until the end of the current
-- paid period, then it goes inactive; the $19/month never bills again
-- after that. "Remove server" (unenlist) is the separate, immediate
-- path — it ends the plan at once and the storefront goes dark. Both
-- actions exist and are labelled differently in the UI.
--
-- Stripe Billing Portal is the standard cancel path for live — the
-- cancel seam in src/lib/server-subscription.ts calls Stripe's
-- cancel_at_period_end in test mode; the portal itself (a hosted
-- Stripe page the owner opens from settings) is the documented next
-- step for live, not built here. No live payments in the pilot.

-- 1. "canceling" state: a plan cancelled at period end. Migration 020's
-- CHECK constraint listed only pilot/active/past_due/cancelled; replace
-- it so 'canceling' is a legal stored status.
ALTER TABLE discord_servers DROP CONSTRAINT IF EXISTS discord_servers_billing_status_check;
ALTER TABLE discord_servers
  ADD CONSTRAINT discord_servers_billing_status_check
  CHECK (billing_status IN ('pilot', 'active', 'past_due', 'canceling', 'cancelled'));

ALTER TABLE discord_servers ADD COLUMN IF NOT EXISTS cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE discord_servers ADD COLUMN IF NOT EXISTS cancel_at TIMESTAMPTZ;
ALTER TABLE discord_servers ADD COLUMN IF NOT EXISTS current_period_end TIMESTAMPTZ;

-- 1b. Plan registration (Dec 25, ~02:23am — the billing page must work
-- the same in pre-launch production, where there are no Stripe keys
-- yet): when the owner sets the plan up there, the route stamps
-- subscription_requested_at instead of creating a Stripe subscription.
-- It does NOT activate the plan and does NOT charge anything — when
-- live keys exist the owner completes setup and the webhook records
-- the real subscription. Readable by the join page and the admin panel.
ALTER TABLE discord_servers ADD COLUMN IF NOT EXISTS subscription_requested_at TIMESTAMPTZ;

-- 2. Plan payment history: one row per successful subscription invoice
-- (the first charge + each monthly renewal). Deduped on the Stripe
-- invoice id — a redelivered webhook never records the same payment
-- twice. The order-history page reads this table for the plan owner.
CREATE TABLE IF NOT EXISTS subscription_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  stripe_subscription_id TEXT,
  stripe_invoice_id TEXT NOT NULL UNIQUE,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'usd',
  kind TEXT NOT NULL DEFAULT 'renewal' CHECK (kind IN ('initial', 'renewal')),
  status TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('paid', 'refunded')),
  period_start TIMESTAMPTZ,
  period_end TIMESTAMPTZ,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS subscription_payments_owner_idx ON subscription_payments (owner_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS subscription_payments_guild_idx ON subscription_payments (guild_id, paid_at DESC);
