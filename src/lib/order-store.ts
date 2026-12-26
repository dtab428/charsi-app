import { getCatalog } from "./catalog";
import { dbOne, dbQuery, isDbNotSetupError, isMissingUniqueConstraintError } from "./db";
import { isPaymentsNotSetupError } from "./connect";
import { getProductInfo } from "./marketplace-store";
import type { Order, OrderRole, OrderStatus } from "./orders";
import { printLabel } from "./prints";
import { getProductDeliveryForOrder } from "./product-delivery";
import { WEAR_LABEL, isWear } from "./wear";

/**
 * Server-only data access for real orders and the payment ledger
 * (migration 009). Routes and the Stripe webhook call these; nothing
 * here is imported by client code. Every function throws
 * DatabaseUnavailableError when DATABASE_URL is not set, and returns
 * null / 0 / false when migration 009 is not applied yet (callers
 * treat that as "payments not set up" instead of failing).
 *
 * Orders are created by the checkout route as `unpaid` when the
 * Checkout Session is created, and the webhook flips them to `paid`
 * when checkout.session.completed arrives. The listing is soft-reserved
 * for the same window; the webhook (or the cron sweep) releases it.
 */

/** The order state machine (design Q6/Q10). Disputed orders return to their pre-dispute status when the dispute is won. */
const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  unpaid: ["paid", "cancelled", "disputed"],
  paid: ["shipped", "refunded", "disputed"],
  shipped: ["delivered", "refunded", "disputed"],
  delivered: ["refunded", "disputed"],
  refunded: [],
  cancelled: [],
  disputed: ["paid", "shipped", "delivered", "refunded"],
};

/** Pure: is this status change allowed? */
export function canTransitionOrder(from: OrderStatus, to: OrderStatus): boolean {
  return (ORDER_TRANSITIONS[from] ?? []).includes(to);
}

type OrderDbRow = {
  id: string;
  listingId: string;
  buyerId: string;
  buyerName: string | null;
  sellerId: string;
  finalCents: number;
  feeCents: number;
  sellerReceivesCents: number;
  status: OrderStatus;
  statusBeforeDispute: OrderStatus | null;
  refundRequested: boolean;
  refundReason: string | null;
  stripeCheckoutSessionId: string | null;
  stripePaymentIntentId: string | null;
  stripeChargeId: string | null;
  paymentMethod: string | null;
  shippingCarrier: string | null;
  shippingTracking: string | null;
  shippingAddress: string | null;
  date: string;
  cardId: string;
  printSlug: string;
  kind: string;
  company: string | null;
  grade: string | null;
  wear: string | null;
  sellerName: string;
};

const ORDER_COLS = [
  "o.id",
  'o.listing_id AS "listingId"',
  'o.buyer_id AS "buyerId"',
  'o.buyer_name AS "buyerName"',
  'o.seller_id AS "sellerId"',
  'o.final_cents AS "finalCents"',
  'o.fee_cents AS "feeCents"',
  'o.seller_receives_cents AS "sellerReceivesCents"',
  "o.status",
  'o.status_before_dispute AS "statusBeforeDispute"',
  'o.refund_requested AS "refundRequested"',
  'o.refund_reason AS "refundReason"',
  'o.stripe_checkout_session_id AS "stripeCheckoutSessionId"',
  'o.stripe_payment_intent_id AS "stripePaymentIntentId"',
  'o.stripe_charge_id AS "stripeChargeId"',
  'o.payment_method AS "paymentMethod"',
  'o.shipping_carrier AS "shippingCarrier"',
  'o.shipping_tracking AS "shippingTracking"',
  'o.shipping_address AS "shippingAddress"',
  `to_char(o.created_at, 'YYYY-MM-DD') AS "date"`,
  'l.card_id AS "cardId"',
  'l.print_slug AS "printSlug"',
  "l.kind",
  "l.company",
  "l.grade",
  "l.wear",
  'l.seller_name AS "sellerName"',
].join(", ");

