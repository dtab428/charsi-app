import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildWebhookPayload,
  deliverAttempt,
  emitCharsiWebhook,
  MAX_DELIVERY_ATTEMPTS,
  nextRetryAt,
  publicWebhookEndpoint,
  registerWebhookEndpoint,
  retryWebhookDeliveries,
  signWebhookPayload,
  verifyWebhookSignature,
  type CharsiWebhookStore,
  type DueDelivery,
  type WebhookDeliveryRow,
  type WebhookEndpointRow,
  type WebhookEventRow,
} from "./charsi-webhooks";

// Slice 16: outbound webhooks. The store and fetch are faked in
// memory — no test ever touches the database or the network.
type Captured = { url: string; headers: Record<string, string>; body: string };

function fakeStore(): { store: CharsiWebhookStore; events: WebhookEventRow[]; deliveries: WebhookDeliveryRow[]; endpoints: WebhookEndpointRow[] } {
  const events: WebhookEventRow[] = [];
  const deliveries: WebhookDeliveryRow[] = [];
  const endpoints: WebhookEndpointRow[] = [];
  let n = 0;
  const store: CharsiWebhookStore = {
    async recordEvent(eventType, dedupeKey, payload) {
      const existing = events.find((e) => e.dedupeKey === dedupeKey);
      if (existing) return { id: existing.id, isNew: false };
      n += 1;
      const row: WebhookEventRow = { id: `evt-${n}`, eventType, dedupeKey, payload, createdAt: new Date().toISOString() };
      events.push(row);
      return { id: row.id, isNew: true };
    },
    async listEndpoints(eventType) {
      return endpoints.filter((e) => e.active && e.events.includes(eventType));
    },
    async createDelivery(endpointId, eventId) {
      const existing = deliveries.find((d) => d.endpointId === endpointId && d.eventId === eventId);
      if (existing) return existing;
      n += 1;
      const row: WebhookDeliveryRow = {
        id: `dlv-${n}`,
        endpointId,
        eventId,
        status: "pending",
        attempts: 0,
        lastStatus: null,
        lastError: null,
        nextAttemptAt: new Date(0).toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      deliveries.push(row);
      return row;
    },
    async listDueDeliveries(limit) {
      const due: DueDelivery[] = [];
      for (const d of deliveries) {
        if (d.status === "delivered" || d.attempts >= MAX_DELIVERY_ATTEMPTS) continue;
        if (new Date(d.nextAttemptAt).getTime() > Date.now()) continue;
        const endpoint = endpoints.find((e) => e.id === d.endpointId);
        const event = events.find((e) => e.id === d.eventId);
        if (!endpoint || !event) continue;
        due.push({ delivery: d, endpointUrl: endpoint.url, endpointSecret: endpoint.secret, eventPayload: event.payload, eventType: event.eventType });
      }
      return due.slice(0, limit);
    },
    async markDelivery(id, patch) {
      const row = deliveries.find((d) => d.id === id);
      if (!row) return;
      row.status = patch.status;
      row.attempts = patch.attempts;
      row.lastStatus = patch.lastStatus;
      row.lastError = patch.lastError;
      if (patch.nextAttemptAt) row.nextAttemptAt = patch.nextAttemptAt.toISOString();
      row.updatedAt = new Date().toISOString();
    },
    async getEvent(id) {
      return events.find((e) => e.id === id) ?? null;
    },
    async registerEndpoint(input) {
      n += 1;
      const row: WebhookEndpointRow = { id: `ep-${n}`, ...input, active: true, createdAt: new Date().toISOString() };
      endpoints.push(row);
      return row;
    },
    async listEndpointsForSeller(sellerId) {
      return endpoints.filter((e) => e.sellerId === sellerId);
    },
    async deleteEndpoint(id, sellerId) {
      const idx = endpoints.findIndex((e) => e.id === id && e.sellerId === sellerId);
      if (idx < 0) return false;
      endpoints.splice(idx, 1);
      return true;
    },
  };
  return { store, events, deliveries, endpoints };
}

function seedEndpoint(endpoints: WebhookEndpointRow[], events: string[]): WebhookEndpointRow {
  const row: WebhookEndpointRow = {
    id: `ep-${endpoints.length + 1}`,
    sellerId: "seller-1",
    guildId: null,
    url: "https://example.com/hooks/charsi",
    secret: "endpoint-secret",
    events,
    active: true,
    createdAt: new Date().toISOString(),
  };
  endpoints.push(row);
  return row;
}

function fakeFetch(status: number, captured: Captured[]): typeof fetch {
  return (async (url: unknown, init?: unknown) => {
    const headers = ((init as { headers?: Record<string, string> }).headers ?? {}) as Record<string, string>;
    captured.push({ url: String(url), headers, body: String((init as { body?: unknown }).body ?? "") });
    return new Response(JSON.stringify({ ok: status < 300 }), { status });
  }) as unknown as typeof fetch;
}

describe("signWebhookPayload / verifyWebhookSignature", () => {
  it("round-trips, and rejects a tampered body, a wrong secret, and a stale timestamp", () => {
    const secret = "s3cr3t";
    const body = JSON.stringify({ id: "sale:1", type: "sale.completed" });
    const ts = 1_700_000_000;
    const signature = signWebhookPayload(secret, ts, body);
    assert.equal(signature.startsWith("sha256="), true);
    assert.equal(verifyWebhookSignature(secret, ts, body, signature, ts), true);
    assert.equal(verifyWebhookSignature(secret, ts, body + "x", signature, ts), false);
    assert.equal(verifyWebhookSignature("other", ts, body, signature, ts), false);
    assert.equal(verifyWebhookSignature(secret, ts, body, signature, ts + 301), false);
    assert.equal(verifyWebhookSignature(secret, ts, body, signature, ts + 299), true);
  });
});

describe("nextRetryAt", () => {
  it("backs off 5 minutes, then 30, then stops after 3 attempts", () => {
    const now = 1_700_000_000_000;
    assert.equal(nextRetryAt(1, now), now + 5 * 60_000);
    assert.equal(nextRetryAt(2, now), now + 30 * 60_000);
    assert.equal(nextRetryAt(3, now), null);
  });
});

describe("buildWebhookPayload", () => {
  it("carries id, type, createdAt, and data", () => {
    const payload = buildWebhookPayload("sale:order-1", "sale.completed", { orderId: "order-1" }, "2026-12-22T00:00:00.000Z");
    assert.deepEqual(payload, { id: "sale:order-1", type: "sale.completed", createdAt: "2026-12-22T00:00:00.000Z", data: { orderId: "order-1" } });
  });
});

describe("registerWebhookEndpoint", () => {
  it("registers an https endpoint and returns its secret once", async () => {
    const { store, endpoints } = fakeStore();
    const { row, secret } = await registerWebhookEndpoint("seller-1", { url: "https://example.com/hooks" }, store);
    assert.equal(secret.length, 64);
    assert.equal(endpoints.length, 1);
    assert.equal("secret" in row, false);
    assert.deepEqual(row.events, ["sale.completed", "subscription.renewed", "subscription.cancelled"]);
    assert.deepEqual(publicWebhookEndpoint(endpoints[0]), row);
  });

  it("refuses non-https and malformed URLs", async () => {
    const { store } = fakeStore();
    await assert.rejects(() => registerWebhookEndpoint("seller-1", { url: "http://example.com/hooks" }, store), /full https URL/);
    await assert.rejects(() => registerWebhookEndpoint("seller-1", { url: "not-a-url" }, store), /full https URL/);
  });
});

describe("emitCharsiWebhook", () => {
  it("delivers a signed payload to subscribed endpoints", async () => {
    const { store, endpoints, events, deliveries } = fakeStore();
    seedEndpoint(endpoints, ["sale.completed"]);
    const captured: Captured[] = [];
    const result = await emitCharsiWebhook("sale.completed", "sale:order-1", { orderId: "order-1", amountCents: 34700 }, { store, fetchImpl: fakeFetch(200, captured) });
    assert.equal(result.emitted, true);
    assert.equal(result.deliveries, 1);
    assert.equal(events.length, 1);
    assert.equal(events[0].payload.id, "sale:order-1");
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].status, "delivered");
    assert.equal(deliveries[0].attempts, 1);
    assert.equal(captured.length, 1);
    assert.equal(captured[0].headers["x-charsi-event"], "sale.completed");
    const ts = Number(captured[0].headers["x-charsi-timestamp"]);
    assert.equal(verifyWebhookSignature("endpoint-secret", ts, captured[0].body, captured[0].headers["x-charsi-signature"], ts), true);
    assert.equal(JSON.parse(captured[0].body).data.orderId, "order-1");
  });

  it("never emits the same dedupe key twice", async () => {
    const { store, endpoints, events, deliveries } = fakeStore();
    seedEndpoint(endpoints, ["sale.completed"]);
    const captured: Captured[] = [];
    const fetchImpl = fakeFetch(200, captured);
    await emitCharsiWebhook("sale.completed", "sale:order-1", { orderId: "order-1" }, { store, fetchImpl });
    const second = await emitCharsiWebhook("sale.completed", "sale:order-1", { orderId: "order-1" }, { store, fetchImpl });
    assert.deepEqual(second, { emitted: false, reason: "duplicate" });
    assert.equal(events.length, 1);
    assert.equal(deliveries.length, 1);
    assert.equal(captured.length, 1);
  });

  it("only delivers to endpoints subscribed to that event", async () => {
    const { store, endpoints, deliveries } = fakeStore();
    seedEndpoint(endpoints, ["sale.completed"]);
    const captured: Captured[] = [];
    const result = await emitCharsiWebhook("subscription.renewed", "subscription-renewed:inv-1", { stripeSubscriptionId: "sub_1" }, { store, fetchImpl: fakeFetch(200, captured) });
    assert.equal(result.emitted, true);
    assert.equal(result.deliveries, 0);
    assert.equal(deliveries.length, 0);
    assert.equal(captured.length, 0);
  });

  it("records a failed first attempt instead of throwing", async () => {
    const { store, endpoints, deliveries } = fakeStore();
    seedEndpoint(endpoints, ["sale.completed"]);
    const result = await emitCharsiWebhook("sale.completed", "sale:order-2", { orderId: "order-2" }, { store, fetchImpl: fakeFetch(500, []) });
    assert.equal(result.emitted, true);
    assert.equal(deliveries[0].status, "failed");
    assert.equal(deliveries[0].attempts, 1);
    assert.equal(deliveries[0].lastStatus, 500);
    assert.equal(deliveries[0].lastError, "HTTP 500");
  });

  it("records a thrown fetch as a failure with the error kept", async () => {
    const { store, endpoints, deliveries } = fakeStore();
    seedEndpoint(endpoints, ["sale.completed"]);
    const throwing = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    await emitCharsiWebhook("sale.completed", "sale:order-3", { orderId: "order-3" }, { store, fetchImpl: throwing });
    assert.equal(deliveries[0].status, "failed");
    assert.equal(deliveries[0].lastError, "network down");
  });
});

