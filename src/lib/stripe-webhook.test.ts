import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { charsiSubscriptionEvent, isAllowedStripeEvent, orderInputForCompletedSale, orderStatusForDisputeClosed, paymentMethodForCharge, shippingAddressForSession } from "./stripe-webhook";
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
  it("records the 1% per-sale take on a completed sale — fee and seller's take on the order from the start", () => {
    const input = orderInputForCompletedSale({
      listingId: "listing-1",
      buyerId: "buyer-1",
      buyerName: "Buyer",
      sellerId: "seller-1",
      amountCents: 120000,
      sessionId: "cs_test_123",
    });
    assert.equal(input.finalCents, 120000);
    assert.equal(input.feeCents, 1200);
    assert.equal(input.sellerReceivesCents, 118800);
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
