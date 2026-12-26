-- Charsi platform — admin panel API usage meters (spec §37, Dec 22).
-- Apply after db/migrations/053 (series_refresh_state). This file is
-- standalone and idempotent (IF NOT EXISTS), so a gap in the numbering
-- never blocks it. In the Neon SQL Editor, paste this whole file and
-- run it. Safe to run twice.
--
-- api_usage — one row per provider per UTC day. The admin panel sums the
-- days in the current calendar month for monthly limits (SoldComps
-- 2,000 credits/month; CompsAPI 100 requests/month) and reads today's
-- row for daily limits (Resend 100/day). Call sites record AFTER a
-- successful call, so a failed call never counts toward a limit that was
-- not spent; a missing table never breaks a call (src/lib/api-usage.ts
-- swallows the error, same degrade pattern as the rest of the app — the
-- panel just reads "not tracked yet" until this migration lands).
--
-- providers (src/lib/api-usage.ts API_LIMITS): soldcomps, gemini,
-- compsapi, reefapi, ebay, scrydex, resend, vercel-blob.
-- `calls` counts API requests; `credits` counts the provider's billing
-- unit when it differs from requests (SoldComps: 20 per search + 1 per
-- sale returned — the call site records the exact credit cost).

CREATE TABLE IF NOT EXISTS api_usage (
  provider TEXT NOT NULL,
  day DATE NOT NULL,
  calls INT NOT NULL DEFAULT 0 CHECK (calls >= 0),
  credits INT NOT NULL DEFAULT 0 CHECK (credits >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, day)
);

CREATE INDEX IF NOT EXISTS api_usage_provider_day_idx
  ON api_usage (provider, day DESC);
