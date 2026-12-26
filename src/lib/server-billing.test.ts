import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  billingStateForStripeSubscription,
  billingStatusForStripeSubscription,
  billingStatusLabel,
  effectiveBillingStatus,
  feeFramingLine,
  isBillingCurrent,
  pilotDaysLeft,
  pilotEndsAt,
  EBAY_FEE_BPS_REFERENCE,
  PILOT_DAYS,
  PLATFORM_FEE_BPS,
  SERVER_SUBSCRIPTION_CENTS,
  STRIPE_PROCESSING_BPS_ESTIMATE,
  type BillingStatus,
} from "./server-billing";

// Server subscription (slice 12, spec §17.3): free 30-day pilot, then
// $19/month + 2% per sale. Pure state machine — no Stripe, no DB.

describe("decided numbers", () => {
  it("the pilot is 30 days, the subscription is $19/month, the take is 2%", () => {
    assert.equal(PILOT_DAYS, 30);
    assert.equal(SERVER_SUBSCRIPTION_CENTS, 1900);
    assert.equal(PLATFORM_FEE_BPS, 200);
  });

  it("the fee framing is ~5% total vs eBay ~13%+, with the $100-sale math and the seller as payer", () => {
    assert.equal(STRIPE_PROCESSING_BPS_ESTIMATE, 300);
    assert.equal(EBAY_FEE_BPS_REFERENCE, 1300);
    const line = feeFramingLine();
    assert.match(line, /5%/);
    assert.match(line, /13%/);
    assert.match(line, /2% Charsi/);
    assert.match(line, /\$3\.20 Stripe \+ \$2\.00 Charsi = ~\$5\.20 total/);
    assert.match(line, /paid by the seller/);
    assert.match(line, /\$19\/month/);
    assert.match(line, /members use the site free/);
  });
});

describe("pilotEndsAt / pilotDaysLeft", () => {
  it("a pilot ends 30 days after it starts", () => {
    const start = new Date("2026-12-22T00:00:00.000Z");
    assert.equal(pilotEndsAt(start).toISOString(), "2027-01-21T00:00:00.000Z");
  });

  it("days left counts down and goes negative after expiry", () => {
    const start = new Date("2026-12-22T00:00:00.000Z");
    assert.equal(pilotDaysLeft(start, new Date("2026-12-22T12:00:00.000Z")), 29);
    assert.equal(pilotDaysLeft(start, new Date("2027-01-21T00:00:00.000Z")), 0);
    assert.equal(pilotDaysLeft(start, new Date("2027-01-23T00:00:00.000Z")), -2);
    assert.equal(pilotDaysLeft(null), null);
  });
});

describe("effectiveBillingStatus", () => {
  function row(status: BillingStatus, startedAt: string | null, cancelAt: string | null = null) {
    return { billingStatus: status, pilotStartedAt: startedAt ? new Date(startedAt) : null, cancelAt: cancelAt ? new Date(cancelAt) : null };
  }

  it("a pilot inside its 30 days stays a pilot", () => {
    assert.equal(effectiveBillingStatus(row("pilot", "2026-12-22T00:00:00.000Z"), new Date("2027-01-01T00:00:00.000Z")), "pilot");
  });

  it("a pilot past its 30 days reads as past_due — the pilot → past_due transition", () => {
    assert.equal(effectiveBillingStatus(row("pilot", "2026-12-22T00:00:00.000Z"), new Date("2027-01-22T00:00:00.000Z")), "past_due");
  });

  it("active, past_due and cancelled read as themselves — expiry never touches them", () => {
    const now = new Date("2027-06-01T00:00:00.000Z");
    assert.equal(effectiveBillingStatus(row("active", "2026-12-22T00:00:00.000Z"), now), "active");
    assert.equal(effectiveBillingStatus(row("past_due", "2026-12-22T00:00:00.000Z"), now), "past_due");
    assert.equal(effectiveBillingStatus(row("cancelled", "2026-12-22T00:00:00.000Z"), now), "cancelled");
  });

  it("a pilot with no start date never expires on a guess", () => {
    assert.equal(effectiveBillingStatus(row("pilot", null), new Date("2027-06-01T00:00:00.000Z")), "pilot");
  });

  it("a canceling plan stays canceling until its cancel_at, then reads as cancelled", () => {
    assert.equal(
      effectiveBillingStatus(row("canceling", null, "2027-02-15T00:00:00.000Z"), new Date("2027-02-14T00:00:00.000Z")),
      "canceling",
    );
    assert.equal(
      effectiveBillingStatus(row("canceling", null, "2027-02-15T00:00:00.000Z"), new Date("2027-02-15T00:00:00.000Z")),
      "cancelled",
    );
    assert.equal(
      effectiveBillingStatus(row("canceling", null, "2027-02-15T00:00:00.000Z"), new Date("2027-03-01T00:00:00.000Z")),
      "cancelled",
    );
  });

  it("a canceling plan with no cancel_at never flips on a guess", () => {
    assert.equal(effectiveBillingStatus(row("canceling", null, null), new Date("2027-06-01T00:00:00.000Z")), "canceling");
  });
});

