-- Charsi referrals at sign-up, slice 15 redesign (spec §16.3).
-- Apply after db/migrations/024_slice16_public_api.sql.
-- In the Neon SQL Editor, paste this whole file and run it. It is
-- safe to run twice: every statement is IF NOT EXISTS. No real user
-- data is created here.
--
-- users.referred_by: the Discord user id of whoever shared the link
-- the user signed up through (/r/<sellerId>). Attribution happens
-- at SIGN-UP, not at purchase — a /r/ link cannot attribute a
-- purchase, so the checkout write of orders.referrer_id is gone (the
-- column stays for the rows it already has; the dashboard no longer
-- reads it). The referrer is recorded on the account at creation
-- (recordSignIn in src/lib/seller-loop.ts) and is never overwritten:
-- the first referrer wins. Rewards trigger on the referred user's
-- later actions (first sale / purchase) — what the reward IS is still
-- an open question for Dan, so nothing here hard-codes one. The
-- dashboard counts sign-ups through the link and, of those, the ones
-- who completed a first payment-confirmed sale or purchase
-- (getReferralStats in src/lib/seller-analytics.ts).

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS referred_by TEXT;

CREATE INDEX IF NOT EXISTS users_referred_by_idx ON users (referred_by);
