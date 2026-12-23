import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  API_KEY_LIMIT,
  API_KEY_WINDOW_MS,
  apiKeyLimited,
  authenticatePublicApi,
  clearApiRateLimits,
  confirmCheckoutPayment,
  isSafeReturnUrl,
  requireApiScope,
} from "./public-api";
import { createApiKey, generateApiKeyValue, hashApiKey, type ApiKeyRow, type ApiKeyStore } from "./api-keys";
import type Stripe from "stripe";

// Slice 16: public API auth, rate limit, and payment confirmation —
// all against fakes. No test ever hits Stripe or the database live.
function fakeKeyStore(): { store: ApiKeyStore; rows: ApiKeyRow[] } {
  const rows: ApiKeyRow[] = [];
  let n = 0;
  const store: ApiKeyStore = {
    async findByHash(hash) {
      return rows.find((r) => r.keyHash === hash) ?? null;
    },
    async insert(row) {
      n += 1;
      const created: ApiKeyRow = { ...row, id: `key-${n}`, revokedAt: null, lastUsedAt: null, createdAt: new Date().toISOString() };
      rows.push(created);
      return created;
    },
    async list(sellerId) {
      return rows.filter((r) => r.sellerId === sellerId);
    },
    async revoke(id, sellerId) {
      const row = rows.find((r) => r.id === id && r.sellerId === sellerId && !r.revokedAt);
      if (!row) return false;
      row.revokedAt = new Date().toISOString();
      return true;
    },
    async touchLastUsed() {},
  };
  return { store, rows };
}

describe("apiKeyLimited", () => {
  it("allows up to the limit per key, then blocks, and frees after the window", () => {
    clearApiRateLimits();
    const now = 1_700_000_000_000;
    const hash = "hash-a";
    for (let i = 0; i < API_KEY_LIMIT; i += 1) assert.equal(apiKeyLimited(hash, now), false);
    assert.equal(apiKeyLimited(hash, now), true);
    // Another key is unaffected.
    assert.equal(apiKeyLimited("hash-b", now), false);
    assert.equal(apiKeyLimited(hash, now + API_KEY_WINDOW_MS), false);
  });
});

describe("isSafeReturnUrl", () => {
  it("accepts https only", () => {
    assert.equal(isSafeReturnUrl("https://example.com/done"), true);
    assert.equal(isSafeReturnUrl("http://example.com/done"), false);
    assert.equal(isSafeReturnUrl("/listings/1"), false);
    assert.equal(isSafeReturnUrl("javascript:alert(1)"), false);
    assert.equal(isSafeReturnUrl(undefined), false);
    assert.equal(isSafeReturnUrl(""), false);
  });
});

describe("authenticatePublicApi", () => {
  it("401s a missing key", async () => {
    clearApiRateLimits();
    const { store } = fakeKeyStore();
    const result = await authenticatePublicApi(new Request("https://example.com/api/v1/orders/x"), store);
    assert.ok("response" in result);
    assert.equal(result.response.status, 401);
  });

  it("401s an unknown key and a revoked key alike", async () => {
    clearApiRateLimits();
    const { store, rows } = fakeKeyStore();
    const { key, row } = await createApiKey("seller-1", "One", [], store);
    const authed = await authenticatePublicApi(new Request("https://example.com/api/v1/orders/x", { headers: { authorization: `Bearer ${key}` } }), store);
    assert.ok("auth" in authed);
    if ("auth" in authed) assert.equal(authed.auth.sellerId, "seller-1");
    const unknown = await authenticatePublicApi(new Request("https://example.com/api/v1/orders/x", { headers: { authorization: "Bearer ck_0000000000000000000000000000000000000000" } }), store);
    assert.ok("response" in unknown && unknown.response.status === 401);
    rows[0].revokedAt = new Date().toISOString();
    assert.equal(row.id, rows[0].id);
    const revoked = await authenticatePublicApi(new Request("https://example.com/api/v1/orders/x", { headers: { authorization: `Bearer ${key}` } }), store);
    assert.ok("response" in revoked && revoked.response.status === 401);
  });

  it("429s after 60 requests in a minute for one key", async () => {
    clearApiRateLimits();
    const { store } = fakeKeyStore();
    const { key } = await createApiKey("seller-1", "Busy", [], store);
    const request = () => new Request("https://example.com/api/v1/orders/x", { headers: { authorization: `Bearer ${key}` } });
    for (let i = 0; i < API_KEY_LIMIT; i += 1) {
      const result = await authenticatePublicApi(request(), store);
      assert.ok("auth" in result);
    }
    const limited = await authenticatePublicApi(request(), store);
    assert.ok("response" in limited && limited.response.status === 429);
  });

  it("requireApiScope 403s a key without the scope", () => {
    const auth = { keyId: "k", sellerId: "s", scopes: ["orders:read"] };
    assert.equal(requireApiScope(auth, "orders:read"), null);
    const denied = requireApiScope(auth, "checkout:create");
    assert.ok(denied && denied.status === 403);
  });
});

