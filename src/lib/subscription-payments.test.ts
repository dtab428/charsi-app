import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import {
  SUBSCRIPTION_PLAN_NAME,
  getSubscriptionPayment,
  hasSubscriptionPayment,
  listSubscriptionPaymentsForOwner,
  listSubscriptionPaymentsForServer,
  recordSubscriptionPayment,
  subscriptionPeriodLabel,
  type SubscriptionPaymentDb,
} from "./subscription-payments";

// Plan payment history (migration 039): one row per paid subscription
// invoice, deduped on the Stripe invoice id. The DB is a small
// in-memory fake shaped like the lib's { query, one } surface — no
// live database is ever touched.

type StoredRow = {
  id: string;
  guild_id: string;
  server_name: string | null;
  owner_id: string;
  stripe_subscription_id: string | null;
  stripe_invoice_id: string;
  amount_cents: number;
  currency: string;
  kind: string;
  status: string;
  period_start: Date | null;
  period_end: Date | null;
  paid_at: Date;
};

function fakeDb(): { db: SubscriptionPaymentDb; rows: StoredRow[] } {
  const rows: StoredRow[] = [];
  const db: SubscriptionPaymentDb = {
    query: async <T>(text: string, params: unknown[] = []): Promise<T[]> => {
      if (text.includes("FROM subscription_payments p")) {
        const [ownerOrGuild] = params as [string];
        const filtered = rows.filter((row) =>
          text.includes("p.owner_id = $1") ? row.owner_id === ownerOrGuild : row.guild_id === ownerOrGuild,
        );
        return filtered as T[];
      }
      return [] as T[];
    },
    one: async <T>(text: string, params: unknown[] = []): Promise<T | null> => {
      if (text.includes("INSERT INTO subscription_payments")) {
        const [guildId, ownerId, stripeSubscriptionId, stripeInvoiceId, amountCents, currency, kind, periodStart, periodEnd, paidAt] = params as [
          string,
          string,
          string | null,
          string,
          number,
          string,
          string,
          string | null,
          string | null,
          string,
        ];
        if (rows.some((row) => row.stripe_invoice_id === stripeInvoiceId)) return null;
        const row: StoredRow = {
          id: randomUUID(),
          guild_id: guildId,
          server_name: "Test Server",
          owner_id: ownerId,
          stripe_subscription_id: stripeSubscriptionId,
          stripe_invoice_id: stripeInvoiceId,
          amount_cents: amountCents,
          currency,
          kind,
          status: "paid",
          period_start: periodStart ? new Date(periodStart) : null,
          period_end: periodEnd ? new Date(periodEnd) : null,
          paid_at: new Date(paidAt),
        };
        rows.push(row);
        return { id: row.id } as T;
      }
      if (text.includes("stripe_invoice_id = $1")) {
        const found = rows.find((row) => row.stripe_invoice_id === params[0]);
        return (found ? { id: found.id } : null) as T | null;
      }
      if (text.includes("stripe_subscription_id = $1")) {
        const found = rows.find((row) => row.stripe_subscription_id === params[0]);
        return (found ? { id: found.id } : null) as T | null;
      }
      if (text.includes("p.id = $1")) {
        const found = rows.find((row) => row.id === params[0] && row.owner_id === params[1]);
        return (found ?? null) as T | null;
      }
      return null;
    },
  };
  return { db, rows };
}

const PAYMENT = {
  guildId: "111111111111111111",
  ownerId: "999999999999999999",
  stripeSubscriptionId: "sub_test_1",
  stripeInvoiceId: "in_test_1",
  amountCents: 1900,
  kind: "initial" as const,
  periodStart: new Date("2027-01-15T00:00:00.000Z"),
  periodEnd: new Date("2027-02-14T00:00:00.000Z"),
  paidAt: new Date("2027-01-15T00:00:00.000Z"),
};

describe("subscriptionPeriodLabel", () => {
  it("reads 'Jan 15 – Feb 14, 2027'", () => {
    assert.equal(subscriptionPeriodLabel({ periodStart: PAYMENT.periodStart, periodEnd: PAYMENT.periodEnd }), "Jan 15 – Feb 14, 2027");
  });

  it("is null when Stripe never reported a period", () => {
    assert.equal(subscriptionPeriodLabel({ periodStart: null, periodEnd: null }), null);
    assert.equal(subscriptionPeriodLabel({ periodStart: PAYMENT.periodStart, periodEnd: null }), null);
  });

  it("the plan name is the $19/month plan", () => {
    assert.equal(SUBSCRIPTION_PLAN_NAME, "Charsi server plan — $19/month");
  });
});

describe("recordSubscriptionPayment / reads", () => {
  it("records a payment and reads it back for the owner, the server, and the receipt", async () => {
    const { db } = fakeDb();
    const id = await recordSubscriptionPayment(PAYMENT, db);
    assert.ok(id);
    const [listed] = await listSubscriptionPaymentsForOwner(PAYMENT.ownerId, db);
    assert.equal(listed.id, id);
    assert.equal(listed.serverName, "Test Server");
    assert.equal(listed.amountCents, 1900);
    assert.equal(listed.kind, "initial");
    assert.equal(listed.status, "paid");
    assert.equal(listed.stripeInvoiceId, "in_test_1");
    const [forServer] = await listSubscriptionPaymentsForServer(PAYMENT.guildId, db);
    assert.equal(forServer.id, id);
    const receipt = await getSubscriptionPayment(id!, PAYMENT.ownerId, db);
    assert.equal(receipt?.stripeSubscriptionId, "sub_test_1");
    // Another user's receipt id reads as not found.
    assert.equal(await getSubscriptionPayment(id!, "000000000000000000", db), null);
    // A non-UUID id never reaches the store.
    assert.equal(await getSubscriptionPayment("not-a-uuid", PAYMENT.ownerId, db), null);
  });

  it("a redelivered invoice records nothing twice — the same id comes back", async () => {
    const { db } = fakeDb();
    const first = await recordSubscriptionPayment(PAYMENT, db);
    const second = await recordSubscriptionPayment({ ...PAYMENT, amountCents: 9999 }, db);
    assert.equal(second, first);
    const listed = await listSubscriptionPaymentsForOwner(PAYMENT.ownerId, db);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].amountCents, 1900);
  });

  it("hasSubscriptionPayment tells initial from renewal", async () => {
    const { db } = fakeDb();
    assert.equal(await hasSubscriptionPayment("sub_test_1", db), false);
    await recordSubscriptionPayment(PAYMENT, db);
    assert.equal(await hasSubscriptionPayment("sub_test_1", db), true);
    assert.equal(await hasSubscriptionPayment("sub_other", db), false);
  });
});
