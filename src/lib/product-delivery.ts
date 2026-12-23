import { dbOne } from "./db";
import type { ProductDetails, ProductType } from "./product-types";

/**
 * Payment-confirmed delivery (slice 14, spec §16.3): a digital
 * download delivers its file, a license key delivers its key — and
 * only once payment confirms. The Stripe webhook calls
 * deliverProductPurchase from the unpaid → paid transition, never
 * from checkout creation, so nothing is ever delivered for an unpaid
 * order. Physical items ship and services are coordinated, so they
 * have no delivery row.
 *
 * §25 seam (slice 22): this module is the ONE place a paid sale's
 * product delivery is created — event type `sale.completed`. Slice 22
 * wires notification emission in here (and only here), next to the
 * delivery record, instead of hunting through the webhook handlers.
 * No notifications table, feed, or bell is built in this slice.
 *
 * Secrecy: the key / download URL lives in listings.product_details
 * and is read ONLY here, at delivery time, through
 * getListingProductDetails. It is never selected by the public listing
 * reads, never logged, and never put in a Discord embed or an email.
 * The buyer sees it on their own order page — and nowhere else.
 */

export type DeliverableProductType = "digital_download" | "license_key";

export type ProductDelivery = {
  orderId: string;
  listingId: string;
  productType: DeliverableProductType;
  deliveryUrl: string | null;
  deliveryKey: string | null;
  deliveredAt: string;
};

/**
 * Pure: the delivery payload for a listing's stored details, or null
 * when the type delivers nothing (card / physical / service) or the
 * details are missing the field the type needs. A null here means
 * "do not deliver" — the caller records nothing and the buyer sees
 * the honest "delivery is being prepared" state instead of a broken
 * link or an empty key.
 */
export function deliveryFromDetails(
  productType: ProductType,
  details: ProductDetails | null | undefined,
): { deliveryUrl: string | null; deliveryKey: string | null } | null {
  if (productType === "digital_download") {
    const url = typeof details?.downloadUrl === "string" ? details.downloadUrl : "";
    if (!url) return null;
    return { deliveryUrl: url, deliveryKey: null };
  }
  if (productType === "license_key") {
    const key = typeof details?.licenseKey === "string" ? details.licenseKey : "";
    if (!key) return null;
    return { deliveryUrl: null, deliveryKey: key };
  }
  return null;
}

/** The delivery recorded for one order, or null. Best-effort — null when migration 022 is not applied yet. */
export async function getProductDeliveryForOrder(orderId: string): Promise<ProductDelivery | null> {
  try {
    const row = await dbOne<{
      order_id: string;
      listing_id: string;
      product_type: string;
      delivery_url: string | null;
      delivery_key: string | null;
      delivered_at: string;
    }>(
      `SELECT order_id, listing_id, product_type, delivery_url, delivery_key,
              to_char(delivered_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS delivered_at
         FROM product_deliveries WHERE order_id = $1`,
      [orderId],
    );
    if (!row || (row.product_type !== "digital_download" && row.product_type !== "license_key")) return null;
    return {
      orderId: row.order_id,
      listingId: row.listing_id,
      productType: row.product_type,
      deliveryUrl: row.delivery_url,
      deliveryKey: row.delivery_key,
      deliveredAt: row.delivered_at,
    };
  } catch {
    return null;
  }
}

/**
 * Record a delivery for one order. Idempotent on order_id: a second
 * call for the same order returns the first row, so a redelivered
 * webhook (or both webhook handlers firing for one payment) never
 * delivers twice. Returns null when the row could not be written.
 */
export async function recordProductDelivery(input: {
  orderId: string;
  listingId: string;
  productType: DeliverableProductType;
  deliveryUrl: string | null;
  deliveryKey: string | null;
}): Promise<ProductDelivery | null> {
  try {
    const row = await dbOne<{
      order_id: string;
      listing_id: string;
      product_type: string;
      delivery_url: string | null;
      delivery_key: string | null;
      delivered_at: string;
    }>(
      `INSERT INTO product_deliveries (order_id, listing_id, product_type, delivery_url, delivery_key)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (order_id) DO NOTHING
       RETURNING order_id, listing_id, product_type, delivery_url, delivery_key,
                 to_char(delivered_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS delivered_at`,
      [input.orderId, input.listingId, input.productType, input.deliveryUrl, input.deliveryKey],
    );
    if (row && (row.product_type === "digital_download" || row.product_type === "license_key")) {
      return {
        orderId: row.order_id,
        listingId: row.listing_id,
        productType: row.product_type,
        deliveryUrl: row.delivery_url,
        deliveryKey: row.delivery_key,
        deliveredAt: row.delivered_at,
      };
    }
    // Conflict: the delivery already exists — return it.
    return getProductDeliveryForOrder(input.orderId);
  } catch {
    return null;
  }
}

export type DeliverProductPurchaseDeps = {
  /** Read the listing's stored product details (delivery-only read). */
  readDetails?: (listingId: string) => Promise<ProductDetails | null>;
  /** An already-recorded delivery for the order, if any. */
  readDelivery?: (orderId: string) => Promise<ProductDelivery | null>;
  /** Record the delivery. */
  record?: (input: {
    orderId: string;
    listingId: string;
    productType: DeliverableProductType;
    deliveryUrl: string | null;
    deliveryKey: string | null;
  }) => Promise<ProductDelivery | null>;
};

/**
 * The single funnel for product delivery on a paid sale (§25 seam,
 * event `sale.completed`). The webhook calls this once the order flips
 * unpaid → paid, in both handlers that can flip it
 * (checkout.session.completed and payment_intent.succeeded).
 *
 * Returns the delivery, or null when there is nothing to deliver:
 * the order is not paid yet, the listing is not a download/key, a
 * delivery is already recorded, or the stored details are missing.
 * Never throws — a delivery failure must never fail the webhook; the
 * order stays paid and the buyer sees the "being prepared" state.
 */
export async function deliverProductPurchase(
  order: { id: string; status: string },
  listing: { id: string; productType: ProductType; productDetails?: ProductDetails | null },
  deps: DeliverProductPurchaseDeps = {},
): Promise<ProductDelivery | null> {
  try {
    // The gate: nothing delivers before payment confirms.
    if (order.status !== "paid") return null;
    if (listing.productType !== "digital_download" && listing.productType !== "license_key") return null;
    const readDelivery = deps.readDelivery ?? getProductDeliveryForOrder;
    const existing = await readDelivery(order.id);
    if (existing) return existing;
    const details =
      listing.productDetails !== undefined
        ? listing.productDetails
        : await (deps.readDetails ?? readListingProductDetails)(listing.id);
    const payload = deliveryFromDetails(listing.productType, details);
    if (!payload) return null;
    const record = deps.record ?? recordProductDelivery;
    return await record({
      orderId: order.id,
      listingId: listing.id,
      productType: listing.productType,
      deliveryUrl: payload.deliveryUrl,
      deliveryKey: payload.deliveryKey,
    });
  } catch {
    return null;
  }
}

/**
 * The listing's stored product details — the delivery-only read.
 * Best-effort: null when migration 022 is not applied yet, the row is
 * missing, or the stored value is not an object. Callers outside the
 * delivery path must not use this: public listing reads never select
 * product_details, so a key / download URL can never leak into a
 * listing response, a log, or an embed.
 */
export async function readListingProductDetails(listingId: string): Promise<ProductDetails | null> {
  try {
    const row = await dbOne<{ product_details: unknown }>(`SELECT product_details FROM listings WHERE id = $1`, [listingId]);
    const value = row?.product_details;
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return value as ProductDetails;
  } catch {
    return null;
  }
}
