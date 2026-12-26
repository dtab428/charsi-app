/**
 * The one home for the order shape. Real checkout orders live in the
 * database (migration 009, via order-store.ts) — getOrderById checks
 * there for a signed-in participant. There is no demo seed anymore:
 * sample orders on an account are ordinary database rows (migration
 * 045 flags them is_sample, which only drives the clear-demo cleanup —
 * the UI never reads it), so every order renders through the same code
 * with no sample treatment anywhere.
 *
 * Nothing here is invented payment or shipping data: an order with no
 * recorded shipping, fee, tax or payment method renders those as
 * "not recorded" instead of inventing values. Real orders fill them
 * from the Stripe webhook (payment method, shipping address) and from
 * the seller (tracking).
 */
import { getDbOrder } from "./order-store";
import type { ProductDelivery } from "./product-delivery";
import type { ProductType } from "./product-types";

/** unpaid → paid → shipped → delivered; refunded; cancelled; disputed. */
export type OrderStatus = "unpaid" | "paid" | "shipped" | "delivered" | "refunded" | "cancelled" | "disputed";
export type OrderRole = "bought" | "sold";

export type OrderPriceBreakdown = {
  /** The card's price. Always present. */
  itemCents: number;
  /** Null when not recorded. */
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
  /**
   * Catalog card art for the row (the `small` image). Real orders get
   * it from order-store via the listing's card id; orders without
   * stored art resolve it by name in order-images.ts instead. Null when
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
 * One order by id, for a signed-in participant only — a buyer or seller
 * who is not a party to the order gets null. Without a viewer id there
 * is nothing to check against, so this returns null.
 */
export async function getOrderById(id: string, viewerId?: string): Promise<Order | null> {
  if (!viewerId) return null;
  return (await getDbOrder(id, viewerId).catch(() => null)) ?? null;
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
