import assert from "node:assert/strict";
import { test } from "node:test";
import { POST } from "./route";

function post(body: unknown): Request {
  return new Request("http://localhost/api/sales/ondemand", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("api/sales/ondemand: without a database it answers unavailable, never an error", async () => {
  const response = await POST(post({ printKey: "pop5-16::normal", scope: "PSA-8", source: "card-page" }));
  assert.equal(response.status, 200);
  const payload = (await response.json()) as { status?: string; printKey?: string; scope?: string };
  assert.equal(payload.status, "unavailable");
  assert.equal(payload.printKey, "pop5-16::normal");
  assert.equal(payload.scope, "PSA-8");
});

test("api/sales/ondemand: the route never fetches — a throwing fetch changes nothing", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("must not fetch");
  }) as unknown as typeof fetch;
  try {
    const response = await POST(post({ printKey: "pop5-16::normal", scope: "raw" }));
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as { status?: string }).status, "unavailable");
  } finally {
    globalThis.fetch = original;
  }
});

test("api/sales/ondemand: a missing or unparsable printKey is a 400", async () => {
  for (const body of [{ scope: "PSA-8" }, { printKey: "pop5-16", scope: "PSA-8" }, { printKey: 42, scope: "PSA-8" }]) {
    const response = await POST(post(body));
    assert.equal(response.status, 400);
  }
});

test("api/sales/ondemand: an invalid scope is a 400", async () => {
  for (const scope of ["banana", "PSA-", "psa-8", "PSA-8 (OC", "sealed"]) {
    const response = await POST(post({ printKey: "pop5-16::normal", scope }));
    assert.equal(response.status, 400);
  }
  // Qualified grades are real scopes, not 400s.
  const response = await POST(post({ printKey: "pop5-16::normal", scope: "PSA-9 (OC)" }));
  assert.equal(response.status, 200);
});

test("api/sales/ondemand: an unknown card is a 400", async () => {
  const response = await POST(post({ printKey: "no-such-card::normal", scope: "raw" }));
  assert.equal(response.status, 400);
});

test("api/sales/ondemand: a sealed product is a 400 — the free lane is card-only", async () => {
  const response = await POST(post({ printKey: "sealed-swsh7-booster-box::sealed", scope: "raw" }));
  assert.equal(response.status, 400);
  const payload = (await response.json()) as { error?: string };
  assert.match(payload.error ?? "", /Sealed products/);
});

test("api/sales/ondemand: a malformed body is a 400", async () => {
  const response = await POST(
    new Request("http://localhost/api/sales/ondemand", { method: "POST", headers: { "content-type": "application/json" }, body: "{" }),
  );
  assert.equal(response.status, 400);
});
