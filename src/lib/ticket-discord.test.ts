import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildTicketDMComponents, buildTicketDMEmbed } from "./ticket-discord";
import type { Ticket } from "./tickets";

// Ticket DM (migration 036, reworked Dec 25 after Dan's read of the
// form): the DM is an update channel, not a copy of the ticket — a
// short confirmation (card + price, a link to the ticket) at
// creation, and an update DM with the same link on every reply or
// status change via the slice-22 feed. Pure builders; no test ever
// DMs anyone.

function ticket(): Ticket {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    reporterId: "111111111111111111",
    reporterName: "Dan",
    subject: "Order not as described — Charizard ex (order 00000000)",
    message: "[Order not as described] Order 00000000-0000-4000-8000-000000000001\nCharizard ex · PSA 9 — $1200.00\n\nThe card has a crease.",
    listingId: null,
    orderId: "00000000-0000-4000-8000-000000000001",
    source: "web",
    status: "open",
    assigneeId: null,
    assigneeName: null,
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
    closedAt: null,
    replyCount: 0,
    category: "not_as_described",
    orderSnapshot: {
      orderId: "00000000-0000-4000-8000-000000000001",
      cardName: "Charizard ex",
      printLabel: "Obsidian Flames · 125/197",
      condition: "PSA 9",
      priceCents: 120000,
      orderDate: "2026-12-20",
      status: "shipped",
      buyerName: "Dan",
      sellerName: "ash",
      carrier: "USPS",
      trackingNumber: "9400111899562968765432",
      trackingStatus: "unknown",
      trackingStatusSource: "none",
      estimatedDelivery: null,
      trackingUrl: null,
      deliveryStatus: "Shipped — not delivered yet",
    },
    photoUrls: [],
  };
}

describe("buildTicketDMEmbed", () => {
  it("is a short confirmation with the ticket link — not a dump of the ticket", () => {
    const embed = buildTicketDMEmbed(ticket(), "https://charsi-app.vercel.app");
    assert.match(embed.title ?? "", /Order not as described/);
    assert.match(embed.description ?? "", /Charizard ex · Obsidian Flames · 125\/197 · PSA 9 — \$1200\.00/);
    assert.match(embed.description ?? "", /Your ticket is open/);
    assert.match(embed.description ?? "", /DM you here when there's an update/);
    assert.doesNotMatch(embed.description ?? "", /The card has a crease/);
    assert.doesNotMatch(embed.description ?? "", /Tracking: USPS/);
    assert.doesNotMatch(embed.description ?? "", /support will need/);
    assert.doesNotMatch(embed.description ?? "", /photos of the card exactly as you received it/);
    assert.equal(embed.url, "https://charsi-app.vercel.app/support/tickets?id=00000000-0000-4000-8000-000000000001");
  });

  it("works without an order snapshot too", () => {
    const plain = ticket();
    plain.category = null;
    plain.orderSnapshot = null;
    const embed = buildTicketDMEmbed(plain, "https://charsi-app.vercel.app");
    assert.match(embed.description ?? "", /Your ticket is open/);
    assert.doesNotMatch(embed.description ?? "", /The card has a crease/);
    assert.doesNotMatch(embed.description ?? "", /support will need/);
  });
});

describe("buildTicketDMComponents", () => {
  it("is a link button straight to the ticket", () => {
    const components = buildTicketDMComponents(ticket(), "https://charsi-app.vercel.app");
    assert.equal(components.length, 1);
    assert.equal(components[0].type, 1);
    const button = components[0].components?.[0];
    assert.equal(button?.type, 2);
    assert.equal(button?.style, 5);
    assert.equal(button?.label, "View ticket on Charsi");
    assert.equal(button?.url, "https://charsi-app.vercel.app/support/tickets?id=00000000-0000-4000-8000-000000000001");
  });
});
