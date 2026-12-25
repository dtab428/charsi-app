-- SAMPLE DATA for Dan's account (Discord user id 148966559056920577).
-- Dan (Dec 25): "put some sample sales data on my account in the actual
-- database — pretend I sold a PSA 9 Skyridge Umbreon holo."
--
-- Two sample orders + the two sample listings behind them, all flagged
-- is_sample so the UI renders them with a SAMPLE badge and never mixes
-- them with real orders:
--   1. SALE — Dan sold his Skyridge Umbreon holo, PSA 9, for $66,666
--      (his live list price) to a sample buyer, delivered Dec 20, 2026.
--   2. PURCHASE — Dan bought a Mew ex holo, PSA 8, for $120.00 from a
--      sample seller, delivered Dec 18, 2026 — so the Purchases tab has
--      a sample row to test with too.
-- No real money, no Stripe session: the stripe_checkout_session_id
-- values are fake ('sample_...') and the webhook will never see them.
-- No shipping, fee, tax or payment data — the details page renders
-- those as "not recorded", the same as the built-in demo rows.
--
-- Run AFTER db/migrations/045_sample_orders.sql (the is_sample columns).
-- Safe to run twice: fixed UUIDs + ON CONFLICT DO NOTHING.
-- Remove with the app's "Clear sample orders" button on the order
-- history page, or:
--   DELETE FROM orders WHERE is_sample AND (buyer_id = '148966559056920577' OR seller_id = '148966559056920577');
--   DELETE FROM listings WHERE is_sample AND seller_id IN ('148966559056920577', 'sample-seller-1');

-- Sample listing 1: Dan's Skyridge Umbreon holo, PSA 9 (catalog ecard3-H30).
INSERT INTO listings (id, seller_id, seller_name, seller_avatar, card_id, print_slug, kind, company, grade, wear, quantity, price_cents, currency, notes, status, is_sample, created_at, updated_at)
VALUES ('5a9e0001-0001-4000-8000-000000000001', '148966559056920577', 'Vexius', NULL, 'ecard3-H30', 'holo', 'graded', 'PSA', '9', NULL, 1, 6666600, 'USD', 'Sample listing for order-history testing — not a real listing.', 'sold', true, '2026-12-20 12:00:00+00', '2026-12-20 12:00:00+00')
ON CONFLICT (id) DO NOTHING;

-- Sample order 1: the Umbreon sale, delivered.
INSERT INTO orders (id, listing_id, buyer_id, buyer_name, seller_id, final_cents, fee_cents, seller_receives_cents, status, stripe_checkout_session_id, payment_method, shipping_carrier, shipping_tracking, shipping_address, is_sample, created_at, updated_at)
VALUES ('5a9e0001-0001-4000-8000-000000000011', '5a9e0001-0001-4000-8000-000000000001', 'sample-buyer-1', 'Sample buyer', '148966559056920577', 6666600, 0, 6666600, 'delivered', 'sample_cs_sale_umbreon_holo_psa9', NULL, NULL, NULL, NULL, true, '2026-12-20 12:00:00+00', '2026-12-20 12:00:00+00')
ON CONFLICT (id) DO NOTHING;

-- Sample listing 2: a Mew ex holo, PSA 8 (catalog ex12-88), from a sample seller.
INSERT INTO listings (id, seller_id, seller_name, seller_avatar, card_id, print_slug, kind, company, grade, wear, quantity, price_cents, currency, notes, status, is_sample, created_at, updated_at)
VALUES ('5a9e0002-0002-4000-8000-000000000002', 'sample-seller-1', 'Sample seller', NULL, 'ex12-88', 'holo', 'graded', 'PSA', '8', NULL, 1, 12000, 'USD', 'Sample listing for order-history testing — not a real listing.', 'sold', true, '2026-12-18 12:00:00+00', '2026-12-18 12:00:00+00')
ON CONFLICT (id) DO NOTHING;

-- Sample order 2: Dan's Mew ex purchase, delivered.
INSERT INTO orders (id, listing_id, buyer_id, buyer_name, seller_id, final_cents, fee_cents, seller_receives_cents, status, stripe_checkout_session_id, payment_method, shipping_carrier, shipping_tracking, shipping_address, is_sample, created_at, updated_at)
VALUES ('5a9e0002-0002-4000-8000-000000000012', '5a9e0002-0002-4000-8000-000000000002', '148966559056920577', 'Vexius', 'sample-seller-1', 12000, 0, 12000, 'delivered', 'sample_cs_buy_mew_ex_psa8', NULL, NULL, NULL, NULL, true, '2026-12-18 12:00:00+00', '2026-12-18 12:00:00+00')
ON CONFLICT (id) DO NOTHING;
