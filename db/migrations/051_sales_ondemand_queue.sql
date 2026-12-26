-- On-demand sales-check queue (slice 3a, Dan Dec 25 ~9:45pm): a card
-- page, a search, the Desk, or the Discord bot can ask for a fresh
-- check of one (print, grade) series, and the 15-minute sales-poll
-- drains one pending entry per non-SoldComps tick through the free
-- lane (aggregators only — no direct eBay fetch, no SoldComps spend).
-- A series fetched within the last 12 hours answers "fresh" instead
-- of queueing, and the queue caps at 200 pending.
--
-- Number 051: 050 is bot_removed_at; 052 (slice 1's SoldComps credit
-- guard) was reverted and is NOT in main, so 051 is the next free
-- number. Apply any time after merge. In the Neon SQL Editor, paste
-- this whole file and run it. It is safe to run twice: every statement
-- is IF NOT EXISTS. No real user data is created here.
--
-- Code reads and writes this table best-effort, so the site keeps
-- working until this is applied — a pre-051 database answers
-- "unavailable" from POST /api/sales/ondemand and the poll skips the
-- drain, while stored rows keep showing.
--
-- `gap` marks a drain that stored zero rows for a series with no
-- stored rows at all: the free lane found nothing, so the batch
-- SoldComps slot (12:00 UTC, the only metered path) is the route
-- that can still fill it — on-demand never spends SoldComps.

CREATE TABLE IF NOT EXISTS sales_ondemand_queue (
  print_key TEXT NOT NULL,
  grade_scope TEXT NOT NULL DEFAULT 'raw',
  card_id TEXT NOT NULL,
  print_slug TEXT NOT NULL DEFAULT 'normal',
  source TEXT NOT NULL DEFAULT 'card-page',
  status TEXT NOT NULL DEFAULT 'pending',
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_attempt_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  gap BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (print_key, grade_scope)
);
CREATE INDEX IF NOT EXISTS sales_ondemand_queue_pending_idx
  ON sales_ondemand_queue (status, requested_at);
