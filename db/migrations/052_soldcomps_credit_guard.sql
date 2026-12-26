-- SoldComps monthly credit guard (slice 1 — stop the bleed, Dec 25, 2026).
-- Applies independently — no dependency on 051 (reserved for
-- slice-3a's queue table) — after db/migrations/050_bot_removed_at.sql.
-- In the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS / ON CONFLICT
-- DO NOTHING.
--
-- WHY: the SoldComps quota is 100 credits/month, NOT 2,000 — the code
-- budgeted two searches a day (~1,800/month) against a figure that was
-- never real, and at that rate the 100 credits die in ~2 days. There
-- is no SoldComps balance API, so the guard is this persisted monthly
-- spend counter: every search reserves its maximum cost (20 + 1 per
-- sale it may return) before fetching, settles to the actual cost
-- afterwards, and is refused once the month's spend would pass 90
-- (100 quota − 10 reserve). When this table is missing the guard
-- fails CLOSED and no SoldComps search runs at all — so apply this
-- migration BEFORE deploying the code that reads it, or every eBay
-- sold lookup (cron + /lastsold + chart refresh) stops.
--
-- SEED: December 2026 starts at 40 credits used — live-verified
-- Dec 25 ~23:11 UTC (40 used / 100 quota; the build log's "28/100"
-- was stale). That leaves 50 credits of headroom to the 90 guard
-- ceiling: roughly one more full search (up to 30 credits) in
-- December, then the guard blocks until January.
--
-- CORRECTING THE COUNTER: if Dan's SoldComps dashboard disagrees
-- with the stored number, fix it with one UPDATE — never by editing
-- code:
--   UPDATE soldcomps_monthly_spend SET credits_spent = <actual>
--   WHERE month = '2026-12';
-- A new month starts at 0 automatically (the guard inserts the row
-- on first use).

CREATE TABLE IF NOT EXISTS soldcomps_monthly_spend (
  month TEXT PRIMARY KEY,
  credits_spent INTEGER NOT NULL DEFAULT 0 CHECK (credits_spent >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- December 2026 seed: 40 used, live-verified Dec 25 ~23:11 UTC.
INSERT INTO soldcomps_monthly_spend (month, credits_spent)
VALUES ('2026-12', 40)
ON CONFLICT (month) DO NOTHING;
