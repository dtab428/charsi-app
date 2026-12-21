import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generateAnswer } from "./gemini";

// Gemini client for /ask. The fetch is injected — no live API calls in
// tests, and the key is a mock value only, never a real one.

function fakeFetch(response: { status: number; body: unknown }): typeof fetch {
  return (async () => ({
    ok: response.status >= 200 && response.status < 300,
    status: response.status,
    json: async () => response.body,
  })) as unknown as typeof fetch;
}

const okBody = { candidates: [{ content: { parts: [{ text: "It's worth about $150." }] } }] };

describe("generateAnswer", () => {
  it("returns the joined text on success", async () => {
    const result = await generateAnswer("prompt", { apiKey: "test-key", fetchImpl: fakeFetch({ status: 200, body: okBody }) });
    assert.deepEqual(result, { ok: true, text: "It's worth about $150." });
  });

  it("missing key returns before any fetch", async () => {
    let called = false;
    const result = await generateAnswer("prompt", {
      apiKey: "",
      fetchImpl: (async () => {
        called = true;
        throw new Error("must not fetch");
      }) as unknown as typeof fetch,
    });
    assert.deepEqual(result, { ok: false, reason: "missing-key" });
    assert.equal(called, false);
  });

  it("429 is rate-limited", async () => {
    const result = await generateAnswer("prompt", { apiKey: "test-key", fetchImpl: fakeFetch({ status: 429, body: {} }) });
    assert.deepEqual(result, { ok: false, reason: "rate-limited" });
  });

  it("a 500 is a plain failure", async () => {
    const result = await generateAnswer("prompt", { apiKey: "test-key", fetchImpl: fakeFetch({ status: 500, body: {} }) });
    assert.deepEqual(result, { ok: false, reason: "failed" });
  });

  it("an empty candidates list is a failure", async () => {
    const result = await generateAnswer("prompt", { apiKey: "test-key", fetchImpl: fakeFetch({ status: 200, body: { candidates: [] } }) });
    assert.deepEqual(result, { ok: false, reason: "failed" });
  });

  it("a thrown fetch is a failure", async () => {
    const result = await generateAnswer("prompt", {
      apiKey: "test-key",
      fetchImpl: (async () => {
        throw new Error("network down");
      }) as unknown as typeof fetch,
    });
    assert.deepEqual(result, { ok: false, reason: "failed" });
  });
});
