-- Charsi Discord bot, slice 5 — Discord-only alert rows.
-- Apply after db/migrations/013_popcount_cache.sql. In the Neon SQL
-- Editor, paste this whole file and run it. It is safe to run twice:
-- DROP NOT NULL is idempotent in Postgres. No real user data is
-- created here.
--
-- user_alerts.email was NOT NULL because Discord sign-in carries no
-- email and the user typed one on the account page. Slice 5 lets a
-- user turn alerts on from Discord (/watch, /alerts) without ever
-- having saved an email: their row holds email NULL and channel
-- 'discord', and the cron only sends email when an address is on
-- file. A row with no email and channel 'email' gets nothing until
-- the user saves an email on the account page.

ALTER TABLE user_alerts ALTER COLUMN email DROP NOT NULL;