describe("retryWebhookDeliveries", () => {
  it("retries a failed delivery to success, and stops after 3 attempts", async () => {
    const { store, endpoints, deliveries } = fakeStore();
    seedEndpoint(endpoints, ["sale.completed"]);
    await emitCharsiWebhook("sale.completed", "sale:order-9", { orderId: "order-9" }, { store, fetchImpl: fakeFetch(500, []) });
    assert.equal(deliveries[0].attempts, 1);
    // Simulate the 5-minute backoff passing: the retry is due.
    deliveries[0].nextAttemptAt = new Date(0).toISOString();
    const swept = await retryWebhookDeliveries({ store, fetchImpl: fakeFetch(200, []), nowMs: Date.now() + 6 * 60_000 });
    assert.deepEqual(swept, { retried: 1, delivered: 1, failed: 0 });
    assert.equal(deliveries[0].status, "delivered");
    assert.equal(deliveries[0].attempts, 2);
  });

  it("gives up after the third failure and never retries again", async () => {
    const { store, endpoints, deliveries } = fakeStore();
    seedEndpoint(endpoints, ["sale.completed"]);
    const failing = fakeFetch(500, []);
    await emitCharsiWebhook("sale.completed", "sale:order-10", { orderId: "order-10" }, { store, fetchImpl: failing });
    deliveries[0].nextAttemptAt = new Date(0).toISOString();
    await retryWebhookDeliveries({ store, fetchImpl: failing, nowMs: Date.now() + 6 * 60_000 });
    deliveries[0].nextAttemptAt = new Date(0).toISOString();
    await retryWebhookDeliveries({ store, fetchImpl: failing, nowMs: Date.now() + 31 * 60_000 });
    assert.equal(deliveries[0].attempts, 3);
    assert.equal(deliveries[0].status, "failed");
    const swept = await retryWebhookDeliveries({ store, fetchImpl: fakeFetch(200, []), nowMs: Date.now() + 61 * 60_000 });
    assert.deepEqual(swept, { retried: 0, delivered: 0, failed: 0 });
    assert.equal(deliveries[0].attempts, 3);
  });
});

describe("deliverAttempt", () => {
  it("marks a 2xx delivery delivered on the first attempt", async () => {
    const { store, deliveries } = fakeStore();
    const delivery = await store.createDelivery("ep-1", "evt-1");
    const ok = await deliverAttempt(delivery, "https://example.com/hooks", "secret", buildWebhookPayload("sale:x", "sale.completed", {}), { store, fetchImpl: fakeFetch(200, []) });
    assert.equal(ok, true);
    assert.equal(deliveries[0].status, "delivered");
    assert.equal(deliveries[0].attempts, 1);
  });
});
