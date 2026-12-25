/**
 * The one home for the order shape. The demo seed (seed-orders.ts) is one
 * source of Orders; real checkout orders in the database (migration 009,
 * via order-store.ts) are the other — getOrderById checks the database
 * first for a signed-in participant, then the seed. The details page
 * never learns which source an order came from.
 *
 * Nothing here is invented payment or shipping data: demo orders carry
 * nulls for shipping, fees, tax, carrier, tracking, address and payment
 * method, and the details page renders those as "not recorded" instead
 * of inventing values. Real orders fill them from the Stripe webhook
 * (payment method, shipping address) and from the seller (tracking).
 */
import { getDbOrder } from "./order-store";
import type { ProductDelivery } from "./product-delivery";
import type { ProductType } from "./product-types";
import { SEED_ORDERS } from "./seed-orders";

/** unpaid → paid → shipped → delivered; refunded; cancelled; disputed. */
export type OrderStatus = "unpaid" | "paid" | "shipped" | "delivered" | "refunded" | "cancelled" | "disputed";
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
  /** True for the slice-1 demo rows and for real sample rows flagged is_sample in the database (migration 045); real checkout orders are false. Sample rows render with a SAMPLE badge and no order actions. */
  isDemo: boolean;
  /**
   * Catalog card art for the row (the `small` image). Real orders get
   * it from order-store via the listing's card id; demo and legacy
   * orders resolve it by name in order-images.ts instead. Null when
   * there is no art — the row renders the name tile.
   */
  imageUrl?: string | null;
  /** A buyer asked for a refund and the seller hasn't decided yet (real orders only). */
  refundRequested?: boolean;
  /**
   * Slice 14 (§16.3): what the order sells — 'card' for every order
   * before migration 022. A non-card order shows `title` instead of
   * `cardName`, and a paid download/key order carries its `delivery`
   * (the file link or the key) for the buyer.
   */
  productType?: ProductType;
  /** The seller's title for a non-card order; null for cards. */
  title?: string | null;
  /** The delivered file/key for a paid download/key order; null otherwise. */
  delivery?: ProductDelivery | null;
};

/**
 * One order by id. With a viewer id, the database is checked first and
 * only returns the order when the viewer is its buyer or seller; without
 * one (or when the database isn't set up) the demo seed is the only
 * source, so demo orders stay viewable without signing in.
 */
export async function getOrderById(id: string, viewerId?: string): Promise<Order | null> {
  if (viewerId) {
    const real = await getDbOrder(id, viewerId).catch(() => null);
    if (real) return real;
  }
  return SEED_ORDERS.find((order) => order.id === id) ?? null;
}

export type OrderTimelineStep = {
  label: string;
  state: "done" | "pending";
};

/**
 * The status timeline for an order: ordered → shipped → delivered, with
 * refunded orders taking the ordered → refunded path instead, unpaid
 * orders showing only the ordered step done, disputed orders showing the
 * dispute, and cancelled orders showing the cancellation. A step is
 * "done" once the order has reached it; later steps are "pending".
 */
export function orderTimeline(order: Order): OrderTimelineStep[] {
  if (order.status === "refunded") {
    return [
      { label: "Ordered", state: "done" },
      { label: "Refunded", state: "done" },
    ];
  }
  if (order.status === "cancelled") {
    return [
      { label: "Ordered", state: "done" },
      { label: "Cancelled", state: "done" },
    ];
  }
  if (order.status === "disputed") {
    return [
      { label: "Ordered", state: "done" },
      { label: "Paid", state: "done" },
      { label: "Disputed", state: "done" },
    ];
  }
  const paid = order.status === "paid" || order.status === "shipped" || order.status === "delivered";
  const shipped = order.status === "shipped" || order.status === "delivered";
  return [
    { label: "Ordered", state: "done" },
    { label: "Paid", state: paid ? "done" : "pending" },
    { label: "Shipped", state: shipped ? "done" : "pending" },
    { label: "Delivered", state: order.status === "delivered" ? "done" : "pending" },
  ];
}
