/**
 * The one home for the order shape. The demo seed (seed-orders.ts) is one
 * source of Orders today; real checkout orders in slice 3 plug in as a
 * second source behind getOrderById — the details page never learns which
 * source an order came from, so no rewrite is needed when checkout lands.
 *
 * Nothing here is real payment or shipping data: demo orders carry nulls
 * for shipping, fees, tax, carrier, tracking, address and payment method,
 * and the details page renders those as "not recorded" instead of
 * inventing values. Never put a made-up tracking number or payment detail
 * in an Order.
 */
import { SEED_ORDERS } from "./seed-orders";

export type OrderStatus = "delivered" | "shipped" | "paid" | "refunded";
export type OrderRole = "bought" | "sold";

export type OrderPriceBreakdown = {
  /** The card's price. Always present. */
  itemCents: number;
  /** Null when not recorded (every demo order). */
  shippingCents: number | null;
  feesCents: number | null;
  taxCents: number | null;
  totalCents: number;
};

export type OrderShipping = {
  carrier: string | null;
  trackingNumber: string | null;
  address: string | null;
};

export type Order = {
  id: string;
  /** YYYY-MM-DD order date. */
  date: string;
  cardName: string;
  printLabel: string;
  /** Grade or condition as shown on the listing, e.g. "PSA 8" or "Near Mint". Null when not recorded. */
  condition: string | null;
  priceCents: number;
  status: OrderStatus;
  role: OrderRole;
  buyer: string;
  seller: string;
  breakdown: OrderPriceBreakdown;
  shipping: OrderShipping;
  paymentMethod: string | null;
  /** True for the slice-1 demo rows; real checkout orders are false. */
  isDemo: boolean;
};

/** Today this reads the demo seed; slice 3 swaps the source for the database. */
export function getOrderById(id: string): Order | null {
  return SEED_ORDERS.find((order) => order.id === id) ?? null;
}

export type OrderTimelineStep = {
  label: string;
  state: "done" | "pending";
};

/**
 * The status timeline for an order: ordered → shipped → delivered, with
 * refunded orders taking the ordered → refunded path instead. A step is
 * "done" once the order has reached it; later steps are "pending".
 */
export function orderTimeline(order: Order): OrderTimelineStep[] {
  if (order.status === "refunded") {
    return [
      { label: "Ordered", state: "done" },
      { label: "Refunded", state: "done" },
    ];
  }
  const shipped = order.status === "shipped" || order.status === "delivered";
  return [
    { label: "Ordered", state: "done" },
    { label: "Shipped", state: shipped ? "done" : "pending" },
    { label: "Delivered", state: order.status === "delivered" ? "done" : "pending" },
  ];
}
