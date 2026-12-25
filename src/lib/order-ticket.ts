import { getTrackingStatus } from "./carriers";
import { getDbOrder, getOrderRow } from "./order-store";
import { buildOrderSnapshot, type OrderSnapshot } from "./ticket-categories";

/**
 * Server-only: the order snapshot for a pre-filled ticket. One place
 * builds it — the web ticket form, POST /api/tickets, and Discord
 * /ticket all call this, so a ticket about an order always carries
 * the same facts. The snapshot is built from the order row + a live
 * carrier lookup; the client never supplies it.
 *
 * Returns null when the order does not exist or the viewer is not a
 * party to it (buyer or seller) — a stranger cannot pre-fill a
 * ticket off someone else's order. Demo (seed) orders have no DB
 * row, so they return null here; the web form falls back to the seed
 * order's own fields without a live tracking lookup.
 */
export async function snapshotForOrder(
  orderId: string,
  viewerId: string,
): Promise<{ snapshot: OrderSnapshot; buyerId: string; sellerId: string } | null> {
  const row = await getOrderRow(orderId).catch(() => null);
  if (!row) return null;
  if (row.buyerId !== viewerId && row.sellerId !== viewerId) return null;
  const order = await getDbOrder(orderId, viewerId).catch(() => null);
  const tracking = await getTrackingStatus(row.shippingCarrier, row.shippingTracking);
  const snapshot = buildOrderSnapshot(
    {
      id: row.id,
      cardName: order?.cardName ?? row.cardId,
      printLabel: order?.printLabel ?? null,
      condition: order?.condition ?? null,
      priceCents: row.finalCents,
      date: row.date,
      status: row.status,
      buyerName: row.buyerName ?? row.buyerId,
      sellerName: row.sellerName,
      carrier: row.shippingCarrier,
      trackingNumber: row.shippingTracking,
    },
    tracking,
  );
  return { snapshot, buyerId: row.buyerId, sellerId: row.sellerId };
}
