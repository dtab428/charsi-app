import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALL_TICKET_CATEGORIES,
  buildOrderSnapshot,
  formatTicketPrefill,
  isTicketCategory,
  orderTicketSubject,
  parseOrderSnapshot,
  TICKET_CATEGORIES,
  ticketCategoryHint,
  ticketCategoryLabel,
  ticketCategoryNeedsPhotos,
  ticketFunnelPrompts,
  type OrderSnapshotInput,
} from "./ticket-categories";
import type { TrackingStatus } from "./carriers";

// Ticket categories + order funnel (migration 036): the eBay-style
// set Dan named, the per-category questions, and the order snapshot
// a pre-filled ticket carries. Pure — no DB, no network.

const ORDER: OrderSnapshotInput = {
  id: "00000000-0000-4000-8000-000000000001",
  cardName: "Charizard ex",
  printLabel: "Obsidian Flames · 125/197",
  condition: "PSA 9",
  priceCents: 120000,
  date: "2026-12-20",
  status: "shipped",
  buyerName: "Dan",
  sellerName: "ash",
  carrier: "USPS",
  trackingNumber: "9400111899562968765432",
};

const UNKNOWN_TRACKING: TrackingStatus = {
  status: "unknown",
  estimatedDelivery: null,
  lastEvent: null,
  source: "none",
  trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899562968765432",
};

describe("ticket categories", () => {
  it("is the five-category set Dan named, in funnel order", () => {
    assert.deepEqual(TICKET_CATEGORIES, ["not_received", "taking_too_long", "not_as_described", "damaged", "wrong_item"]);
    for (const category of TICKET_CATEGORIES) assert.equal(isTicketCategory(category), true);
    assert.equal(isTicketCategory("refund"), false);
    assert.equal(isTicketCategory(""), false);
    assert.equal(isTicketCategory(null), false);
  });

  it("labels and hints are plain words", () => {
    assert.equal(ticketCategoryLabel("not_received"), "Order not received");
    assert.equal(ticketCategoryLabel("taking_too_long"), "Order taking too long");
    assert.equal(ticketCategoryLabel("not_as_described"), "Order not as described");
    assert.equal(ticketCategoryLabel("damaged"), "Item arrived damaged");
    assert.equal(ticketCategoryLabel("wrong_item"), "Wrong item received");
    assert.match(ticketCategoryHint("not_as_described"), /near mint/);
    assert.match(ticketCategoryHint("taking_too_long"), /couple of days/);
  });

  it("only not-as-described and damaged need photos", () => {
    assert.equal(ticketCategoryNeedsPhotos("not_as_described"), true);
    assert.equal(ticketCategoryNeedsPhotos("damaged"), true);
    assert.equal(ticketCategoryNeedsPhotos("not_received"), false);
    assert.equal(ticketCategoryNeedsPhotos("taking_too_long"), false);
    assert.equal(ticketCategoryNeedsPhotos("wrong_item"), false);
  });

  it("the funnel asks each category for exactly what it needs", () => {
    const described = ticketFunnelPrompts("not_as_described");
    assert.match(described.join(" "), /photos of the card exactly as you received it, in your hands/);
    assert.match(described.join(" "), /near mint|listing say/);
    const received = ticketFunnelPrompts("not_received");
    assert.match(received.join(" "), /shipping address/);
    assert.match(received.join(" "), /tracking/);
    assert.equal(ticketFunnelPrompts("taking_too_long").some((prompt) => /estimated to arrive/.test(prompt)), true);
    for (const category of TICKET_CATEGORIES) assert.ok(ticketFunnelPrompts(category).length >= 2);
  });

  it("bug is a ticket category, not an order problem — no funnel, no photo requirement", () => {
    // TICKET_CATEGORIES stays the five order-problem categories;
    // bug lives alongside them in ALL_TICKET_CATEGORIES so the
    // order funnel never offers "Bug report".
    assert.equal(TICKET_CATEGORIES.includes("bug" as never), false);
    assert.equal(ALL_TICKET_CATEGORIES.includes("bug"), true);
    assert.equal(isTicketCategory("bug"), true);
    assert.equal(ticketCategoryLabel("bug"), "Bug report");
    assert.match(ticketCategoryHint("bug"), /broken/);
    assert.deepEqual(ticketFunnelPrompts("bug"), []);
    assert.equal(ticketCategoryNeedsPhotos("bug"), false);
  });
});

