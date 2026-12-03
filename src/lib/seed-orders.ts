/**
 * Demo order history for the Account page. Slice 1 has no checkout webhook
 * yet, so there are no real orders to show — these rows are clearly marked
 * demo data and exist only so the page can be reviewed end to end. Real
 * orders arrive with checkout in slice 3, at which point this file is
 * deleted and getOrderById in orders.ts reads from the database instead.
 *
 * The shape lives in orders.ts; this file is just the demo source. Demo
 * rows carry nulls for shipping, fees, tax, carrier, tracking, address
 * and payment method — the details page renders those as "not recorded",
 * never a made-up tracking number or payment detail.
 */
import type { Order } from "./orders";

export const SEED_ORDERS_NOTE = "Demo orders — real order history arrives with checkout in slice 3.";

export const SEED_ORDERS: Order[] = [
  {
    id: "demo-1001",
    date: "2026-11-14",
    cardName: "Charizard ex",
    printLabel: "Holo",
    condition: "Near Mint",
    priceCents: 75000,
    status: "delivered",
    role: "bought",
    buyer: "you",
    seller: "demo-seller-1",
    breakdown: { itemCents: 75000, shippingCents: null, feesCents: null, taxCents: null, totalCents: 75000 },
    shipping: { carrier: null, trackingNumber: null, address: null },
    paymentMethod: null,
    isDemo: true,
  },
  {
    id: "demo-1002",
    date: "2026-11-09",
    cardName: "Dragonite",
    printLabel: "1st edition holo",
    condition: "Lightly Played",
    priceCents: 42500,
    status: "shipped",
    role: "bought",
    buyer: "you",
    seller: "demo-seller-2",
    breakdown: { itemCents: 42500, shippingCents: null, feesCents: null, taxCents: null, totalCents: 42500 },
    shipping: { carrier: null, trackingNumber: null, address: null },
    paymentMethod: null,
    isDemo: true,
  },
  {
    id: "demo-1003",
    date: "2026-10-28",
    cardName: "Umbreon ex",
    printLabel: "Holo",
    condition: "Near Mint",
    priceCents: 18999,
    status: "delivered",
    role: "sold",
    buyer: "demo-buyer-1",
    seller: "you",
    breakdown: { itemCents: 18999, shippingCents: null, feesCents: null, taxCents: null, totalCents: 18999 },
    shipping: { carrier: null, trackingNumber: null, address: null },
    paymentMethod: null,
    isDemo: true,
  },
  {
    id: "demo-1004",
    date: "2026-10-19",
    cardName: "Gengar ex",
    printLabel: "Reverse holo",
    condition: "Near Mint",
    priceCents: 24000,
    status: "refunded",
    role: "bought",
    buyer: "you",
    seller: "demo-seller-3",
    breakdown: { itemCents: 24000, shippingCents: null, feesCents: null, taxCents: null, totalCents: 24000 },
    shipping: { carrier: null, trackingNumber: null, address: null },
    paymentMethod: null,
    isDemo: true,
  },
];
