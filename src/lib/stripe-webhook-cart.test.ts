import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

// Stripe webhook — cart checkout end-to-end at the handler level
// (Dec 25, follow-up to the cart slice): a checkout.session.completed
// for a 2-item cart session must flip BOTH orders to paid, record a
// Charsi internal sale per order, notify buyer + seller per order,
// send one payment-received email per order, mark both listings sold,
// and emit sale.completed once per order — and a redelivery must be a
// no-op. The fallback path (orders never recorded by the route)
// rebuilds them from the session's cartItems metadata.
//
// Edges are stubbed via require-cache injection before the webhook
// module is first loaded (same pattern as the discord-pull route
// test: `mock.module` is ESM-only and tsx compiles these tests to
// CJS). No Stripe, no Postgres, no email, no Discord is ever touched.

type OrderRow = {
  id: string;
  listingId: string;
  buyerId: string;
  buyerName: string | null;
  sellerId: string;
  sellerName: string;
  finalCents: number;
  feeCents: number;
  sellerReceivesCents: number;
  stripeCheckoutSessionId: string;
  stripePaymentIntentId: string | null;
  status: string;
};

const orders: OrderRow[] = [];
const internalSales: unknown[] = [];
const notifications: unknown[] = [];
const emailsSent: unknown[] = [];
const webhooksOut: unknown[] = [];
const salesAnnounced: unknown[] = [];
const collectionMoves: unknown[] = [];
const listingsSold: string[] = [];
const releasedReservations: unknown[] = [];
const seenEvents = new Set<string>();
let orderSeq = 0;

function fakeListing(id: string) {
  return {
    id,
    sellerId: "seller-1",
    sellerName: "Seller",
    cardId: `card-${id}`,
    printSlug: `print-${id}`,
    kind: "graded",
    company: "PSA",
    grade: "9",
    certNumber: "12345678",
    listingType: "fixed",
    productType: "card",
    status: "active",
    priceCents: 2000,
    quantity: 1,
    currency: "USD",
    printLabel: "Skyridge Holo",
    card: { name: `Card ${id}` },
  };
}

function inject(specifier: string, exportsObj: Record<string, unknown>): void {
  const resolved = require.resolve(specifier);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: exportsObj,
  } as unknown as (typeof require.cache)[string];
}

const emailStub = () => ({ subject: "test", text: "test", html: "<p>test</p>" });

let handleStripeEvent: (event: unknown, origin?: string) => Promise<{ handled: boolean; skipped?: boolean; reason?: string }>;

