import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createServerSubscription,
  saleBreakdown,
  saleBreakdownLine,
  StripeNotTestModeError,
  SUBSCRIPTION_MONTHLY_CENTS,
  SUBSCRIPTION_TRIAL_DAYS,
} from "./server-subscription";

// Server subscription (§35 step 4): full price math (§17.4 — never
// "just 1%") and test-mode-only Stripe creation. Stripe calls go
// through a fake client; no live service is ever hit.

describe("saleBreakdown", () => {
  it("shows the full math on a $100 sale: ~$3.20 Stripe + $2.00 Charsi", () => {
    const breakdown = saleBreakdown(10000);
    assert.equal(breakdown.stripeCents, 320);
    assert.equal(breakdown.charsiCents, 200);
    assert.equal(breakdown.totalCents, 520);
    assert.equal(breakdown.remainingCents, 9480);
  });

  it("scales: a $10 sale is $0.59 Stripe + $0.20 Charsi", () => {
    const breakdown = saleBreakdown(1000);
    assert.equal(breakdown.stripeCents, 59);
    assert.equal(breakdown.charsiCents, 20);
    assert.equal(breakdown.totalCents, 79);
  });

  it("a $0 sale takes nothing", () => {
    const breakdown = saleBreakdown(0);
    assert.deepEqual(breakdown, { saleCents: 0, stripeCents: 0, charsiCents: 0, totalCents: 0, remainingCents: 0 });
  });

  it("the one-line framing names both cuts and the seller as payer", () => {
    const line = saleBreakdownLine(10000);
    assert.match(line, /\$3\.20 to Stripe/);
    assert.match(line, /\$2\.00 to Charsi/);
    assert.match(line, /\$5\.20 total/);
    assert.match(line, /paid by the seller/);
    assert.doesNotMatch(line, /just 1%/);
  });
});

describe("createServerSubscription", () => {
  it("refuses outside test mode without touching Stripe", async () => {
    // No STRIPE_SECRET_KEY is set in the test env, so stripeStatus()
    // is "unconfigured" — creation must refuse before any Stripe call.
    const calls: string[] = [];
    const fake = {
      customers: { create: async () => { calls.push("customer"); return { id: "cus_x" }; } },
      prices: { create: async () => { calls.push("price"); return { id: "price_x" }; } },
      subscriptions: { create: async () => { calls.push("subscription"); return { id: "sub_x", status: "trialing" }; } },
    };
    await assert.rejects(
      createServerSubscription({ guildId: "111", ownerId: "999", guildName: "Test" }, { stripeClient: fake }),
      (error: unknown) => error instanceof StripeNotTestModeError,
    );
    assert.deepEqual(calls, []);
  });

  it("returns the stored subscription instead of creating a second one", async () => {
    // This path still needs test mode: stub the env key for the call.
    process.env.STRIPE_SECRET_KEY = "sk_test_onboarding_fake";
    try {
      const calls: string[] = [];
      const fake = {
        customers: { create: async () => { calls.push("customer"); return { id: "cus_new" }; } },
        prices: { create: async () => { calls.push("price"); return { id: "price_new" }; } },
        subscriptions: { create: async () => { calls.push("subscription"); return { id: "sub_new", status: "trialing" }; } },
      };
      const result = await createServerSubscription(
        { guildId: "111", ownerId: "999", guildName: "Test" },
        {
          stripeClient: fake,
          readStored: async () => ({ customerId: "cus_old", subscriptionId: "sub_old" }),
          storeIds: async () => { calls.push("store"); },
        },
      );
      assert.deepEqual(result, { customerId: "cus_old", subscriptionId: "sub_old", created: false });
      assert.deepEqual(calls, []);
    } finally {
      delete process.env.STRIPE_SECRET_KEY;
    }
  });

  it("creates customer + price + trialing subscription with guild metadata, then stores the ids", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_onboarding_fake";
    try {
      const seen: Record<string, unknown>[] = [];
      const stored: { customerId: string; subscriptionId: string }[] = [];
      const fake = {
        customers: {
          create: async (params: { metadata: Record<string, string> }) => {
            seen.push({ kind: "customer", metadata: params.metadata });
            return { id: "cus_new" };
          },
        },
        prices: {
          create: async (params: { unit_amount: number; recurring: { interval: string } }) => {
            seen.push({ kind: "price", amount: params.unit_amount, interval: params.recurring.interval });
            return { id: "price_new" };
          },
        },
        subscriptions: {
          create: async (params: { customer: string; trial_period_days: number; metadata: Record<string, string> }) => {
            seen.push({ kind: "subscription", customer: params.customer, trial: params.trial_period_days, metadata: params.metadata });
            return { id: "sub_new", status: "trialing" };
          },
        },
      };
      const result = await createServerSubscription(
        { guildId: "111", ownerId: "999", guildName: "Test" },
        {
          stripeClient: fake,
          readStored: async () => null,
          storeIds: async (_guildId, ids) => { stored.push(ids); },
        },
      );
      assert.deepEqual(result, { customerId: "cus_new", subscriptionId: "sub_new", created: true });
      assert.equal(SUBSCRIPTION_TRIAL_DAYS, 30);
      assert.equal(SUBSCRIPTION_MONTHLY_CENTS, 1900);
      assert.deepEqual(seen[0], { kind: "customer", metadata: { guild_id: "111", owner_id: "999" } });
      assert.deepEqual(seen[1], { kind: "price", amount: 1900, interval: "month" });
      assert.deepEqual(seen[2], { kind: "subscription", customer: "cus_new", trial: 30, metadata: { guild_id: "111" } });
      assert.deepEqual(stored, [{ customerId: "cus_new", subscriptionId: "sub_new" }]);
    } finally {
      delete process.env.STRIPE_SECRET_KEY;
    }
  });
});
