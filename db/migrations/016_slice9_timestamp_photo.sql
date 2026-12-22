-- Charsi Discord ecosystem, slice 9 — timestamp-photo verification
-- badge (spec §15.3), v1.
-- Apply after db/migrations/015_slice8_sync.sql.
-- In the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS. No real user
-- data is created here.
--
-- listings.timestamp_verified (v1: FALSE always): the follow-up spike's
-- automated check sets this + timestamp_checked_at, IF it ships. The
-- v1 badge does NOT read this column — it reads the photo-attached +
-- author-attested state (timestamp_photo_url), so a "Timestamp photo
-- included" badge is never presented as a verification or a guarantee.
--
-- listings.timestamp_photo_url: the photo the author attested on publish
-- is a timestamp photo of this card (their attestation, not Charsi's
-- claim). Null when nothing was attested — every listing published
-- before this migration, every non-Discord listing, and any Discord
-- draft published while the column is missing. Code reads it
-- best-effort: a pre-016 database answers null and the listing simply
-- shows no badge.
--
-- listings.timestamp_checked_at: when the automated check last ran, for
-- the follow-up spike. Null in v1 — no automated check exists yet.
--
-- Abuse note (spec §15.3): a timestamp photo proves possession at photo
-- time, not that the seller still has the card or will ship it. The
-- badge copy says exactly that; Charsi checkout is the buyer
-- protection, not the badge.

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS timestamp_verified BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS timestamp_photo_url TEXT;

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS timestamp_checked_at TIMESTAMPTZ;