const ORDER_JOIN = "orders o JOIN listings l ON l.id = o.listing_id";

/** Map a DB row onto the shared Order shape, with the role relative to the viewer. */
function toOrder(row: OrderDbRow, viewerId: string): Order {
  const card = getCatalog().cards.find((entry) => entry.id === row.cardId);
  const role: OrderRole = row.buyerId === viewerId ? "bought" : "sold";
  const condition = row.kind === "graded" ? `${row.company ?? ""} ${row.grade ?? ""}`.trim() || null : (row.wear && isWear(row.wear) ? WEAR_LABEL[row.wear] : (row.wear ?? null));
  return {
    id: row.id,
    date: row.date,
    cardName: card?.name ?? row.cardId,
    printLabel: printLabel(row.printSlug),
    condition,
    imageUrl: card?.small ?? null,
    priceCents: row.finalCents,
    status: row.status,
    role,
    buyer: row.buyerId === viewerId ? "you" : (row.buyerName ?? row.buyerId),
    seller: row.sellerId === viewerId ? "you" : row.sellerName,
    // Fees: the DB records fee_cents (zero today). The display rule
    // (design Q4) is "no fee is shown until the model is decided", so
    // a zero fee maps to null ("—") on the page, not $0.00.
    breakdown: { itemCents: row.finalCents, shippingCents: null, feesCents: row.feeCents > 0 ? row.feeCents : null, taxCents: null, totalCents: row.finalCents },
    shipping: { carrier: row.shippingCarrier, trackingNumber: row.shippingTracking, address: row.shippingAddress },
    paymentMethod: row.paymentMethod,
    refundRequested: row.refundRequested,
  };
}

/**
 * Whether the user has any sample (test) orders — the rows migration
 * 045 flags is_sample. The order-history page reads this only to decide
 * whether to show the quiet "clear demo orders" link at the bottom;
 * sample rows themselves render exactly like real orders, with no badge
 * or marker anywhere. Best-effort: a pre-045 database has no flag and
 * this returns false instead of failing the page.
 */