describe("isBillingCurrent / billingStatusLabel", () => {
  it("pilot, active and canceling are current; past_due and cancelled are not", () => {
    assert.equal(isBillingCurrent("pilot"), true);
    assert.equal(isBillingCurrent("active"), true);
    assert.equal(isBillingCurrent("canceling"), true);
    assert.equal(isBillingCurrent("past_due"), false);
    assert.equal(isBillingCurrent("cancelled"), false);
  });

  it("labels name the price and the pilot countdown", () => {
    assert.equal(billingStatusLabel("pilot", 12), "Free pilot — 12 days left");
    assert.equal(billingStatusLabel("pilot", 1), "Free pilot — 1 day left");
    assert.equal(billingStatusLabel("pilot", null), "Free 30-day pilot");
    assert.equal(billingStatusLabel("active"), "Subscribed — $19/month");
    assert.equal(billingStatusLabel("past_due"), "Payment past due");
    assert.equal(billingStatusLabel("cancelled"), "Subscription cancelled");
  });

  it("a canceling plan names its end date, or the period when the date is unknown", () => {
    assert.equal(
      billingStatusLabel("canceling", null, new Date("2027-02-15T00:00:00.000Z")),
      "Cancelling — access until February 15, 2027",
    );
    assert.equal(billingStatusLabel("canceling", null, null), "Cancelling at the end of the current paid period");
  });
});

describe("billingStatusForStripeSubscription", () => {
  it("trialing and active subscriptions activate the server", () => {
    assert.equal(billingStatusForStripeSubscription("trialing"), "active");
    assert.equal(billingStatusForStripeSubscription("active"), "active");
  });

  it("past_due and unpaid subscriptions go past-due", () => {
    assert.equal(billingStatusForStripeSubscription("past_due"), "past_due");
    assert.equal(billingStatusForStripeSubscription("unpaid"), "past_due");
  });

  it("canceled and expired-incomplete subscriptions cancel", () => {
    assert.equal(billingStatusForStripeSubscription("canceled"), "cancelled");
    assert.equal(billingStatusForStripeSubscription("incomplete_expired"), "cancelled");
  });

  it("incomplete and unknown statuses cause no transition — never guessed", () => {
    assert.equal(billingStatusForStripeSubscription("incomplete"), null);
    assert.equal(billingStatusForStripeSubscription("paused"), null);
    assert.equal(billingStatusForStripeSubscription(""), null);
  });
});

describe("billingStateForStripeSubscription", () => {
  it("an active subscription with cancel_at_period_end records as canceling, with its dates", () => {
    const state = billingStateForStripeSubscription({
      status: "active",
      cancel_at_period_end: true,
      cancel_at: 1790000000,
      current_period_end: 1790000000,
    });
    assert.deepEqual(state, {
      status: "canceling",
      cancelAtPeriodEnd: true,
      cancelAt: new Date(1790000000 * 1000),
      currentPeriodEnd: new Date(1790000000 * 1000),
    });
  });

  it("an active subscription without the flag records as active, cancel flags clear", () => {
    const state = billingStateForStripeSubscription({ status: "active", cancel_at_period_end: false, current_period_end: 1790000000 });
    assert.deepEqual(state, {
      status: "active",
      cancelAtPeriodEnd: false,
      cancelAt: new Date(1790000000 * 1000),
      currentPeriodEnd: new Date(1790000000 * 1000),
    });
  });

  it("a canceled subscription clears the cancel flags", () => {
    assert.deepEqual(billingStateForStripeSubscription({ status: "canceled", cancel_at_period_end: true }), {
      status: "cancelled",
      cancelAtPeriodEnd: false,
      cancelAt: null,
      currentPeriodEnd: null,
    });
  });

  it("incomplete and unknown statuses cause no transition", () => {
    assert.equal(billingStateForStripeSubscription({ status: "incomplete" }), null);
    assert.equal(billingStateForStripeSubscription({ status: "paused" }), null);
  });
});
