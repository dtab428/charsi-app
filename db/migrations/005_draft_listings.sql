-- Slice 3, Reddit import prototype: draft listings.
-- A draft is a listing imported from a Reddit post that the seller has not
-- published yet. Drafts never appear in the public browse (it filters
-- status = 'active'); the seller reviews and publishes from the listing
-- page. The status CHECK is rebuilt so 'draft' is a legal value.
-- NOTE (Dec 3, 2026): the original drop loop matched pg_get_constraintdef
-- LIKE '%status%IN%', but Postgres stores the check in ANY(ARRAY[...])
-- form, which contains no literal "IN" — so nothing was dropped and the
-- old 4-value check stayed. Dropping by name instead. This is the version
-- actually applied to Neon.
ALTER TABLE listings DROP CONSTRAINT IF EXISTS listings_status_check;
ALTER TABLE listings ADD CONSTRAINT listings_status_check CHECK (status IN ('active', 'reserved', 'sold', 'cancelled', 'draft'));
