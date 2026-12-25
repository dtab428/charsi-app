import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cancelServerSubscription,
  createServerSubscription,
  firstChargeDateLabel,
  saleBreakdown,
  saleBreakdownLine,
  StripeNotTestModeError,
  SubscriptionNeedsCardError,
  SUBSCRIPTION_MONTHLY_CENTS,
  SUBSCRIPTION_TRIAL_DAYS,
} from "./server-subscription";
import type { CancelPlanResult, ServerBilling } from "./server-billing";

// Server subscription (§35 step 4): full price math (§17.4 — never
// "just 2%") and test-mode-only Stripe creation. Stripe calls go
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

  it("the one-line framing names both cuts and who pays them", () => {
    const line = saleBreakdownLine(10000);
    assert.match(line, /\$3\.20 to Stripe/);
    assert.match(line, /\$2\.00 to Charsi/);
    assert.match(line, /\$5\.20 total/);
    assert.match(line, /seller pays/);
    assert.doesNotMatch(line, /just 2%/);
    assert.doesNotMatch(line, /still open/);
  });

  it("firstChargeDateLabel is 30 days out, as Month D, YYYY", () => {
    const label = firstChargeDateLabel();
    assert.match(label, /^[A-Z][a-z]+ \d{1,2}, \d{4}$/);
    const expected = new Date(Date.now() + SUBSCRIPTION_TRIAL_DAYS * 24 * 60 * 60 * 1000);
    assert.equal(label, expected.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }));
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
      subscriptions: { create: async () => { calls.push("subscription"); return { id: "sub_x", status: "trialing" }; }, update: async () => { calls.push("update"); return { id: "sub_x", status: "active", cancel_at_period_end: false, cancel_at: null, current_period_end: null }; } },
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
        subscriptions: { create: async () => { calls.push("subscription"); return { id: "sub_new", status: "trialing" }; }, update: async () => { calls.push("update"); return { id: "sub_new", status: "active", cancel_at_period_end: false, cancel_at: null, current_period_end: null }; } },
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

  it("creates price + trialing subscription on the user's existing customer, with the card as default", async () => {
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
          create: async (params: { customer: string; trial_period_days: number; default_payment_method?: string; metadata: Record<string, string> }) => {
            seen.push({ kind: "subscription", customer: params.customer, trial: params.trial_period_days, paymentMethod: params.default_payment_method, metadata: params.metadata });
            return { id: "sub_new", status: "trialing" };
          },
          update: async () => ({ id: "sub_new", status: "active", cancel_at_period_end: false, cancel_at: null, current_period_end: null }),
        },
      };
      const result = await createServerSubscription(
        { guildId: "111", ownerId: "999", guildName: "Test", paymentMethodId: "pm_123" },
        {
          stripeClient: fake,
          readStored: async () => null,
          storeIds: async (_guildId, ids) => { stored.push(ids); },
          getCustomerId: async () => "cus_existing",
        },
      );
      assert.deepEqual(result, { customerId: "cus_existing", subscriptionId: "sub_new", created: true });
      assert.equal(SUBSCRIPTION_TRIAL_DAYS, 30);
      assert.equal(SUBSCRIPTION_MONTHLY_CENTS, 1900);
      // The user's existing customer is reused — no fresh customer is created.
      assert.deepEqual(seen[0], { kind: "price", amount: 1900, interval: "month" });
      assert.deepEqual(seen[1], { kind: "subscription", customer: "cus_existing", trial: 30, paymentMethod: "pm_123", metadata: { guild_id: "111" } });
      assert.deepEqual(stored, [{ customerId: "cus_existing", subscriptionId: "sub_new" }]);
    } finally {
      delete process.env.STRIPE_SECRET_KEY;
    }
  });

  it("refuses to create a subscription with no card on file — the trial still takes a card", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_onboarding_fake";
    try {
      const calls: string[] = [];
      const fake = {
        customers: { create: async () => { calls.push("customer"); return { id: "cus_x" }; } },
        prices: { create: async () => { calls.push("price"); return { id: "price_x" }; } },
        subscriptions: { create: async () => { calls.push("subscription"); return { id: "sub_x", status: "trialing" }; }, update: async () => { calls.push("update"); return { id: "sub_x", status: "active", cancel_at_period_end: false, cancel_at: null, current_period_end: null }; } },
      };
      await assert.rejects(
        createServerSubscription({ guildId: "111", ownerId: "999", guildName: "Test" }, { stripeClient: fake, readStored: async () => null }),
        (error: unknown) => error instanceof SubscriptionNeedsCardError,
      );
      assert.deepEqual(calls, []);
    } finally {
      delete process.env.STRIPE_SECRET_KEY;
    }
  });

  it("falls back to a fresh customer when the user's customer lookup returns null", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_onboarding_fake";
    try {
      const seen: string[] = [];
      const fake = {
        customers: {
          create: async () => { seen.push("customer"); return { id: "cus_new" }; },
        },
        prices: { create: async () => { seen.push("price"); return { id: "price_new" }; } },
        subscriptions: {
          create: async () => { seen.push("subscription"); return { id: "sub_new", status: "trialing" }; },
          update: async () => ({ id: "sub_new", status: "active", cancel_at_period_end: false, cancel_at: null, current_period_end: null }),
        },
      };
      const result = await createServerSubscription(
        { guildId: "111", ownerId: "999", guildName: "Test", paymentMethodId: "pm_123" },
        { stripeClient: fake, readStored: async () => null, storeIds: async () => {}, getCustomerId: async () => null },
      );
      assert.deepEqual(result, { customerId: "cus_new", subscriptionId: "sub_new", created: true });
      assert.deepEqual(seen, ["customer", "price", "subscription"]);
    } finally {
      delete process.env.STRIPE_SECRET_KEY;
    }
  });
});

