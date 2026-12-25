-- Slice 18C (§34.7) — provenance on price_sales.
-- Apply after db/migrations/036_ticket_automation_delivery_watch.sql.
-- Safe to run twice: every statement is IF NOT EXISTS / guarded.
--
-- Number 037: 035 was claimed by the slice-22 notification center
-- (PR #71) and 036 by the tickets-automation slice (PR #73), each
-- after this slice was first numbered — re-verified across main and
-- all open branches Dec 25, so 037 is the next free number.
--
-- provenance: where a sale came from. 'collector' for every
-- API/collector row (the default — all rows written before 037, and all
-- rows the collectors write, are collector rows). 'chat-seeded' for the
-- rows loaded from Dan's chat history by the slice-D seed job
-- (~/workspace/goals/charsi-app-marketplace-development/hidden_files/chat-seed-sales.json,
-- 8 loadable sales) — the loader cannot record that origin until this
-- column exists. The funnel (storeCanonicalSales) writes provenance when
-- the canonical sale carries one and falls back to the 033 columns on a
-- pre-037 database, so the column is never a deploy blocker.
--
-- Neon: paste this whole file in the SQL Editor and run it. Until it is
-- applied, readers see provenance as null (treated as 'collector') and
-- writers fall back to the 033 columns.

ALTER TABLE price_sales ADD COLUMN IF NOT EXISTS provenance TEXT DEFAULT 'collector';

CREATE INDEX IF NOT EXISTS price_sales_provenance_idx ON price_sales (provenance);
