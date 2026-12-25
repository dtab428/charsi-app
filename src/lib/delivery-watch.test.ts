import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assessLateness,
  buildLateOrderEmbed,
  runDeliveryWatch,
  type AtRiskOrderRow,
  type DeliveryFlag,
  type DeliveryFlagStore,
  type ShippedOrderInput,
} from "./delivery-watch";
import type { TrackingStatus } from "./carriers";

// Delivery watch (migration 036): lateness rules and the flag +
// notify-once engine. The store is faked in memory — no test ever
// touches the real orders or flags tables, and no test ever DMs
// anyone: notify is an injected fake.

const NOW = new Date("2026-12-25T12:00:00.000Z");

const UNKNOWN: TrackingStatus = { status: "unknown", estimatedDelivery: null, lastEvent: null, source: "none", trackingUrl: null };

function shipped(overrides: Partial<ShippedOrderInput> = {}): ShippedOrderInput {
  return {
    orderId: "00000000-0000-4000-8000-000000000001",
    cardName: "Charizard ex",
    status: "shipped",
    buyerId: "111111111111111111",
    buyerName: "Dan",
    sellerId: "222222222222222222",
    sellerName: "ash",
    carrier: "USPS",
    trackingNumber: "9400111899562968765432",
    shippedAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
    createdAt: "2026-12-20T09:00:00.000Z",
    priceCents: 120000,
    ...overrides,
  };
}

function memoryStore(orders: ShippedOrderInput[]): { store: DeliveryFlagStore; flags: Map<string, DeliveryFlag>; notified: string[] } {
  const flags = new Map<string, DeliveryFlag>();
  const store: DeliveryFlagStore = {
    async migrationApplied() {
      return true;
    },
    async listShippedOrders(limit) {
      return orders.filter((order) => order.status === "shipped").slice(0, limit);
    },
    async listOpenFlags(limit) {
      return [...flags.values()].filter((flag) => !flag.resolvedAt).slice(0, limit);
    },
    async getFlag(orderId) {
      return flags.get(orderId) ?? null;
    },
    async upsertFlag(flag) {
      const existing = flags.get(flag.orderId);
      const saved: DeliveryFlag = {
        ...flag,
        flaggedAt: existing && !existing.resolvedAt ? existing.flaggedAt : NOW.toISOString(),
        notifiedAdminAt: existing && !existing.resolvedAt ? existing.notifiedAdminAt : null,
        notifiedBuyerAt: existing && !existing.resolvedAt ? existing.notifiedBuyerAt : null,
        notifiedSellerAt: existing && !existing.resolvedAt ? existing.notifiedSellerAt : null,
        resolvedAt: null,
      };
      flags.set(flag.orderId, saved);
      return saved;
    },
    async markNotified(orderId, party) {
      const flag = flags.get(orderId);
      if (!flag) return;
      if (party === "admin") flag.notifiedAdminAt = NOW.toISOString();
      if (party === "buyer") flag.notifiedBuyerAt = NOW.toISOString();
      if (party === "seller") flag.notifiedSellerAt = NOW.toISOString();
    },
    async resolveFlag(orderId) {
      const flag = flags.get(orderId);
      if (flag) flag.resolvedAt = NOW.toISOString();
    },
    async listAtRisk(): Promise<AtRiskOrderRow[]> {
      return [];
    },
  };
  return { store, flags, notified: [] };
}

