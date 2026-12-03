-- Slice 3, Reddit import prototype: draft listings.
-- A draft is a listing imported from a Reddit post that the seller has not
-- published yet. Drafts never appear in the public browse (it filters
-- status = 'active'); the seller reviews and publishes from the listing
-- page. The status CHECK is rebuilt so 'draft' is a legal value.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'listings'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%status%IN%' LOOP
    EXECUTE 'ALTER TABLE listings DROP CONSTRAINT ' || quote_ident(c.conname);
  END LOOP;
END $$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'listings_status_check' AND conrelid = 'listings'::regclass) THEN
    ALTER TABLE listings ADD CONSTRAINT listings_status_check CHECK (status IN ('active', 'reserved', 'sold', 'cancelled', 'draft'));
  END IF;
END $$;
