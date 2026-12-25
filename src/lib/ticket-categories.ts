/**
 * Support-ticket categories + the order funnel (Dec 25, 2026, Dan on a
 * voice call): "Get help with this order" generates the ticket already
 * filled with the exact order, and the funnel branches by issue
 * category, asking the user for exactly what that category needs.
 *
 * Categories are the eBay-style set Dan named: order not received,
 * order taking too long, order not as described (listing said near
 * mint, card arrived worse), plus damaged and wrong-item, which fit
 * the same funnel naturally. "bug" is a sixth ticket category, not
 * an order problem: a bug report is a ticket with category "bug"
 * (Dec 25, Dan's bug-report flow) — it carries no order snapshot and
 * no funnel prompts, and it never appears in the order funnel's
 * category list (TICKET_CATEGORIES stays the five).
 *
 * The order snapshot is the order's facts frozen at ticket time —
 * order id, card, grade, buyer, seller, price, order date, carrier,
 * tracking number, tracking status and delivery status — so whoever
 * answers the ticket sees everything without looking anything up. It
 * is built server-side from the order row + the carrier layer, never
 * trusted from the client.
 */

import type { TrackingStatus } from "./carriers";

export type TicketCategory = "not_received" | "taking_too_long" | "not_as_described" | "damaged" | "wrong_item" | "bug";

export const TICKET_CATEGORIES: TicketCategory[] = ["not_received", "taking_too_long", "not_as_described", "damaged", "wrong_item"];

/** Every ticket category, order problems plus bug reports — the store's guard, not the order funnel's list. */
export const ALL_TICKET_CATEGORIES: TicketCategory[] = [...TICKET_CATEGORIES, "bug"];

export function isTicketCategory(value: unknown): value is TicketCategory {
  return (
    value === "not_received" ||
    value === "taking_too_long" ||
    value === "not_as_described" ||
    value === "damaged" ||
    value === "wrong_item" ||
    value === "bug"
  );
}

export function ticketCategoryLabel(category: TicketCategory): string {
  if (category === "not_received") return "Order not received";
  if (category === "taking_too_long") return "Order taking too long";
  if (category === "not_as_described") return "Order not as described";
  if (category === "damaged") return "Item arrived damaged";
  if (category === "bug") return "Bug report";
  return "Wrong item received";
}

/** One-line help under each category in the form — what it covers, in Dan's words. */
export function ticketCategoryHint(category: TicketCategory): string {
  if (category === "not_received") return "Tracking shows it never arrived, or there is no tracking at all.";
  if (category === "taking_too_long") return "It shipped but is past its delivery estimate — even a couple of days late counts.";
  if (category === "not_as_described") return "The listing said one thing (e.g. near mint) and the card you got is worse.";
  if (category === "damaged") return "The card or packaging arrived damaged in shipping.";
  if (category === "bug") return "Something on the site or the bot is broken — what happened, and where?";
  return "You got a different card than the one you ordered.";
}

/** Pure: does this category need photos of the item as received? */
export function ticketCategoryNeedsPhotos(category: TicketCategory): boolean {
  return category === "not_as_described" || category === "damaged";
}

/**
 * Pure: what the funnel asks for after the pre-filled ticket, per
 * category. These are the exact questions the user must answer so a
 * reviewer can act without going back for more — photos of the card
 * in hand for not-as-described/damaged, tracking + address
 * confirmation for not-received, and what actually arrived for
 * wrong-item.
 */
export function ticketFunnelPrompts(category: TicketCategory): string[] {
  if (category === "bug") {
    // Bug reports are not an order funnel — the bug form asks its
    // own two questions (what happened, where), so there are no
    // funnel prompts here. Callers that render "what support needs
    // next" must skip the section when this is empty.
    return [];
  }
  if (category === "not_received") {
    return [
      "Confirm the shipping address the order was sent to.",
      "When did you last check the tracking, and what did it say?",
      "Has the carrier left any delivery notice or attempted delivery?",
    ];
  }
  if (category === "taking_too_long") {
    return [
      "What date was the order estimated to arrive?",
      "What does the tracking say right now?",
      "Has the seller replied since it shipped?",
    ];
  }
  if (category === "not_as_described") {
    return [
      "Upload photos of the card exactly as you received it, in your hands — front, back, and a close-up of every flaw.",
      "What did the listing say (grade or condition), and what is wrong with the card you got?",
      "Would a replacement, a partial refund, or a full return fix this for you?",
    ];
  }
  if (category === "damaged") {
    return [
      "Upload photos of the damage — the card and the packaging it arrived in.",
      "Was the packaging itself damaged, or just the card inside?",
      "Would a replacement or a refund fix this for you?",
    ];
  }
  return [
    "What did you order, and what actually arrived?",
    "Upload a photo of the item you received if you can.",
    "Would the right card, or a refund, fix this for you?",
  ];
}

/** The order facts a pre-filled ticket carries. Built server-side; see buildOrderSnapshot. */
export type OrderSnapshot = {
  orderId: string;
  cardName: string;
  printLabel: string | null;
  condition: string | null;
  priceCents: number;
  orderDate: string;
  status: string;
  buyerName: string;
  sellerName: string;
  carrier: string | null;
  trackingNumber: string | null;
  trackingStatus: string;
  trackingStatusSource: string;
  estimatedDelivery: string | null;
  trackingUrl: string | null;
  deliveryStatus: string;
};