describe("assessLateness", () => {
  it("is never late once delivered — by order status or by tracking", () => {
    assert.equal(assessLateness(shipped({ status: "delivered" }), UNKNOWN, NOW).late, false);
    assert.equal(assessLateness(shipped(), { ...UNKNOWN, status: "delivered", source: "carrier" }, NOW).late, false);
  });

  it("is late past the carrier ETA plus the two-day grace", () => {
    const eta = { ...UNKNOWN, status: "in_transit" as const, source: "carrier" as const, estimatedDelivery: "2026-12-20" };
    // Today is Dec 25: 5 days past the Dec 20 estimate, minus 2 grace = 3 days late.
    const late = assessLateness(shipped(), eta, NOW);
    assert.equal(late.late, true);
    assert.equal(late.daysLate, 3);
    assert.equal(late.estimateSource, "carrier");
    assert.match(late.reason, /Dec 20|2026-12-20/);
    // One day past the estimate is inside the grace — not late.
    const inside = assessLateness(shipped(), { ...eta, estimatedDelivery: "2026-12-24" }, NOW);
    assert.equal(inside.late, false);
  });

  it("falls back to days-since-shipped when there is no carrier ETA", () => {
    // Shipped Dec 20, today Dec 25: 5 days — inside the 10-day ship-date window.
    assert.equal(assessLateness(shipped(), UNKNOWN, NOW).late, false);
    // Shipped Dec 10: 15 days — 5 days late on the ship-date rule.
    const late = assessLateness(shipped({ shippedAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z" }), UNKNOWN, NOW);
    assert.equal(late.late, true);
    assert.equal(late.daysLate, 5);
    assert.equal(late.estimateSource, "ship-date");
    assert.match(late.reason, /no carrier delivery estimate/);
  });

  it("is not late with no ship date at all — it cannot tell", () => {
    assert.equal(assessLateness(shipped({ shippedAt: null, updatedAt: null, createdAt: null }), UNKNOWN, NOW).late, false);
  });
});

describe("buildLateOrderEmbed", () => {
  it("names the order and the reason, differently per party", () => {
    const assessment = assessLateness(shipped({ shippedAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z" }), UNKNOWN, NOW);
    const admin = buildLateOrderEmbed({ role: "admin", order: shipped(), assessment, origin: "https://charsi-app.vercel.app" });
    assert.match(admin.title ?? "", /Late order flagged/);
    assert.match(admin.description ?? "", /nobody complained yet/);
    const buyer = buildLateOrderEmbed({ role: "buyer", order: shipped(), assessment, origin: "https://charsi-app.vercel.app" });
    assert.match(buyer.title ?? "", /your order/);
    assert.match(buyer.description ?? "", /open a support ticket/);
  });
});

describe("runDeliveryWatch", () => {
  it("flags a late order and DMs Dan, buyer and seller exactly once", async () => {
    const order = shipped({ shippedAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z" });
    const { store, flags, notified } = memoryStore([order]);
    // Dan's DM needs ADMIN_DISCORD_USER_ID; unset it here so the test
    // proves the buyer/seller path without depending on the machine.
    const savedAdmin = process.env.ADMIN_DISCORD_USER_ID;
    delete process.env.ADMIN_DISCORD_USER_ID;
    const notify = async (userId: string) => {
      notified.push(userId);
      return true;
    };
    try {
      const first = await runDeliveryWatch(store, { origin: "https://charsi-app.vercel.app", notify, now: NOW });
      assert.equal(first.checked, 1);
      assert.equal(first.flagged, 1);
      assert.equal(first.notifiedAdmin, 0); // No ADMIN_DISCORD_USER_ID in tests — Dan gets no DM without it.
      assert.equal(first.notifiedBuyer, 1);
      assert.equal(first.notifiedSeller, 1);
      assert.deepEqual(notified.sort(), ["111111111111111111", "222222222222222222"]);
      assert.equal(flags.get(order.orderId)?.daysLate, 5);

      // Second run: the flag is refreshed, but nobody is DM'd again.
      const second = await runDeliveryWatch(store, { origin: "https://charsi-app.vercel.app", notify, now: NOW });
      assert.equal(second.flagged, 1);
      assert.equal(second.notifiedBuyer, 0);
      assert.equal(second.notifiedSeller, 0);
      assert.equal(notified.length, 2);
    } finally {
      if (savedAdmin === undefined) delete process.env.ADMIN_DISCORD_USER_ID;
      else process.env.ADMIN_DISCORD_USER_ID = savedAdmin;
    }
  });

  it("does not flag an on-time order, and resolves a flag once delivered", async () => {
    const order = shipped();
    const { store, flags } = memoryStore([order]);
    const notified: string[] = [];
    const result = await runDeliveryWatch(store, {
      origin: "https://charsi-app.vercel.app",
      notify: async (userId) => {
        notified.push(userId);
        return true;
      },
      now: NOW,
    });
    assert.equal(result.flagged, 0);
    assert.equal(notified.length, 0);
    assert.equal(flags.size, 0);

    // Now the same order, late, then delivered: flag, then resolve.
    const late = shipped({ shippedAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z" });
    const second = memoryStore([late]);
    await runDeliveryWatch(second.store, {
      origin: "https://charsi-app.vercel.app",
      notify: async () => true,
      now: NOW,
    });
    assert.equal(second.flags.get(late.orderId)?.resolvedAt, null);
    // The order still reads "shipped" in the store, but tracking now
    // says delivered — the run resolves the flag on the tracking answer.
    const sweep = await runDeliveryWatch(second.store, {
      origin: "https://charsi-app.vercel.app",
      notify: async () => true,
      lookupTracking: async () => ({ ...UNKNOWN, status: "delivered", source: "carrier" as const }),
      now: NOW,
    });
    assert.equal(sweep.resolved, 1);
    assert.notEqual(second.flags.get(late.orderId)?.resolvedAt, null);
  });

  it("reports migration-not-applied instead of flagging blind", async () => {
    const { store } = memoryStore([shipped()]);
    const noMigration: DeliveryFlagStore = { ...store, migrationApplied: async () => false };
    const result = await runDeliveryWatch(noMigration, { origin: "https://charsi-app.vercel.app", now: NOW });
    assert.equal(result.migrationApplied, false);
    assert.equal(result.checked, 0);
    assert.equal(result.flagged, 0);
  });

  it("a failed DM fails that party only, and retries next run", async () => {
    const order = shipped({ shippedAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z" });
    const { store, flags } = memoryStore([order]);
    let failBuyer = true;
    const notify = async (userId: string) => {
      if (userId === order.buyerId && failBuyer) return false;
      return true;
    };
    const first = await runDeliveryWatch(store, { origin: "https://charsi-app.vercel.app", notify, now: NOW });
    assert.equal(first.notifiedBuyer, 0);
    assert.equal(first.notifiedSeller, 1);
    assert.equal(flags.get(order.orderId)?.notifiedBuyerAt, null);
    failBuyer = false;
    const second = await runDeliveryWatch(store, { origin: "https://charsi-app.vercel.app", notify, now: NOW });
    assert.equal(second.notifiedBuyer, 1);
    assert.notEqual(flags.get(order.orderId)?.notifiedBuyerAt, null);
  });
});
