/**
 * Demo order history for the Account page. Slice 1 has no checkout webhook
 * yet, so there are no real orders to show — these rows are clearly marked
 * demo data and exist only so the page can be reviewed end to end. Real
 * orders arrive with checkout in slice 3, at which point this file is
 * deleted.
 */
export type SeedOrderStatus = "delivered" | "shipped" | "paid" | "refunded";

export type SeedOrder = {
  id: string;
  date: string;
  cardName: string;
  printLabel: string;
  priceCents: number;
  status: SeedOrderStatus;
  seller: string;
  role: "bought" | "sold";
};

export const SEED_ORDERS_NOTE = "Demo orders — real order history arrives with checkout in slice 3.";

export const SEED_ORDERS: SeedOrder[] = [
  { id: "demo-1001", date: "2026-11-14", cardName: "Charizard ex", printLabel: "Holo", priceCents: 75000, status: "delivered", seller: "demo-seller-1", role: "bought" },
  { id: "demo-1002", date: "2026-11-09", cardName: "Dragonite", printLabel: "1st edition holo", priceCents: 42500, status: "shipped", seller: "demo-seller-2", role: "bought" },
  { id: "demo-1003", date: "2026-10-28", cardName: "Umbreon ex", printLabel: "Holo", priceCents: 18999, status: "delivered", seller: "you", role: "sold" },
  { id: "demo-1004", date: "2026-10-19", cardName: "Gengar ex", printLabel: "Reverse holo", priceCents: 24000, status: "refunded", seller: "demo-seller-3", role: "bought" },
];
