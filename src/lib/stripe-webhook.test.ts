import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cartItemsFromSessionMetadata, charsiSubscriptionEvent, isAllowedStripeEvent, orderInputForCompletedSale, orderInputsForCompletedSale, orderStatusForDisputeClosed, paymentMethodForCharge, shippingAddressForSession, subscriptionPaymentInputForInvoice } from "./stripe-webhook";
import type Stripe from "stripe";

describe("isAllowedStripeEvent", () => {
  it("allows the subscribed events and nothing else", () => {
    assert.equal(isAllowedStripeEvent("checkout.session.completed"), true);
    assert.equal(isAllowedStripeEvent("charge.dispute.created"), true);
    assert.equal(isAllowedStripeEvent("payout.paid"), true);
    assert.equal(isAllowedStripeEvent("account.updated"), true);
    // Slice 12: subscription events only record billing state (test mode).
    assert.equal(isAllowedStripeEvent("customer.subscription.created"), true);
    assert.equal(isAllowedStripeEvent("customer.subscription.updated"), true);
    assert.equal(isAllowedStripeEvent("customer.subscription.deleted"), true);
    // Slice 16: invoice.payment_succeeded (with a subscription) emits subscription.renewed.
    assert.equal(isAllowedStripeEvent("invoice.payment_succeeded"), true);    assert.equal(isAllowedStripeEvent("customer.created"), false);
    assert.equal(isAllowedStripeEvent("invoice.paid"), false);
    assert.equal(isAllowedStripeEvent(""), false);
  });
});

describe("orderInputForCompletedSale", () => {
  it("records the 2% per-sale take on a completed sale — fee and seller's take on the order from the start", () => {
    const input = orderInputForCompletedSale({
      listingId: "listing-1",
      buyerId: "buyer-1",
      buyerName: "Buyer",
      sellerId: "seller-1",
      amountCents: 120000,
      sessionId: "cs_test_123",
    });
    assert.equal(input.finalCents, 120000);
    assert.equal(input.feeCents, 2400);
    assert.equal(input.sellerReceivesCents, 117600);
    assert.equal(input.stripeCheckoutSessionId, "cs_test_123");
  });

  it("a small sale rounds the same way as computeFee", () => {
    const input = orderInputForCompletedSale({
      listingId: "listing-2",
      buyerId: "b",
      buyerName: null,
      sellerId: "s",
      amountCents: 50,
      sessionId: "cs_test_456",
    });
    assert.equal(input.feeCents, 1);
    assert.equal(input.sellerReceivesCents, 49);
  });

  it("carries a drop claim id through (slice 13), and null when there is none", () => {
    const withClaim = orderInputForCompletedSale({
      listingId: "listing-1",
      buyerId: "buyer-1",
      buyerName: null,
      sellerId: "seller-1",
      amountCents: 5000,
      sessionId: "cs_test_1",
      dropClaimId: "claim-1",
    });
    assert.equal(withClaim.dropClaimId, "claim-1");
    assert.equal(withClaim.finalCents, 5000);
    const plain = orderInputForCompletedSale({
      listingId: "listing-1",
      buyerId: "buyer-1",
      buyerName: null,
      sellerId: "seller-1",
      amountCents: 5000,
      sessionId: "cs_test_1",
    });
    assert.equal(plain.dropClaimId, null);
  });
});

// Cart checkout (Dec 25): the session metadata carries one order per
// listing, and the webhook rebuilds all of them when the checkout
// route never recorded them.
describe("cartItemsFromSessionMetadata", () => {
  it("parses the funnel's cart items", () => {
    const items = cartItemsFromSessionMetadata({
      cartItems: JSON.stringify([
        { listingId: "listing-1", amountCents: 2000, feeCents: 40, sellerReceivesCents: 1960 },
        { listingId: "listing-2", amountCents: 1500, feeCents: 30, sellerReceivesCents: 1470 },
      ]),
    } as Stripe.Metadata);
    assert.deepEqual(items, [
      { listingId: "listing-1", amountCents: 2000, feeCents: 40, sellerReceivesCents: 1960 },
      { listingId: "listing-2", amountCents: 1500, feeCents: 30, sellerReceivesCents: 1470 },
    ]);
  });

  it("is null for a legacy single session, malformed JSON, and bad lines", () => {
    assert.equal(cartItemsFromSessionMetadata({} as Stripe.Metadata), null);
    assert.equal(cartItemsFromSessionMetadata(null), null);
    assert.equal(cartItemsFromSessionMetadata({ cartItems: "not json" } as Stripe.Metadata), null);
    assert.equal(cartItemsFromSessionMetadata({ cartItems: JSON.stringify([]) } as Stripe.Metadata), null);
    assert.equal(cartItemsFromSessionMetadata({ cartItems: JSON.stringify([{ listingId: "listing-1" }]) } as Stripe.Metadata), null);
    assert.equal(cartItemsFromSessionMetadata({ cartItems: JSON.stringify([{ listingId: "listing-1", amountCents: 10, feeCents: 0, sellerReceivesCents: 10 }]) } as Stripe.Metadata), null);
  });
});

