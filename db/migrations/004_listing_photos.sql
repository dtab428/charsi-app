-- Charsi marketplace, slice 3: listing photos, cert numbers, import origin.
-- Apply once, in the Neon SQL Editor, after 001–003. Every statement is
-- IF NOT EXISTS, so it is safe to run twice. Run it before deploying the
-- slice-3 code: the listings reads select these columns.
--
-- photos: seller-uploaded photos (Vercel Blob URLs) and/or slab photos
-- inherited from the collection entry's cert lookup, in display order.
-- A listing needs at least one photo; the server enforces it.
-- cert_number: the slab's cert number when the listing is graded.
-- source: where the listing came from — 'charsi' for listings made on
-- Charsi. A future import flow (Reddit/Facebook) would use its own
-- source value and keep the original post in origin_ref, so an import
-- can be traced back and, one day, marked sold at the origin when it
-- sells here. No import logic exists yet; these columns only keep the
-- model from blocking it later.
ALTER TABLE listings ADD COLUMN IF NOT EXISTS photos TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS cert_number TEXT;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'charsi';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS origin_ref TEXT;