// Cancel at period end (migration 039): the storefront stays live
// until the paid period ends. Stripe calls go through a fake client;
// the state write goes through a fake recordCancel — no live service
// or database is ever hit.
describe("cancelServerSubscription", () => {
  function billing(overrides: Partial<ServerBilling> = {}): ServerBilling {
    return {
      guildId: "111",
      name: "Test Server",
      billingStatus: "active",
      pilotStartedAt: null,
      stripeSubscriptionId: "sub_test_1",
      billingUpdatedAt: null,
      cancelAtPeriodEnd: false,
      cancelAt: null,
      currentPeriodEnd: new Date("2027-02-15T00:00:00.000Z"),
      subscriptionRequestedAt: null,
      ...overrides,
    };
  }

  it("cancels at Stripe in test mode and records the period end", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_onboarding_fake";
    try {
      const updates: { id: string; params: { cancel_at_period_end: boolean } }[] = [];
      const recorded: { guildId: string; opts: { cancelAt?: Date | null; currentPeriodEnd?: Date | null } }[] = [];
      const fake = {
        customers: { create: async () => ({ id: "cus_x" }) },
        prices: { create: async () => ({ id: "price_x" }) },
        subscriptions: {
          create: async () => ({ id: "sub_x", status: "trialing" }),
          update: async (id: string, params: { cancel_at_period_end: boolean }) => {
            updates.push({ id, params });
            return { id, status: "active", cancel_at_period_end: true, cancel_at: 1790000000, current_period_end: 1790000000 };
          },
        },
      };
      const result = await cancelServerSubscription(
        { guildId: "111" },
        {
          stripeClient: fake,
          readBilling: async () => billing(),
          recordCancel: async (guildId, opts): Promise<CancelPlanResult> => {
            recorded.push({ guildId, opts });
            return { ok: true, alreadyCanceling: false, cancelAt: opts.cancelAt ?? null };
          },
        },
      );
      assert.deepEqual(updates, [{ id: "sub_test_1", params: { cancel_at_period_end: true } }]);
      assert.equal(recorded.length, 1);
      assert.deepEqual(recorded[0].opts.cancelAt, new Date(1790000000 * 1000));
      assert.deepEqual(recorded[0].opts.currentPeriodEnd, new Date(1790000000 * 1000));
      assert.deepEqual(result, { ok: true, alreadyCanceling: false, cancelAt: new Date(1790000000 * 1000), stripeSubscriptionId: "sub_test_1" });
    } finally {
      delete process.env.STRIPE_SECRET_KEY;
    }
  });

  it("records the cancel against the state model when no Stripe subscription is on file — no Stripe call", async () => {
    const calls: string[] = [];
    const fake = {
      customers: { create: async () => { calls.push("customer"); return { id: "cus_x" }; } },
      prices: { create: async () => { calls.push("price"); return { id: "price_x" }; } },
      subscriptions: {
        create: async () => { calls.push("create"); return { id: "sub_x", status: "trialing" }; },
        update: async () => { calls.push("update"); return { id: "sub_x", status: "active", cancel_at_period_end: true, cancel_at: null, current_period_end: null }; },
      },
    };
    const result = await cancelServerSubscription(
      { guildId: "111" },
      {
        stripeClient: fake,
        readBilling: async () => billing({ stripeSubscriptionId: null }),
        recordCancel: async (_guildId, opts): Promise<CancelPlanResult> => ({ ok: true, alreadyCanceling: false, cancelAt: opts.cancelAt ?? null }),
      },
    );
    assert.deepEqual(calls, []);
    assert.deepEqual(result, { ok: true, alreadyCanceling: false, cancelAt: null, stripeSubscriptionId: null });
  });

  it("refuses when a Stripe subscription exists but Stripe is not in test mode — local state never diverges", async () => {
    // No STRIPE_SECRET_KEY in the test env: stripeStatus() is
    // "unconfigured", so the cancel refuses before any Stripe call.
    const calls: string[] = [];
    const fake = {
      customers: { create: async () => { calls.push("customer"); return { id: "cus_x" }; } },
      prices: { create: async () => { calls.push("price"); return { id: "price_x" }; } },
      subscriptions: {
        create: async () => { calls.push("create"); return { id: "sub_x", status: "trialing" }; },
        update: async () => { calls.push("update"); return { id: "sub_x", status: "active", cancel_at_period_end: true, cancel_at: null, current_period_end: null }; },
      },
    };
    await assert.rejects(
      cancelServerSubscription(
        { guildId: "111" },
        {
          stripeClient: fake,
          readBilling: async () => billing(),
          recordCancel: async (): Promise<CancelPlanResult> => { calls.push("record"); return { ok: true, alreadyCanceling: false, cancelAt: null }; },
        },
      ),
      (error: unknown) => error instanceof StripeNotTestModeError,
    );
    assert.deepEqual(calls, []);
  });

  it("a pilot has no paid plan to cancel, and a cancelled plan can't cancel again", async () => {
    const pilot = await cancelServerSubscription({ guildId: "111" }, { readBilling: async () => billing({ billingStatus: "pilot" }) });
    assert.deepEqual(pilot, { ok: false, reason: "no-plan" });
    const cancelled = await cancelServerSubscription({ guildId: "111" }, { readBilling: async () => billing({ billingStatus: "cancelled" }) });
    assert.deepEqual(cancelled, { ok: false, reason: "already-cancelled" });
    const unknown = await cancelServerSubscription({ guildId: "111" }, { readBilling: async () => null });
    assert.deepEqual(unknown, { ok: false, reason: "not-found" });
  });

  it("an already-canceling plan returns its stored end date without touching Stripe", async () => {
    const calls: string[] = [];
    const fake = {
      customers: { create: async () => { calls.push("customer"); return { id: "cus_x" }; } },
      prices: { create: async () => { calls.push("price"); return { id: "price_x" }; } },
      subscriptions: {
        create: async () => { calls.push("create"); return { id: "sub_x", status: "trialing" }; },
        update: async () => { calls.push("update"); return { id: "sub_x", status: "active", cancel_at_period_end: true, cancel_at: null, current_period_end: null }; },
      },
    };
    const result = await cancelServerSubscription(
      { guildId: "111" },
      {
        stripeClient: fake,
        readBilling: async () =>
          billing({ billingStatus: "canceling", cancelAtPeriodEnd: true, cancelAt: new Date("2027-02-15T00:00:00.000Z") }),
        recordCancel: async (): Promise<CancelPlanResult> => { calls.push("record"); return { ok: true, alreadyCanceling: false, cancelAt: null }; },
      },
    );
    assert.deepEqual(calls, []);
    assert.deepEqual(result, { ok: true, alreadyCanceling: true, cancelAt: new Date("2027-02-15T00:00:00.000Z") });
  });
});
