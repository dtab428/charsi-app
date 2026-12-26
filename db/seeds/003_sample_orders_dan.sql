-- SAMPLE DATA for Dan's account (Discord user id 148966559056920577).
-- Dan (Dec 25): "put some sample sales data on my account in the actual
-- database — pretend I sold a PSA 9 Skyridge Umbreon holo."
--
-- Two sample orders + the two sample listings behind them. They are
-- ORDINARY rows: every field is filled exactly as a real completed
-- order would have it (2% fee per fees.ts, seller's take, card payment
-- method in the webhook's "Visa ••4242" shape, USPS carrier + tracking,
-- ship-to address), so the order-history page renders them exactly like
-- real orders. The is_sample flag is ONLY the cleanup key — the UI
-- never reads it, and nothing on the page marks these rows.
--
-- Values are plausible market values, not placeholders:
--   1. SALE — Dan sold his Skyridge Umbreon holo, PSA 9, for $4,250.00
--      to buyer cardhunter92, delivered Dec 20, 2026. (The $66,666 list
--      price it replaced was a joke value; 29 recorded PSA-9 sales for
--      this print span $1,271–$15,500, and $4,250 sits inside that
--      range.)
--   2. PURCHASE — Dan bought a Mew ex holo, PSA 8, for $120.00 from
--      seller slabking, delivered Dec 18, 2026.
-- No real money, no live Stripe session: the stripe_checkout_session_id
-- values are test-mode-shaped ('cs_test_...') and the webhook will
-- never see them.
--
-- Run AFTER db/migrations/045_sample_orders.sql (the is_sample columns).
-- Safe to run twice: fixed UUIDs + ON CONFLICT DO NOTHING.
-- Remove before go-live with the app's quiet "Clear demo orders" link
-- at the bottom of the order history page, or:
--   DELETE FROM orders WHERE is_sample AND (buyer_id = '148966559056920577' OR seller_id = '148966559056920577');
--   DELETE FROM listings WHERE is_sample AND seller_id IN ('148966559056920577', '876543210987654321');
-- Seeded row IDs are recorded in
-- goals/charsi-app-marketplace-development/hidden_files/sample-orders-seed-record.md.

-- Sample listing 1: Dan's Skyridge Umbreon holo, PSA 9 (catalog ecard3-H30).
INSERT INTO listings (id, seller_id, seller_name, seller_avatar, card_id, print_slug, kind, company, grade, wear, quantity, price_cents, currency, notes, status, is_sample, created_at, updated_at)
VALUES ('5a9e0001-0001-4000-8000-000000000001', '148966559056920577', 'Vexius', NULL, 'ecard3-H30', 'holo', 'graded', 'PSA', '9', NULL, 1, 425000, 'USD', NULL, 'sold', true, '2026-12-20 12:00:00+00', '2026-12-20 12:00:00+00')
ON CONFLICT (id) DO NOTHING;

-- Sample order 1: the Umbreon sale, delivered.
INSERT INTO orders (id, listing_id, buyer_id, buyer_name, seller_id, final_cents, fee_cents, seller_receives_cents, status, stripe_checkout_session_id, payment_method, shipping_carrier, shipping_tracking, shipping_address, is_sample, created_at, updated_at)
VALUES ('5a9e0001-0001-4000-8000-000000000011', '5a9e0001-0001-4000-8000-000000000001', '987654321098765432', 'cardhunter92', '148966559056920577', 425000, 8500, 416500, 'delivered', 'cs_test_a1Umbreon9x4K2mQ8vT6yH1jD3fG5', 'Visa ••4242', 'USPS', '9400111202555012345678', '48 Maple Ave, Columbus, OH 43215', true, '2026-12-20 12:00:00+00', '2026-12-20 12:00:00+00')
ON CONFLICT (id) DO NOTHING;

-- Sample listing 2: a Mew ex holo, PSA 8 (catalog ex12-88), from seller slabking.
INSERT INTO listings (id, seller_id, seller_name, seller_avatar, card_id, print_slug, kind, company, grade, wear, quantity, price_cents, currency, notes, status, is_sample, created_at, updated_at)
VALUES ('5a9e0002-0002-4000-8000-000000000002', '876543210987654321', 'slabking', NULL, 'ex12-88', 'holo', 'graded', 'PSA', '8', NULL, 1, 12000, 'USD', NULL, 'sold', true, '2026-12-18 12:00:00+00', '2026-12-18 12:00:00+00')
ON CONFLICT (id) DO NOTHING;

-- Sample order 2: Dan's Mew ex purchase, delivered.
INSERT INTO orders (id, listing_id, buyer_id, buyer_name, seller_id, final_cents, fee_cents, seller_receives_cents, status, stripe_checkout_session_id, payment_method, shipping_carrier, shipping_tracking, shipping_address, is_sample, created_at, updated_at)
VALUES ('5a9e0002-0002-4000-8000-000000000012', '5a9e0002-0002-4000-8000-000000000002', '148966559056920577', 'Vexius', '876543210987654321', 12000, 240, 11760, 'delivered', 'cs_test_a1MewEx8pQ2rT5uW7yZ0aB3cD6eF', 'Visa ••4242', 'USPS', '9400111202555012345679', '271 Sip Ave Unit 510, Jersey City, NJ 07306', true, '2026-12-18 12:00:00+00', '2026-12-18 12:00:00+00')
ON CONFLICT (id) DO NOTHING;