describe("orderInputsForCompletedSale", () => {
  it("builds one order row per cart line, carrying the funnel's fees — never recomputed", () => {
    const inputs = orderInputsForCompletedSale({
      items: [
        { listingId: "listing-1", amountCents: 2000, feeCents: 40, sellerReceivesCents: 1960 },
        { listingId: "listing-2", amountCents: 1500, feeCents: 30, sellerReceivesCents: 1470 },
      ],
      buyerId: "buyer-1",
      buyerName: "Buyer",
      sellerId: "seller-1",
      sessionId: "cs_test_cart",
    });
    assert.equal(inputs.length, 2);
    assert.equal(inputs[0].finalCents, 2000);
    assert.equal(inputs[0].feeCents, 40);
    assert.equal(inputs[0].sellerReceivesCents, 1960);
    assert.equal(inputs[0].stripeCheckoutSessionId, "cs_test_cart");
    assert.equal(inputs[1].listingId, "listing-2");
    assert.equal(inputs[1].finalCents, 1500);
    assert.equal(inputs[1].feeCents, 30);
  });
});

// Slice 16: Stripe billing events map onto Charsi outbound webhooks —
// record-only, never a charge or a subscription of Charsi's own.
describe("charsiSubscriptionEvent", () => {
  it("maps a deleted subscription to subscription.cancelled", () => {
    const event = {
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_123", status: "canceled", metadata: { guild_id: "guild-1" } } },
    } as unknown as Stripe.Event;
    assert.deepEqual(charsiSubscriptionEvent(event), {
      type: "subscription.cancelled",
      dedupeKey: "subscription-cancelled:sub_123",
      data: { stripeSubscriptionId: "sub_123", guildId: "guild-1", status: "canceled" },
    });
  });

  it("maps a paid invoice with a subscription to subscription.renewed", () => {
    const event = {
      type: "invoice.payment_succeeded",
      data: { object: { id: "in_123", subscription: "sub_123", amount_paid: 1900, metadata: {} } },
    } as unknown as Stripe.Event;
    assert.deepEqual(charsiSubscriptionEvent(event), {
      type: "subscription.renewed",
      dedupeKey: "subscription-renewed:in_123",
      data: { stripeSubscriptionId: "sub_123", guildId: null, amountCents: 1900 },
    });
  });

  it("ignores a paid invoice with no subscription, and any other event", () => {
    const noSub = {
      type: "invoice.payment_succeeded",
      data: { object: { id: "in_124", subscription: null, amount_paid: 500, metadata: {} } },
    } as unknown as Stripe.Event;
    assert.equal(charsiSubscriptionEvent(noSub), null);
    const other = { type: "customer.subscription.updated", data: { object: { id: "sub_1" } } } as unknown as Stripe.Event;
    assert.equal(charsiSubscriptionEvent(other), null);
  });
});

