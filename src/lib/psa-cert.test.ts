import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchPsaCertImage, psaCertImageFromResponse } from "./psa-cert";

test("psaCertImageFromResponse finds an image under an image-ish key", () => {
  assert.equal(
    psaCertImageFromResponse({ imaging: { frontImageUrl: "https://images.psacard.com/slab/12345678_front.jpg", other: "x" } }),
    "https://images.psacard.com/slab/12345678_front.jpg",
  );
});

test("psaCertImageFromResponse finds an image inside an array", () => {
  assert.equal(
    psaCertImageFromResponse({ images: [{ url: "https://cdn.example.com/a.webp" }, { url: "https://cdn.example.com/b.webp" }] }),
    "https://cdn.example.com/a.webp",
  );
});

test("psaCertImageFromResponse prefers a keyed image over a bare URL", () => {
  assert.equal(
    psaCertImageFromResponse({ note: "https://cdn.example.com/bare.png", imaging: { slabPhoto: "https://cdn.example.com/slab.png" } }),
    "https://cdn.example.com/slab.png",
  );
});

test("psaCertImageFromResponse answers null with no image anywhere", () => {
  assert.equal(psaCertImageFromResponse({ pop: { grade8: 12 }, cert: "12345678" }), null);
  assert.equal(psaCertImageFromResponse(null), null);
  assert.equal(psaCertImageFromResponse("nope"), null);
});

test("psaCertImageFromResponse rejects non-image URLs", () => {
  assert.equal(psaCertImageFromResponse({ imaging: { frontImageUrl: "https://psacard.com/cert/12345678" } }), null);
  assert.equal(psaCertImageFromResponse({ imaging: { frontImageUrl: "http://images.psacard.com/slab.jpg" } }), null);
});

test("fetchPsaCertImage answers null with no key configured", async () => {
  delete process.env.PSA_CERT_API_KEY;
  let called = false;
  const fetchImpl = (async () => {
    called = true;
    return new Response("{}");
  }) as unknown as typeof fetch;
  assert.equal(await fetchPsaCertImage("12345678", fetchImpl), null);
  assert.equal(called, false);
});

test("fetchPsaCertImage sends the key and parses the imaging response", async () => {
  process.env.PSA_CERT_API_KEY = "test-key";
  let seenUrl = "";
  let seenKey = "";
  const fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
    seenUrl = url;
    seenKey = init.headers["x-api-key"];
    return new Response(JSON.stringify({ imaging: { imageUrl: "https://images.psacard.com/slab/12345678.jpg" } }), { status: 200 });
  }) as unknown as typeof fetch;
  assert.equal(await fetchPsaCertImage("12345678", fetchImpl), "https://images.psacard.com/slab/12345678.jpg");
  assert.match(seenUrl, /api\.collectors\.com\/v1\/developer\/certificate\/12345678\?sections=imaging/);
  assert.equal(seenKey, "test-key");
  delete process.env.PSA_CERT_API_KEY;
});

test("fetchPsaCertImage answers null on a failed call", async () => {
  process.env.PSA_CERT_API_KEY = "test-key";
  const failing = (async () => new Response("nope", { status: 429 })) as unknown as typeof fetch;
  assert.equal(await fetchPsaCertImage("12345678", failing), null);
  const throwing = (async () => {
    throw new Error("down");
  }) as unknown as typeof fetch;
  assert.equal(await fetchPsaCertImage("12345678", throwing), null);
  delete process.env.PSA_CERT_API_KEY;
});