export async function hasSampleOrdersForUser(userId: string): Promise<boolean> {
  try {
    const row = await dbOne<{ n: string }>(
      `SELECT COUNT(*)::text AS "n" FROM orders WHERE is_sample AND (buyer_id = $1 OR seller_id = $1)`,
      [userId],
    );
    return Number(row?.n ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * Delete the user's sample (test) orders — the rows migration 045 flags
 * is_sample — plus the sample listings behind them, so clearing sample
 * data leaves nothing behind. Returns how many orders were removed.
 * Best-effort: a pre-045 database has no flag and nothing is deleted.
 * The listings delete only touches rows flagged is_sample, never a real
 * listing a sample order happened to reference (orders are deleted
 * first — the listing FK has no cascade).
 */
export async function deleteSampleOrdersForUser(userId: string): Promise<number> {
  try {
    const listingRows = await dbQuery<{ listing_id: string }>(
      `SELECT listing_id FROM orders WHERE is_sample AND (buyer_id = $1 OR seller_id = $1)`,
      [userId],
    );
    if (listingRows.length === 0) return 0;
    const deleted = await dbQuery<{ id: string }>(
      `DELETE FROM orders WHERE is_sample AND (buyer_id = $1 OR seller_id = $1) RETURNING id`,
      [userId],
    );
    const listingIds = [...new Set(listingRows.map((row) => row.listing_id))];
    await dbQuery(`DELETE FROM listings WHERE id = ANY($1) AND is_sample`, [listingIds]);
    return deleted.length;
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return 0;
    throw error;
  }
}

/**
 * Create an order. Idempotent on (Checkout Session, listing):
 * migration 054 makes the session id unique per (session, listing),
 * so a retry returns the existing row's id — and a cart checkout can
 * hold N orders on one session, one per listing.
 *
 * Pre-054 databases still carry the old UNIQUE(session id) from
 * migration 009, so the composite ON CONFLICT is rejected (42P10):
 * the insert falls back to the legacy single-order conflict, and
 * single checkout keeps working until 054 is applied. A multi
 * checkout on a pre-054 database conflicts on the session id alone
 * and finds another listing's order — that is not our order, so the
 * conflict lookup below answers null and the funnel fails closed
 * instead of recording a wrong order.
 */
export async function createOrder(input: {
  listingId: string;
  buyerId: string;
  buyerName: string | null;
  sellerId: string;
  finalCents: number;
  feeCents: number;
  sellerReceivesCents: number;
  stripeCheckoutSessionId: string;
  /** 'unpaid' when the session is created; 'paid' when the webhook creates the order as a fallback. */
  status?: "unpaid" | "paid";
  /**
   * The drop claim this order pays for (slice 13, one unit). Stored
   * best-effort — a pre-021 database swallows the UPDATE and the
   * webhook still reads the claim from the session metadata.
   */
  dropClaimId?: string | null;
}): Promise<string | null> {
  try {
    let row: { id: string } | null;
    try {
      row = await insertOrder(input, "(stripe_checkout_session_id, listing_id)");
    } catch (error) {
      if (!isMissingUniqueConstraintError(error)) throw error;
      row = await insertOrder(input, "(stripe_checkout_session_id)");
    }
    let id: string | null = null;
    if (row) id = row.id;
    else {
      // Conflict: the order already exists — return its id, but only
      // when it is THIS listing's order (see the pre-054 note above).
      const existing = await getOrderBySessionAndListing(input.stripeCheckoutSessionId, input.listingId);
      id = existing?.id ?? null;
    }
    if (id && input.dropClaimId) {
      try {
        await dbQuery(`UPDATE orders SET drop_claim_id = $2 WHERE id = $1`, [id, input.dropClaimId]);
      } catch {
        // No drop_claim_id column until migration 021 is applied.
      }
    }
    return id;
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return null;
    throw error;
  }
}

/** One order insert, with the caller's ON CONFLICT target. The target is a fixed literal from this module, never user input. */
async function insertOrder(
  input: {
    listingId: string;
    buyerId: string;
    buyerName: string | null;
    sellerId: string;
    finalCents: number;
    feeCents: number;
    sellerReceivesCents: number;
    stripeCheckoutSessionId: string;
    status?: "unpaid" | "paid";
  },
  conflictTarget: "(stripe_checkout_session_id, listing_id)" | "(stripe_checkout_session_id)",
): Promise<{ id: string } | null> {
  return dbOne<{ id: string }>(
    `INSERT INTO orders (listing_id, buyer_id, buyer_name, seller_id, final_cents, fee_cents, seller_receives_cents, status, stripe_checkout_session_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT ${conflictTarget} DO NOTHING
       RETURNING id`,
    [input.listingId, input.buyerId, input.buyerName, input.sellerId, input.finalCents, input.feeCents, input.sellerReceivesCents, input.status ?? "unpaid", input.stripeCheckoutSessionId],
  );
}

/**
 * The drop claim an order pays for (slice 13), or null when there is
 * none / migration 021 is not applied. The webhook uses this on the
 * payment_intent.succeeded path, where the session metadata is not in
 * hand — checkout.session.completed reads the metadata directly.
 */
export async function getOrderDropClaimId(orderId: string): Promise<string | null> {
  try {
    const row = await dbOne<{ drop_claim_id: string | null }>(`SELECT drop_claim_id FROM orders WHERE id = $1`, [orderId]);
    return typeof row?.drop_claim_id === "string" ? row.drop_claim_id : null;
  } catch {
    return null;
  }
}

/**
 * Record coupon attribution on an order (slice 15, migration 023).
 * Best-effort: a pre-023 database has no such columns, so the update
 * fails and this returns false — checkout never fails for it, the
 * order simply carries no attribution. Callers pass only the fields
 * they have; omitted fields are left alone. The referrerId field is
 * kept for the rows checkout used to write (pre-redesign): attribution
 * now happens at sign-up, not at checkout (spec §16.3), so nothing
 * passes a referrer anymore.
 */
export async function recordOrderAttribution(
  orderId: string,
  input: { couponCode?: string | null; discountCents?: number | null; referrerId?: string | null },
): Promise<boolean> {
  const sets: string[] = [];
  const params: unknown[] = [orderId];
  const push = (column: string, value: unknown) => {
    params.push(value);
    sets.push(`${column} = $${params.length}`);
  };
  if (input.couponCode !== undefined) push("coupon_code", input.couponCode);
  if (input.discountCents !== undefined) push("discount_cents", input.discountCents);
  if (input.referrerId !== undefined) push("referrer_id", input.referrerId);
  if (sets.length === 0) return false;
  try {
    const rows = await dbQuery<{ id: string }>(`UPDATE orders SET ${sets.join(", ")} WHERE id = $1 RETURNING id`, params);
    return rows.length > 0;
  } catch {
    // Pre-023 database (or payments not set up): no attribution columns.
    return false;
  }
}

/**
 * One order by id, for a participant only — a buyer or seller who is not
 * a party to the order gets null. Returns the public Order shape, or
 * null when the order is missing, 009 is not applied, or the viewer is
 * not a party.
 */
export async function getDbOrder(id: string, viewerId: string): Promise<Order | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  try {
    const row = await dbOne<OrderDbRow>(`SELECT ${ORDER_COLS} FROM ${ORDER_JOIN} WHERE o.id = $1 AND (o.buyer_id = $2 OR o.seller_id = $2)`, [id, viewerId]);
    if (!row) return null;
    const order = toOrder(row, viewerId);
    // Slice 14 (§16.3): product type + title + delivery, best-effort —
    // a pre-022 database answers null and the order renders as a card.
    // A non-card order is named by its title, and a paid download/key
    // order carries its delivery for the order page.
    const product = await getProductInfo(row.listingId).catch(() => null);
    if (product && product.productType !== "card") {
      order.cardName = product.title ?? "Item";
      order.condition = null;
      order.productType = product.productType;
      order.title = product.title;
      if (order.status === "paid" || order.status === "shipped" || order.status === "delivered") {
        order.delivery = await getProductDeliveryForOrder(order.id).catch(() => null);
      }
    }
    return order;
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return null;
    throw error;
  }
}

/** The newest non-cancelled order for a listing, if any — the listing page's payment state. */
export async function getOrderForListing(listingId: string): Promise<OrderDbRow | null> {
  try {
    return await dbOne<OrderDbRow>(
      `SELECT ${ORDER_COLS} FROM ${ORDER_JOIN} WHERE o.listing_id = $1 AND o.status <> 'cancelled' ORDER BY o.created_at DESC LIMIT 1`,
      [listingId],
    );
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return null;
    throw error;
  }
}

/** The user's real orders (bought and sold), newest first. Empty when 009 is not applied. Sample rows (migration 045, is_sample) are ordinary rows here — they render exactly like real orders; the flag only drives the clear-demo cleanup. */
export async function listOrdersForUser(userId: string): Promise<Order[]> {
  try {
    const rows = await dbQuery<OrderDbRow>(
      `SELECT ${ORDER_COLS} FROM ${ORDER_JOIN} WHERE o.buyer_id = $1 OR o.seller_id = $1 ORDER BY o.created_at DESC LIMIT 50`,
      [userId],
    );
    return rows.map((row) => toOrder(row, userId));
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return [];
    throw error;
  }
}

export async function getOrderBySessionId(sessionId: string): Promise<OrderDbRow | null> {
  try {
    return await dbOne<OrderDbRow>(`SELECT ${ORDER_COLS} FROM ${ORDER_JOIN} WHERE o.stripe_checkout_session_id = $1`, [sessionId]);
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return null;
    throw error;
  }
}

/** The order for one (session, listing) pair — the createOrder conflict lookup, so a retry finds its own row even when the session carries N orders. */
export async function getOrderBySessionAndListing(sessionId: string, listingId: string): Promise<OrderDbRow | null> {
  try {
    return await dbOne<OrderDbRow>(`SELECT ${ORDER_COLS} FROM ${ORDER_JOIN} WHERE o.stripe_checkout_session_id = $1 AND o.listing_id = $2`, [sessionId, listingId]);
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return null;
    throw error;
  }
}

/** Every order on a Checkout Session, oldest first — a cart checkout shares one session across N orders, so the webhook flips all of them, not just the first. */
export async function getOrdersBySessionId(sessionId: string): Promise<OrderDbRow[]> {
  try {
    return await dbQuery<OrderDbRow>(`SELECT ${ORDER_COLS} FROM ${ORDER_JOIN} WHERE o.stripe_checkout_session_id = $1 ORDER BY o.created_at ASC`, [sessionId]);
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return [];
    throw error;
  }
}

/** Every order on a PaymentIntent, oldest first — a cart checkout's orders share one PaymentIntent too. */
export async function getOrdersByPaymentIntentId(paymentIntentId: string): Promise<OrderDbRow[]> {
  try {
    return await dbQuery<OrderDbRow>(`SELECT ${ORDER_COLS} FROM ${ORDER_JOIN} WHERE o.stripe_payment_intent_id = $1 ORDER BY o.created_at ASC`, [paymentIntentId]);
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return [];
    throw error;
  }
}

/** Every order on a charge, oldest first — a cart checkout's orders share one charge, so a refund or dispute touches all of them. */
export async function getOrdersByChargeId(chargeId: string): Promise<OrderDbRow[]> {
  try {
    return await dbQuery<OrderDbRow>(`SELECT ${ORDER_COLS} FROM ${ORDER_JOIN} WHERE o.stripe_charge_id = $1 ORDER BY o.created_at ASC`, [chargeId]);
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return [];
    throw error;
  }
}

export async function getOrderByPaymentIntentId(paymentIntentId: string): Promise<OrderDbRow | null> {
  try {
    return await dbOne<OrderDbRow>(`SELECT ${ORDER_COLS} FROM ${ORDER_JOIN} WHERE o.stripe_payment_intent_id = $1 ORDER BY o.created_at DESC LIMIT 1`, [paymentIntentId]);
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return null;
    throw error;
  }
}

export async function getOrderByChargeId(chargeId: string): Promise<OrderDbRow | null> {
  try {
    return await dbOne<OrderDbRow>(`SELECT ${ORDER_COLS} FROM ${ORDER_JOIN} WHERE o.stripe_charge_id = $1 ORDER BY o.created_at DESC LIMIT 1`, [chargeId]);
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * Move an order to a new status, enforcing the state machine. Moving to
 * `disputed` remembers the current status so a won dispute can restore
 * it; moving out of `disputed` clears the memory. Returns the order id
 * and its new status, or null when the transition is not allowed / the
 * order is missing.
 * Extra fields (tracking, payment ids, refund flags) ride along in the
 * same update so a state change and its data land together. Returns the
 * order id and its new status (callers re-read the joined row when they
 * need card/listing details).
 */
export async function updateOrderStatus(
  id: string,
  to: OrderStatus,
  extra: { shippingCarrier?: string | null; shippingTracking?: string | null; shippingAddress?: string | null; paymentMethod?: string | null; stripePaymentIntentId?: string | null; stripeChargeId?: string | null; refundRequested?: boolean; refundReason?: string | null } = {},
): Promise<{ id: string; status: OrderStatus } | null> {
  try {
    const current = await dbOne<{ status: OrderStatus; statusBeforeDispute: OrderStatus | null }>(
      `SELECT status, status_before_dispute AS "statusBeforeDispute" FROM orders WHERE id = $1`,
      [id],
    );
    if (!current) return null;
    if (!canTransitionOrder(current.status, to)) return null;
    const sets: string[] = ["status = $2", "updated_at = now()"];
    const params: unknown[] = [id, to];
    if (to === "disputed") {
      params.push(current.status);
      sets.push(`status_before_dispute = $${params.length}`);
    } else if (current.status === "disputed") {
      sets.push("status_before_dispute = NULL");
    }
    const push = (column: string, value: unknown) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };
    if (extra.shippingCarrier !== undefined) push("shipping_carrier", extra.shippingCarrier);
    if (extra.shippingTracking !== undefined) push("shipping_tracking", extra.shippingTracking);
    if (extra.shippingAddress !== undefined) push("shipping_address", extra.shippingAddress);
    if (extra.paymentMethod !== undefined) push("payment_method", extra.paymentMethod);
    if (extra.stripePaymentIntentId !== undefined) push("stripe_payment_intent_id", extra.stripePaymentIntentId);
    if (extra.stripeChargeId !== undefined) push("stripe_charge_id", extra.stripeChargeId);
    if (extra.refundRequested !== undefined) push("refund_requested", extra.refundRequested);
    if (extra.refundReason !== undefined) push("refund_reason", extra.refundReason);
    const updated = await dbOne<{ id: string; status: OrderStatus }>(
      `UPDATE orders SET ${sets.join(", ")} WHERE id = $1 AND status = $${params.length + 1} RETURNING id, status`,
      [...params, current.status],
    );
    if (updated && to === "shipped") {
      // Delivery watch (migration 036): stamp when the seller marked
      // it shipped, so lateness can be measured from the ship date
      // when the carrier gives no ETA. Best-effort — a pre-036
      // database has no such column, and the update must never fail
      // the shipment itself.
      try {
        await dbQuery(`UPDATE orders SET shipped_at = now() WHERE id = $1 AND shipped_at IS NULL`, [id]);
      } catch {
        // Pre-036 database: no shipped_at column, the watch falls back
        // to updated_at.
      }
    }
    return updated;
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return null;
    throw error;
  }
}

/** One order row by id (joined with its listing), or null. Used by the order-actions route, which needs the buyer/seller ids. */
export async function getOrderRow(id: string): Promise<OrderDbRow | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  try {
    return await dbOne<OrderDbRow>(`SELECT ${ORDER_COLS} FROM ${ORDER_JOIN} WHERE o.id = $1`, [id]);
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * Set (or clear) a buyer's refund request. Only on a paid, shipped or
 * delivered order, and only when the request state actually changes.
 * Returns false when there is nothing to change.
 */
export async function setRefundRequest(id: string, requested: boolean, reason?: string | null): Promise<boolean> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `UPDATE orders
          SET refund_requested = $2, refund_reason = $3, updated_at = now()
        WHERE id = $1 AND status IN ('paid', 'shipped', 'delivered') AND refund_requested <> $2
      RETURNING id`,
      [id, requested, requested ? (reason ?? null) : null],
    );
    return rows.length > 0;
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return false;
    throw error;
  }
}

/** Cancel every unpaid order on a listing — the "Winner didn't pay" release. Returns how many were cancelled. */
export async function cancelOrdersForListing(listingId: string): Promise<number> {
  try {
    const rows = await dbQuery<{ id: string }>(`UPDATE orders SET status = 'cancelled', updated_at = now() WHERE listing_id = $1 AND status = 'unpaid' RETURNING id`, [listingId]);
    return rows.length;
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return 0;
    throw error;
  }
}

export type PaymentEventType =
  | "checkout_completed"
  | "payment_succeeded"
  | "payment_failed"
  | "refund"
  | "dispute_opened"
  | "dispute_closed"
  | "payout_paid"
  | "payout_failed"
  | "transfer_created";

/**
 * Record one ledger row. Idempotent on the Stripe event id: a second
 * delivery of the same event inserts nothing and returns false — the
 * webhook uses that to skip re-processing.
 */
export async function recordPaymentEvent(input: { orderId: string | null; type: PaymentEventType; stripeEventId: string; amountCents?: number | null }): Promise<boolean> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `INSERT INTO payment_events (order_id, type, stripe_event_id, amount_cents) VALUES ($1, $2, $3, $4)
       ON CONFLICT (stripe_event_id) DO NOTHING RETURNING id`,
      [input.orderId, input.type, input.stripeEventId, input.amountCents ?? null],
    );
    return rows.length > 0;
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return false;
    throw error;
  }
}

