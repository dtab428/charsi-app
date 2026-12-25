-- Onboarding backfill (Dan Dec 25, ~01:28am): when a server is first
-- onboarded, the owner can opt to also import the last week (7 days)
-- or last month (30 days) of posts from the opted-in channels, as draft
-- listings — same pipeline as live posts. Default stays forward-only.
-- Numbered 038: 037 was taken at merge by PR #75 (slice-18c
-- provenance), so this one takes the next free number. (Earlier it
-- was 037: three other in-flight builds had already claimed 036.)
-- In the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS. No real user
-- data is created here.
--
-- discord_backfills: one row per backfill request (one channel, one
-- window). The 15-minute Discord pull processes one bounded chunk
-- (one page of 100 messages) per pending run per pull run, so a
-- backfill survives serverless time limits and stays polite to
-- Discord. The pull never touches the channel's last_message_id
-- high-water mark — the backfill leaves forward-only pulling alone,
-- and dedupe still runs through discord_imports (a message already
-- imported is skipped, never drafted twice).
--
-- status: queued → running → complete. partial means the window could
-- NOT be fully covered (page budget hit) — what was reached is kept
-- and incomplete_reason says so in plain words, never silently
-- pretending the whole window imported. failed means Discord refused
-- the history read in a way retrying won't fix (bad token, no
-- permission); other fetch failures keep the run 'running' with the
-- last error recorded, and the next pull retries.
-- cursor_before is the oldest message id fetched so far; the next
-- chunk pages before it. pages_fetched counts pages so a runaway
-- backfill in a huge channel stops at 100 pages (10,000 messages)
-- and reports partial instead of running forever.
CREATE TABLE IF NOT EXISTS discord_backfills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  window_days INTEGER NOT NULL CHECK (window_days IN (7, 30)),
  cutoff TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'complete', 'partial', 'failed')),
  cursor_before TEXT,
  pages_fetched INTEGER NOT NULL DEFAULT 0,
  scanned INTEGER NOT NULL DEFAULT 0,
  drafted INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  already_imported INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  incomplete_reason TEXT,
  error TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS discord_backfills_pending_idx ON discord_backfills (status, created_at) WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS discord_backfills_guild_idx ON discord_backfills (guild_id, created_at DESC);