before(async () => {
  inject("@/lib/order-store", {
    createOrder: async (input: Record<string, unknown>) => {
      orderSeq += 1;
      const id = `order-${orderSeq}`;
      orders.push({
        id,
        listingId: input.listingId as string,
        buyerId: input.buyerId as string,
        buyerName: (input.buyerName as string | null) ?? null,
        sellerId: input.sellerId as string,
        sellerName: "Seller",
        finalCents: input.finalCents as number,
        feeCents: input.feeCents as number,
        sellerReceivesCents: input.sellerReceivesCents as number,
        stripeCheckoutSessionId: input.stripeCheckoutSessionId as string,
        stripePaymentIntentId: null,
        status: "unpaid",
      });
      return id;
    },
    getOrderBySessionId: async (sessionId: string) => orders.find((o) => o.stripeCheckoutSessionId === sessionId) ?? null,
    getOrdersBySessionId: async (sessionId: string) => orders.filter((o) => o.stripeCheckoutSessionId === sessionId),
    getOrderDropClaimId: async () => null,
    getOrdersByChargeId: async () => [],
    getOrdersByPaymentIntentId: async (paymentIntentId: string) => orders.filter((o) => o.stripePaymentIntentId === paymentIntentId),
    updateOrderStatus: async (id: string, status: string, extras?: Record<string, unknown>) => {
      const order = orders.find((o) => o.id === id);
      if (!order) return false;
      // The real state machine: only an unpaid order flips.
      if (status === "paid" && order.status !== "unpaid") return false;
      if (status === "cancelled" && order.status !== "unpaid") return false;
      order.status = status;
      if (extras?.stripePaymentIntentId) order.stripePaymentIntentId = extras.stripePaymentIntentId as string;
      return true;
    },
    markListingSold: async (listingId: string) => {
      listingsSold.push(listingId);
    },
    recordPaymentEvent: async (input: { stripeEventId: string }) => {
      if (seenEvents.has(input.stripeEventId)) return false;
      seenEvents.add(input.stripeEventId);
      return true;
    },
    releaseReservation: async (listingId: string, buyerId?: string) => {
      releasedReservations.push({ listingId, buyerId });
    },
  });
  inject("@/lib/marketplace-store", { getListing: async (id: string) => fakeListing(id) });
  inject("@/lib/stripe", {
    getStripe: () => ({ paymentIntents: { retrieve: async () => ({ latest_charge: "ch_test_1" }) } }),
  });
  inject("@/lib/sale-sync", {
    recordCharsiSale: async (sellerId: string, listing: unknown, opts?: unknown) => {
      collectionMoves.push({ sellerId, listing, opts });
    },
  });
  inject("@/lib/drops", { payDropClaim: async () => undefined, releaseDropClaim: async () => undefined });
  inject("@/lib/sales-announcements", {
    announceSale: async (input: unknown) => {
      salesAnnounced.push(input);
    },
    saleCardLabel: (listing: { card?: { name?: string }; id: string }) => listing.card?.name ?? listing.id,
  });
  inject("@/lib/product-delivery", { deliverProductPurchase: async () => undefined });
  inject("@/lib/charsi-webhooks", {
    emitCharsiWebhook: async (type: string, dedupeKey: string, payload: unknown) => {
      webhooksOut.push({ type, dedupeKey, payload });
    },
  });
  inject("@/lib/notifications", {
    emitNotification: async (input: unknown) => {
      notifications.push(input);
    },
  });
  inject("@/lib/sales-ingest", {
    recordCharsiInternalSale: async (input: unknown) => {
      internalSales.push(input);
    },
    removeCharsiInternalSale: async () => undefined,
  });
  inject("@/lib/auction-notify", {
    emailFor: async (userId: string) => `${userId}@test.example`,
    defaultSiteOrigin: () => "https://test.charsi.example",
  });
  inject("@/lib/email", {
    buildPaymentReceivedBuyerEmail: emailStub,
    buildPaymentReceivedSellerEmail: emailStub,
    buildRefundIssuedBuyerEmail: emailStub,
    buildDisputeOpenedBuyerEmail: emailStub,
    buildDisputeOpenedSellerEmail: emailStub,
    buildPayoutSentEmail: emailStub,
    sendEmail: async (input: unknown) => {
      emailsSent.push(input);
    },
  });
  inject("@/lib/connect", { getConnectAccountByStripeId: async () => null, updateConnectFlagsFromStripe: async () => undefined });
  inject("@/lib/server-billing", { billingStateForStripeSubscription: () => null, getServerBilling: async () => null, setBillingStatus: async () => undefined });
  inject("@/lib/guild-config", { getGuildConfig: async () => null });
  inject("@/lib/subscription-payments", { hasSubscriptionPayment: async () => false, recordSubscriptionPayment: async () => undefined });

  const mod = (await import("./stripe-webhook")) as typeof import("./stripe-webhook");
  handleStripeEvent = mod.handleStripeEvent as (event: unknown, origin?: string) => Promise<{ handled: boolean; skipped?: boolean; reason?: string }>;
});

const CART_ITEMS = [
  { listingId: "listing-1", amountCents: 2000, feeCents: 40, sellerReceivesCents: 1960 },
  { listingId: "listing-2", amountCents: 1500, feeCents: 30, sellerReceivesCents: 1470 },
];

function completedEvent(sessionId: string, eventId: string) {
  return {
    id: eventId,
    type: "checkout.session.completed",
    data: {
      object: {
        id: sessionId,
        metadata: {
          listingId: "listing-1",
          buyerId: "buyer-1",
          sellerId: "seller-1",
          cartItems: JSON.stringify(CART_ITEMS),
        },
        payment_intent: "pi_test_1",
        amount_total: 3500,
        customer_details: { name: "Buyer" },
      },
    },
  };
}

function seedUnpaidOrders(sessionId: string) {
  for (const item of CART_ITEMS) {
    orderSeq += 1;
    orders.push({
      id: `order-${orderSeq}`,
      listingId: item.listingId,
      buyerId: "buyer-1",
      buyerName: "Buyer",
      sellerId: "seller-1",
      sellerName: "Seller",
      finalCents: item.amountCents,
      feeCents: item.feeCents,
      sellerReceivesCents: item.sellerReceivesCents,
      stripeCheckoutSessionId: sessionId,
      stripePaymentIntentId: null,
      status: "unpaid",
    });
  }
}