describe("buildOrderSnapshot", () => {
  it("freezes the order facts with the live tracking answer", () => {
    const snapshot = buildOrderSnapshot(ORDER, UNKNOWN_TRACKING);
    assert.equal(snapshot.orderId, ORDER.id);
    assert.equal(snapshot.cardName, "Charizard ex");
    assert.equal(snapshot.condition, "PSA 9");
    assert.equal(snapshot.priceCents, 120000);
    assert.equal(snapshot.trackingStatus, "unknown");
    assert.equal(snapshot.trackingStatusSource, "none");
    assert.equal(snapshot.trackingUrl, UNKNOWN_TRACKING.trackingUrl);
    assert.equal(snapshot.deliveryStatus, "Shipped — not delivered yet");
  });

  it("marks delivery from the carrier answer, not the order row alone", () => {
    const delivered = buildOrderSnapshot(ORDER, { ...UNKNOWN_TRACKING, status: "delivered", source: "carrier" });
    assert.equal(delivered.deliveryStatus, "Delivered (carrier tracking)");
    const paid = buildOrderSnapshot({ ...ORDER, status: "paid" }, UNKNOWN_TRACKING);
    assert.equal(paid.deliveryStatus, "Paid — not shipped yet");
  });

  it("carries the carrier ETA when the carrier gives one", () => {
    const snapshot = buildOrderSnapshot(ORDER, { ...UNKNOWN_TRACKING, status: "in_transit", source: "carrier", estimatedDelivery: "2026-12-24" });
    assert.equal(snapshot.estimatedDelivery, "2026-12-24");
  });

  it("round-trips through parseOrderSnapshot, and rejects garbage", () => {
    const snapshot = buildOrderSnapshot(ORDER, UNKNOWN_TRACKING);
    assert.deepEqual(parseOrderSnapshot(JSON.parse(JSON.stringify(snapshot))), snapshot);
    assert.equal(parseOrderSnapshot(null), null);
    assert.equal(parseOrderSnapshot("nope"), null);
    assert.equal(parseOrderSnapshot({ cardName: "x" }), null);
  });
});

describe("formatTicketPrefill", () => {
  it("leads with the order facts, then the user's words", () => {
    const snapshot = buildOrderSnapshot(ORDER, UNKNOWN_TRACKING);
    const text = formatTicketPrefill(snapshot, "not_as_described", "The card has a crease the listing never showed.");
    assert.match(text, /\[Order not as described\] Order 00000000/);
    assert.match(text, /Charizard ex · Obsidian Flames · 125\/197 · PSA 9 — \$1200\.00/);
    assert.match(text, /Ordered 2026-12-20 · Shipped — not delivered yet/);
    assert.match(text, /Buyer: Dan · Seller: ash/);
    assert.match(text, /tracking 9400111899562968765432 · tracking says: unknown \(no carrier lookup configured\)/);
    assert.match(text, /The card has a crease the listing never showed\./);
  });

  it("says plainly when there is no carrier or tracking", () => {
    const snapshot = buildOrderSnapshot({ ...ORDER, carrier: null, trackingNumber: null }, { ...UNKNOWN_TRACKING, trackingUrl: null });
    assert.match(formatTicketPrefill(snapshot, "not_received", "Nothing arrived."), /no carrier or tracking recorded/);
  });

  it("subjects carry the category and the card", () => {
    const snapshot = buildOrderSnapshot(ORDER, UNKNOWN_TRACKING);
    assert.equal(orderTicketSubject(snapshot, "taking_too_long"), "Order taking too long — Charizard ex (order 00000000)");
  });
});