/** True when this Stripe event id is already in the ledger. */
export async function isPaymentEventSeen(stripeEventId: string): Promise<boolean> {
  try {
    const row = await dbOne<{ id: string }>(`SELECT id FROM payment_events WHERE stripe_event_id = $1`, [stripeEventId]);
    return row !== null;
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return false;
    throw error;
  }
}

/**
 * Soft-reserve a fixed-price listing for a buyer (design Q1): active →
 * reserved for one hour while they pay. Returns false when the listing
 * is not active (or is reserved for someone else). A second call by the
 * same buyer extends the window instead of failing.
 */
export async function reserveListing(listingId: string, buyerId: string): Promise<boolean> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `UPDATE listings
          SET status = 'reserved', reserved_until = now() + interval '1 hour', reserved_by = $2, updated_at = now()
        WHERE id = $1 AND listing_type = 'fixed' AND status = 'active'
      RETURNING id`,
      [listingId, buyerId],
    );
    if (rows.length > 0) return true;
    const extended = await dbQuery<{ id: string }>(
      `UPDATE listings
          SET reserved_until = now() + interval '1 hour', updated_at = now()
        WHERE id = $1 AND listing_type = 'fixed' AND status = 'reserved' AND reserved_by = $2
      RETURNING id`,
      [listingId, buyerId],
    );
    return extended.length > 0;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** Open the one-hour payment window on a reserved auction for its winner (the listing is already reserved; this only stamps the window). */
