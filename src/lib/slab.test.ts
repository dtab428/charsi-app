import assert from "node:assert/strict";
import { test } from "node:test";
import { psaImageFromResponse, resolveSlabPhotos } from "./slab";

test("PSA's ImageURL is read out of the cert response", () => {
  assert.equal(
    psaImageFromResponse({ PSACert: { CertNumber: 12345678, ImageURL: "https://images.psacard.com/slab/12345678.jpg" } }),
    "https://images.psacard.com/slab/12345678.jpg",
  );
  assert.equal(psaImageFromResponse({ PSACert: { CertNumber: 12345678 } }), null);
  assert.equal(psaImageFromResponse({ PSACert: { ImageURL: "http://example.com/x.jpg" } }), null);
  assert.equal(psaImageFromResponse({}), null);
  assert.equal(psaImageFromResponse(null), null);
});

test("PSA without a token resolves to the lookup link only", async () => {
  const before = process.env.PSA_API_TOKEN;
  delete process.env.PSA_API_TOKEN;
  try {
    const result = await resolveSlabPhotos("PSA", "12345678");
    assert.deepEqual(result.images, []);
    assert.equal(result.lookupUrl, "https://www.psacard.com/cert/12345678");
    assert.equal(result.note, "psa-token-missing");
  } finally {
    if (before !== undefined) process.env.PSA_API_TOKEN = before;
  }
});

test("PSA with a token calls the official API and keeps its image", async () => {
  const before = process.env.PSA_API_TOKEN;
  const fetchBefore = globalThis.fetch;
  process.env.PSA_API_TOKEN = "test-token";
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    assert.equal(String(url), "https://api.psacard.com/publicapi/cert/GetByCertNumber/12345678");
    assert.equal((init?.headers as Record<string, string>).authorization, "bearer test-token");
    return new Response(JSON.stringify({ PSACert: { ImageURL: "https://images.psacard.com/slab/12345678.jpg" } }), { status: 200 });
  }) as typeof fetch;
  try {
    const result = await resolveSlabPhotos("PSA", "12345678");
    assert.deepEqual(result.images, ["https://images.psacard.com/slab/12345678.jpg"]);
    assert.equal(result.source, "psa-api");
  } finally {
    if (before !== undefined) process.env.PSA_API_TOKEN = before;
    else delete process.env.PSA_API_TOKEN;
    globalThis.fetch = fetchBefore;
  }
});

test("a failed PSA call answers no images instead of throwing", async () => {
  const before = process.env.PSA_API_TOKEN;
  const fetchBefore = globalThis.fetch;
  process.env.PSA_API_TOKEN = "test-token";
  globalThis.fetch = (async () => new Response("nope", { status: 500 })) as typeof fetch;
  try {
    const result = await resolveSlabPhotos("PSA", "12345678");
    assert.deepEqual(result.images, []);
    assert.equal(result.note, "psa-unavailable");
  } finally {
    if (before !== undefined) process.env.PSA_API_TOKEN = before;
    else delete process.env.PSA_API_TOKEN;
    globalThis.fetch = fetchBefore;
  }
});

test("CGC and TAG resolve to their lookup links without fetching", async () => {
  const fetchBefore = globalThis.fetch;
  let called = 0;
  globalThis.fetch = (async () => {
    called += 1;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    const cgc = await resolveSlabPhotos("CGC", "4023970313");
    assert.deepEqual(cgc.images, []);
    assert.equal(cgc.lookupUrl, "https://www.cgccards.com/certlookup/4023970313/");
    assert.equal(cgc.note, "cgc-bot-blocked");
    const tag = await resolveSlabPhotos("TAG", "P5445154");
    assert.deepEqual(tag.images, []);
    assert.equal(tag.lookupUrl, "https://my.taggrading.com/card/P5445154");
    assert.equal(tag.note, "tag-bot-blocked");
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = fetchBefore;
  }
});