// Migration 039: a paid subscription invoice maps onto the plan-payment
// row the order history and receipt read. Kind is decided by the
// handler (first payment for the subscription = initial), never here.
describe("subscriptionPaymentInputForInvoice", () => {
  it("maps a renewal invoice: guild, subscription, amount, period", () => {
    const invoice = {
      id: "in_123",
      subscription: "sub_123",
      amount_paid: 1900,
      currency: "usd",
      created: 1790000000,
      period_start: 1787408000,
      period_end: 1790000000,
      metadata: { guild_id: "guild-1" },
      lines: { data: [] },
    } as unknown as Stripe.Invoice;
    assert.deepEqual(subscriptionPaymentInputForInvoice(invoice), {
      guildId: "guild-1",
      stripeSubscriptionId: "sub_123",
      stripeInvoiceId: "in_123",
      amountCents: 1900,
      currency: "usd",
      periodStart: new Date(1787408000 * 1000),
      periodEnd: new Date(1790000000 * 1000),
      paidAt: new Date(1790000000 * 1000),
    });
  });

  it("reads the subscription from subscription_details and the guild from its metadata", () => {
    const invoice = {
      id: "in_124",
      subscription: null,
      subscription_details: { subscription: { id: "sub_9", metadata: { guild_id: "guild-9" } } },
      amount_paid: 1900,
      currency: "USD",
      created: 1790000000,
      period_start: null,
      period_end: null,
      metadata: {},
      lines: { data: [{ period: { start: 1787408000, end: 1790000000 } }] },
    } as unknown as Stripe.Invoice;
    const input = subscriptionPaymentInputForInvoice(invoice);
    assert.equal(input?.guildId, "guild-9");
    assert.equal(input?.stripeSubscriptionId, "sub_9");
    assert.equal(input?.currency, "usd");
    assert.deepEqual(input?.periodStart, new Date(1787408000 * 1000));
    assert.deepEqual(input?.periodEnd, new Date(1790000000 * 1000));
  });

  it("is null for a one-off invoice and for a subscription invoice with no guild anywhere", () => {
    const oneOff = {
      id: "in_125",
      subscription: null,
      subscription_details: null,
      amount_paid: 500,
      metadata: { guild_id: "guild-1" },
      lines: { data: [] },
    } as unknown as Stripe.Invoice;
    assert.equal(subscriptionPaymentInputForInvoice(oneOff), null);
    const noGuild = {
      id: "in_126",
      subscription: "sub_1",
      amount_paid: 1900,
      metadata: {},
      lines: { data: [] },
    } as unknown as Stripe.Invoice;
    assert.equal(subscriptionPaymentInputForInvoice(noGuild), null);
  });
});

describe("orderStatusForDisputeClosed", () => {
  it("a won dispute restores the pre-dispute status", () => {
    assert.equal(orderStatusForDisputeClosed("won", "paid"), "paid");
    assert.equal(orderStatusForDisputeClosed("won", "shipped"), "shipped");
    assert.equal(orderStatusForDisputeClosed("won", "delivered"), "delivered");
  });

  it("a won dispute with no usable prior status falls back to paid", () => {
    assert.equal(orderStatusForDisputeClosed("won", null), "paid");
    assert.equal(orderStatusForDisputeClosed("won", "refunded"), "paid");
    assert.equal(orderStatusForDisputeClosed("won", "disputed"), "paid");
  });

  it("a lost dispute — or one closed by a refund — refunds the order", () => {
    assert.equal(orderStatusForDisputeClosed("lost", "paid"), "refunded");
    assert.equal(orderStatusForDisputeClosed("charge_refunded", "shipped"), "refunded");
  });

  it("any other dispute status is not a close", () => {
    assert.equal(orderStatusForDisputeClosed("needs_response", "paid"), null);
    assert.equal(orderStatusForDisputeClosed("under_review", "paid"), null);
    assert.equal(orderStatusForDisputeClosed("warning_needs_response", "paid"), null);
  });
});

describe("paymentMethodForCharge", () => {
  it("reads the card brand and last4", () => {
    const charge = { payment_method_details: { type: "card", card: { brand: "visa", last4: "4242" } } } as unknown as Stripe.Charge;
    assert.equal(paymentMethodForCharge(charge), "Visa ••4242");
  });

  it("names wallets by type and returns null with no details", () => {
    const link = { payment_method_details: { type: "link" } } as unknown as Stripe.Charge;
    assert.equal(paymentMethodForCharge(link), "Link");
    const none = {} as unknown as Stripe.Charge;
    assert.equal(paymentMethodForCharge(none), null);
  });
});

describe("shippingAddressForSession", () => {
  it("prefers the shipping address and joins the parts", () => {
    const session = {
      collected_information: { shipping_details: { address: { line1: "1 Main St", line2: null, city: "Springfield", state: "IL", postal_code: "62701", country: "US" } } },
      customer_details: { address: null },
    } as unknown as Stripe.Checkout.Session;
    assert.equal(shippingAddressForSession(session), "1 Main St, Springfield, IL, 62701, US");
  });

  it("falls back to the customer address and returns null when there is none", () => {
    const session = {
      collected_information: null,
      customer_details: { address: { line1: "2 Oak Ave", city: "Austin", state: "TX", postal_code: "78701", country: "US" } },
    } as unknown as Stripe.Checkout.Session;
    assert.equal(shippingAddressForSession(session), "2 Oak Ave, Austin, TX, 78701, US");
    const empty = { collected_information: null, customer_details: null } as unknown as Stripe.Checkout.Session;
    assert.equal(shippingAddressForSession(empty), null);
  });
});