export async function extendAuctionPaymentWindow(listingId: string, winnerId: string): Promise<boolean> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `UPDATE listings
          SET reserved_until = now() + interval '1 hour', reserved_by = $2, updated_at = now()
        WHERE id = $1 AND listing_type = 'auction' AND status = 'reserved' AND current_bidder_id = $2
      RETURNING id`,
      [listingId, winnerId],
    );
    return rows.length > 0;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** Release a soft reservation back to active — on session expiry/cancel, or when the window lapsed. */
export async function releaseReservation(listingId: string, buyerId?: string): Promise<boolean> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `UPDATE listings
          SET status = 'active', reserved_until = NULL, reserved_by = NULL, updated_at = now()
        WHERE id = $1 AND listing_type = 'fixed' AND status = 'reserved'
          AND (reserved_until IS NULL OR reserved_until <= now() ${buyerId ? "OR reserved_by = $2" : ""})
      RETURNING id`,
      buyerId ? [listingId, buyerId] : [listingId],
    );
    return rows.length > 0;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** Payment confirmed: a reserved listing becomes sold. Returns false when the listing is not reserved. */
export async function markListingSold(listingId: string): Promise<boolean> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `UPDATE listings SET status = 'sold', reserved_until = NULL, reserved_by = NULL, updated_at = now() WHERE id = $1 AND status = 'reserved' RETURNING id`,
      [listingId],
    );
    return rows.length > 0;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** Cron sweep (design Q1): stale soft reservations (window lapsed) go back to active. Returns how many were released. */
export async function sweepStaleReservations(): Promise<number> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `UPDATE listings
          SET status = 'active', reserved_until = NULL, reserved_by = NULL, updated_at = now()
        WHERE listing_type = 'fixed' AND status = 'reserved' AND reserved_until IS NOT NULL AND reserved_until <= now()
      RETURNING id`,
      [],
    );
    return rows.length;
  } catch (error) {
    if (isDbNotSetupError(error)) return 0;
    throw error;
  }
}
