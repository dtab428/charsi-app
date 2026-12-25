-- Automated support tickets + proactive late-order flagging (Dec 25, 2026,
-- Dan on a voice call): "Get help with this order" generates the ticket
-- already filled with the exact order, the funnel branches by issue
-- category, not-as-described tickets carry photos of the item as
-- received, and a daily watch flags orders that run past their delivery
-- estimate — the bot DMs Dan, the buyer and the seller before anyone
-- complains.
--
-- Apply after db/migrations/035_slice22_notifications.sql. Safe to
-- run twice: every statement is IF NOT EXISTS / guarded.
--
-- Number 036: 035 is slice 22 notifications on main (merged PR #71);
-- 034 is the Discord import pipeline (merged PR #70); 033 is slice
-- 18B. The fake-watch branch also claims 034 in its own unmerged tree
-- — whoever merges second renumbers. 036 is the next free number here.
--
-- Neon: paste this whole file in the SQL Editor and run it. Until it is
-- applied, the ticket writers fall back to the pre-036 columns (no
-- category, no order snapshot — the ticket still opens), photo attach
-- answers 503, and the delivery-watch cron reports "migration not
-- applied" instead of flagging.
--
-- tickets.category: one of the five funnel categories in
-- src/lib/ticket-categories.ts (not_received, taking_too_long,
-- not_as_described, damaged, wrong_item). Null for pre-036 tickets and
-- for tickets that are not about an order problem.
--
-- tickets.order_snapshot: the order facts frozen at ticket time —
-- order id, card, grade, buyer, seller, price, order date, carrier,
-- tracking number, tracking status and delivery status — so whoever
-- answers the ticket sees everything without looking anything up.
-- JSONB, shape documented in src/lib/ticket-categories.ts
-- (buildOrderSnapshot). Never trusted from the client: the server
-- builds it from the order row + the carrier layer.
--
-- ticket_photos: evidence photos for not-as-described / damaged
-- tickets — the item as received, in the buyer's hands. URLs only
-- (Vercel Blob, same as listing photos); no image bytes in the DB.
--
-- orders.shipped_at: stamped when the seller marks an order shipped
-- (order-store.ts, best-effort). The delivery watch measures lateness
-- from the carrier's estimated delivery when it has one, else from
-- this stamp.
--
-- order_delivery_flags: one row per at-risk order. The watch upserts
-- it when an order runs late and resolves it (resolved_at) when the
-- order is delivered or the tracking says delivered. notified_* stamps
-- guard the bot's DMs so each party is messaged once per flag, not
-- once per run. The admin panel reads the open rows through
-- getAtRiskOrders() in src/lib/delivery-watch.ts — it does not own
-- this table, it only displays it.

ALTER TABLE tickets ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS order_snapshot JSONB;

CREATE TABLE IF NOT EXISTS ticket_photos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES tickets (id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ticket_photos_ticket_id_idx ON ticket_photos (ticket_id);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipped_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS order_delivery_flags (
  order_id UUID PRIMARY KEY REFERENCES orders (id) ON DELETE CASCADE,
  estimated_delivery DATE,
  -- Where the estimate came from: 'carrier' (carrier API ETA),
  -- 'ship-date' (days-since-shipped heuristic, no carrier ETA),
  -- 'unknown' (no estimate at all — flag is on tracking status only).
  estimate_source TEXT NOT NULL DEFAULT 'unknown',
  last_tracking_status TEXT,
  days_late INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  flagged_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  notified_admin_at TIMESTAMPTZ,
  notified_buyer_at TIMESTAMPTZ,
  notified_seller_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_delivery_flags_open_idx ON order_delivery_flags (flagged_at) WHERE resolved_at IS NULL;