describe("cart checkout.session.completed (handler level)", () => {
  it("flips both orders to paid, logs both sales, notifies buyer + seller per order, emails per order, marks both sold", async () => {
    seedUnpaidOrders("cs_test_cart");
    const result = await handleStripeEvent(completedEvent("cs_test_cart", "evt_test_1"), "https://test.charsi.example");
    assert.equal(result.handled, true);
    assert.deepEqual(
      orders.filter((o) => o.stripeCheckoutSessionId === "cs_test_cart").map((o) => o.status),
      ["paid", "paid"],
    );
    // Step 5: one Charsi internal sale per order, with that order's own price.
    assert.equal(internalSales.length, 2);
    assert.deepEqual(
      (internalSales as { orderId: string; finalCents: number }[]).map((s) => s.finalCents).sort(),
      [1500, 2000],
    );
    // Step 4: buyer + seller notified per order (4 rows), and one
    // payment-received email per order per side (4 emails).
    assert.equal(notifications.length, 4);
    assert.deepEqual(
      (notifications as { userId: string; type: string }[]).map((n) => `${n.userId}:${n.type}`).sort(),
      ["buyer-1:sale_completed", "buyer-1:sale_completed", "seller-1:sale_completed", "seller-1:sale_completed"],
    );
    assert.equal(emailsSent.length, 4);
    assert.deepEqual(listingsSold.sort(), ["listing-1", "listing-2"]);
    assert.equal(collectionMoves.length, 2);
    assert.equal(salesAnnounced.length, 2);
    assert.equal(webhooksOut.length, 2);
    assert.deepEqual(
      (webhooksOut as { type: string; dedupeKey: string }[]).map((w) => `${w.type}:${w.dedupeKey}`).sort(),
      ["sale.completed:sale:order-1", "sale.completed:sale:order-2"],
    );
  });

  it("a redelivered event flips nothing twice and sends nothing twice", async () => {
    const before = {
      internalSales: internalSales.length,
      notifications: notifications.length,
      emails: emailsSent.length,
      webhooks: webhooksOut.length,
      sold: listingsSold.length,
    };
    const result = await handleStripeEvent(completedEvent("cs_test_cart", "evt_test_1"), "https://test.charsi.example");
    assert.equal(result.handled, true);
    assert.equal(result.reason, "duplicate");
    assert.equal(internalSales.length, before.internalSales);
    assert.equal(notifications.length, before.notifications);
    assert.equal(emailsSent.length, before.emails);
    assert.equal(webhooksOut.length, before.webhooks);
    assert.equal(listingsSold.length, before.sold);
  });

  it("rebuilds both orders from cartItems metadata when the route never recorded them", async () => {
    const result = await handleStripeEvent(completedEvent("cs_test_fallback", "evt_test_2"), "https://test.charsi.example");
    assert.equal(result.handled, true);
    const rebuilt = orders.filter((o) => o.stripeCheckoutSessionId === "cs_test_fallback");
    assert.equal(rebuilt.length, 2);
    assert.deepEqual(
      rebuilt.map((o) => o.status),
      ["paid", "paid"],
    );
    assert.deepEqual(
      rebuilt.map((o) => o.finalCents).sort(),
      [1500, 2000],
    );
    assert.equal(
      internalSales.filter((s) => (s as { orderId: string }).orderId.startsWith("order-")).length,
      4,
    );
  });

  it("an expired cart session cancels both unpaid orders and releases both reservations", async () => {
    seedUnpaidOrders("cs_test_expired");
    const result = await handleStripeEvent(
      {
        id: "evt_test_3",
        type: "checkout.session.expired",
        data: {
          object: {
            id: "cs_test_expired",
            metadata: {
              listingId: "listing-1",
              buyerId: "buyer-1",
              sellerId: "seller-1",
              cartItems: JSON.stringify(CART_ITEMS),
            },
          },
        },
      },
      "https://test.charsi.example",
    );
    assert.equal(result.handled, true);
    assert.deepEqual(
      orders.filter((o) => o.stripeCheckoutSessionId === "cs_test_expired").map((o) => o.status),
      ["cancelled", "cancelled"],
    );
    assert.deepEqual(
      releasedReservations.filter((r) => (r as { buyerId: string }).buyerId === "buyer-1").map((r) => (r as { listingId: string }).listingId).sort(),
      ["listing-1", "listing-2"],
    );
  });
});
