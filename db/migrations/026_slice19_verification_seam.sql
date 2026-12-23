-- Charsi Discord ecosystem, slice 19 — computer-vision counterfeit
-- detection SEAM ONLY (spec §18.3 + §19.3).
-- Apply after db/migrations/017_slice10_announcements_tickets.sql.
-- In the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS. No real user
-- data is created here.
--
-- This slice builds the seam, NOT the detector:
--
-- listings.verification_status: nullable TEXT, no default. The status
-- vocabulary is NOT defined here — the future detector slice defines
-- it (Tier 1 hash/cert/risk screening, Tier 2 vision scoring). NULL
-- means no detector has ever looked at this listing; it is NOT a
-- verdict, and no UI in this slice reads the column at all, so no
-- listing is ever presented as verified or suspicious.
--
-- listings.verification_score: nullable INTEGER, no default. The
-- score's range and meaning are the future detector's call. NULL
-- means unscored.
--
-- Code reads both columns best-effort (see getVerificationInfo in
-- src/lib/marketplace-store.ts): a pre-026 database answers null and
-- every listing renders exactly as it does today.
--
-- No CV service is called, no model runs, no image is scored, and no
-- env var for a CV provider is introduced by this slice. The seam is
-- gated behind CHARSI_CV_DETECTION_ENABLED (default OFF) in
-- src/lib/listing-verification.ts.

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS verification_status TEXT;

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS verification_score INTEGER;
