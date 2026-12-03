-- DEMO DATA ONLY. Optional seed listings for local development, so the
-- marketplace pages can be reviewed before any real user lists a card.
-- Do NOT run this against a production database. The sellers are fake
-- Discord ids, the prices are made up, and the cards are real catalog ids
-- (Fossil Dragonite is fossil-4). Run db/migrations/001_marketplace.sql
-- first. Running this twice creates duplicate demo listings.

INSERT INTO listings (seller_id, seller_name, seller_avatar, card_id, print_slug, kind, company, grade, wear, quantity, price_cents, currency, notes, status)
VALUES
  ('100000000000000001', 'demo-seller-1', NULL, 'fossil-4', '1st-edition-holo', 'raw', NULL, NULL, 'NM', 1, 42500, 'USD', 'Demo listing — pulled from a binder, kept in a sleeve since 1999.', 'active'),
  ('100000000000000002', 'demo-seller-2', NULL, 'fossil-4', 'unlimited-holo', 'raw', NULL, NULL, 'LP', 1, 18999, 'USD', 'Demo listing — light edge wear, see photos.', 'active'),
  ('100000000000000001', 'demo-seller-1', NULL, 'fossil-4', '1st-edition', 'graded', 'PSA', '9', NULL, 1, 89900, 'USD', 'Demo listing — cert number withheld in the demo.', 'active');