describe("confirmCheckoutPayment", () => {
  type FakeOrder = {
    id: string;
    sellerId: string;
    status: string;
    stripeCheckoutSessionId: string | null;
  };
  function setup(order: FakeOrder | null, paymentStatus: string) {
    let current: FakeOrder | null = order;
    const handled: unknown[] = [];
    const deps = {
      getOrderRowFn: (async () => current) as unknown as NonNullable<Parameters<typeof confirmCheckoutPayment>[2]>["getOrderRowFn"],
      retrieveSessionFn: async () => ({ id: "cs_test_1", payment_status: paymentStatus, metadata: {} }),
      handleStripeEventFn: (async (event: Stripe.Event) => {
        handled.push(event);
        if (current) current = { ...current, status: "paid" };
        return { handled: true };
      }) as unknown as NonNullable<Parameters<typeof confirmCheckoutPayment>[2]>["handleStripeEventFn"],
    };
    return { deps, handled: () => handled };
  }

  it("404s a missing order and 403s another seller's order", async () => {
    const missing = setup(null, "paid");
    assert.deepEqual(await confirmCheckoutPayment("order-1", "seller-1", missing.deps), { ok: false, status: 404, error: "No order like that." });
    const others = setup({ id: "order-1", sellerId: "seller-2", status: "unpaid", stripeCheckoutSessionId: "cs_test_1" }, "paid");
    assert.deepEqual(await confirmCheckoutPayment("order-1", "seller-1", others.deps), { ok: false, status: 403, error: "That order isn’t yours." });
  });

  it("409s an order with no Checkout Session", async () => {
    const { deps } = setup({ id: "order-1", sellerId: "seller-1", status: "unpaid", stripeCheckoutSessionId: null }, "paid");
    assert.deepEqual(await confirmCheckoutPayment("order-1", "seller-1", deps), { ok: false, status: 409, error: "That order has no Checkout Session to confirm." });
  });

  it("happy path: Stripe paid + order unpaid runs the webhook handler once and reports paid", async () => {
    const { deps, handled } = setup({ id: "order-1", sellerId: "seller-1", status: "unpaid", stripeCheckoutSessionId: "cs_test_1" }, "paid");
    const result = await confirmCheckoutPayment("order-1", "seller-1", deps);
    assert.deepEqual(result, { ok: true, orderId: "order-1", status: "paid", paymentStatus: "paid", paid: true });
    assert.equal(handled().length, 1);
    const event = handled()[0] as { id: string; type: string };
    assert.equal(event.id, "api-confirm-cs_test_1");
    assert.equal(event.type, "checkout.session.completed");
  });

  it("does not call the handler when Stripe says unpaid, or when the order is already paid", async () => {
    const unpaid = setup({ id: "order-1", sellerId: "seller-1", status: "unpaid", stripeCheckoutSessionId: "cs_test_1" }, "unpaid");
    assert.deepEqual(await confirmCheckoutPayment("order-1", "seller-1", unpaid.deps), {
      ok: true,
      orderId: "order-1",
      status: "unpaid",
      paymentStatus: "unpaid",
      paid: false,
    });
    assert.equal(unpaid.handled().length, 0);
    const paid = setup({ id: "order-1", sellerId: "seller-1", status: "paid", stripeCheckoutSessionId: "cs_test_1" }, "paid");
    assert.deepEqual(await confirmCheckoutPayment("order-1", "seller-1", paid.deps), {
      ok: true,
      orderId: "order-1",
      status: "paid",
      paymentStatus: "paid",
      paid: true,
    });
    assert.equal(paid.handled().length, 0);
  });
});

describe("hashApiKey (rate-limit keying)", () => {
  it("the limiter keys on the hash, never the raw key", () => {
    const { key } = generateApiKeyValue();
    assert.equal(hashApiKey(key).length, 64);
    assert.equal(hashApiKey(key).includes(key), false);
  });
});
