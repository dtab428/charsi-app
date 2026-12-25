-- Seller Discord username (Dan, Dec 25 ~03:31am): the @handle buyers
-- use to find a seller on Discord. Stored at sign-in from the OAuth
-- profile (see recordSignIn); the listing and seller pages also read
-- it live from Discord when the row has none yet, so the handle shows
-- before the seller's next sign-in. Safe to run twice. No user data
-- is created here.
ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;