export type OrderSnapshotInput = {
  id: string;
  cardName: string;
  printLabel?: string | null;
  condition: string | null;
  priceCents: number;
  date: string;
  status: string;
  buyerName: string;
  sellerName: string;
  carrier: string | null;
  trackingNumber: string | null;
};

/**
 * Pure: freeze an order + its live tracking lookup into the snapshot
 * a ticket carries. `tracking` is the carrier layer's answer (or its
 * honest "unknown" when no carrier API is configured) — the snapshot
 * records the source too, so a reviewer can tell a carrier-confirmed
 * "delivered" from "no tracking lookup available".
 */
export function buildOrderSnapshot(order: OrderSnapshotInput, tracking: TrackingStatus): OrderSnapshot {
  const deliveryStatus =
    tracking.status === "delivered"
      ? "Delivered (carrier tracking)"
      : order.status === "delivered"
        ? "Marked delivered on Charsi"
        : order.status === "shipped"
          ? "Shipped — not delivered yet"
          : order.status === "paid"
            ? "Paid — not shipped yet"
            : `Order is ${order.status}`;
  return {
    orderId: order.id,
    cardName: order.cardName,
    printLabel: order.printLabel ?? null,
    condition: order.condition,
    priceCents: order.priceCents,
    orderDate: order.date,
    status: order.status,
    buyerName: order.buyerName,
    sellerName: order.sellerName,
    carrier: order.carrier,
    trackingNumber: order.trackingNumber,
    trackingStatus: tracking.status,
    trackingStatusSource: tracking.source,
    estimatedDelivery: tracking.estimatedDelivery,
    trackingUrl: tracking.trackingUrl,
    deliveryStatus,
  };
}

/** Pure: validate a snapshot read back from the DB — null when it is not one. */
export function parseOrderSnapshot(value: unknown): OrderSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const snapshot = value as Record<string, unknown>;
  if (typeof snapshot.orderId !== "string" || typeof snapshot.cardName !== "string") return null;
  if (typeof snapshot.priceCents !== "number" || typeof snapshot.orderDate !== "string") return null;
  if (typeof snapshot.status !== "string" || typeof snapshot.buyerName !== "string" || typeof snapshot.sellerName !== "string") return null;
  return {
    orderId: snapshot.orderId,
    cardName: snapshot.cardName,
    printLabel: typeof snapshot.printLabel === "string" ? snapshot.printLabel : null,
    condition: typeof snapshot.condition === "string" ? snapshot.condition : null,
    priceCents: snapshot.priceCents,
    orderDate: snapshot.orderDate,
    status: snapshot.status,
    buyerName: snapshot.buyerName,
    sellerName: snapshot.sellerName,
    carrier: typeof snapshot.carrier === "string" ? snapshot.carrier : null,
    trackingNumber: typeof snapshot.trackingNumber === "string" ? snapshot.trackingNumber : null,
    trackingStatus: typeof snapshot.trackingStatus === "string" ? snapshot.trackingStatus : "unknown",
    trackingStatusSource: typeof snapshot.trackingStatusSource === "string" ? snapshot.trackingStatusSource : "none",
    estimatedDelivery: typeof snapshot.estimatedDelivery === "string" ? snapshot.estimatedDelivery : null,
    trackingUrl: typeof snapshot.trackingUrl === "string" ? snapshot.trackingUrl : null,
    deliveryStatus: typeof snapshot.deliveryStatus === "string" ? snapshot.deliveryStatus : "",
  };
}

/** Pure: the pre-filled ticket message — the order facts first, then the user's own words. */
export function formatTicketPrefill(snapshot: OrderSnapshot, category: TicketCategory, userMessage: string): string {
  const dollars = `$${(snapshot.priceCents / 100).toFixed(2)}`;
  const lines = [
    `[${ticketCategoryLabel(category)}] Order ${snapshot.orderId}`,
    `${snapshot.cardName}${snapshot.printLabel ? ` · ${snapshot.printLabel}` : ""}${snapshot.condition ? ` · ${snapshot.condition}` : ""} — ${dollars}`,
    `Ordered ${snapshot.orderDate} · ${snapshot.deliveryStatus}`,
    `Buyer: ${snapshot.buyerName} · Seller: ${snapshot.sellerName}`,
  ];
  if (snapshot.carrier || snapshot.trackingNumber) {
    lines.push(
      `Shipping: ${snapshot.carrier ?? "carrier not recorded"}${snapshot.trackingNumber ? ` · tracking ${snapshot.trackingNumber}` : ""} · tracking says: ${snapshot.trackingStatus}${snapshot.trackingStatusSource === "none" ? " (no carrier lookup configured)" : ""}`,
    );
  } else {
    lines.push("Shipping: no carrier or tracking recorded.");
  }
  if (snapshot.estimatedDelivery) lines.push(`Estimated delivery: ${snapshot.estimatedDelivery}.`);
  lines.push("", userMessage);
  return lines.join("\n");
}

/** Pure: the subject line for a pre-filled order ticket. */
export function orderTicketSubject(snapshot: OrderSnapshot, category: TicketCategory): string {
  return `${ticketCategoryLabel(category)} — ${snapshot.cardName} (order ${snapshot.orderId.slice(0, 8)})`;
}
