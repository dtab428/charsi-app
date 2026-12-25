import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { classifyPhotoUploadResponse, uploadListingPhotos } from "./listing-photo-upload";

describe("classifyPhotoUploadResponse", () => {
  it("trusts the route's kind when it names the cause", () => {
    assert.deepEqual(classifyPhotoUploadResponse(503, { error: "Photo storage is full right now — the photo store hit its limit.", kind: "storage-unavailable" }), {
      kind: "storage-unavailable",
      message: "Photo storage is full right now — the photo store hit its limit.",
    });
    assert.deepEqual(classifyPhotoUploadResponse(503, { error: "The photo store didn't answer — try again in a moment.", kind: "transient" }), {
      kind: "transient",
      message: "The photo store didn't answer — try again in a moment.",
    });
    assert.deepEqual(classifyPhotoUploadResponse(503, { error: "Photo uploads need a Vercel Blob store.", kind: "storage-unconfigured", unconfigured: true }), {
      kind: "storage-unconfigured",
      message: "Photo uploads need a Vercel Blob store.",
    });
  });

  it("falls back to a default message when the route's kind has no message", () => {
    assert.equal(classifyPhotoUploadResponse(503, { kind: "storage-unavailable" }).message, "Photo storage is full right now — the photo store hit its limit. Try again later.");
    assert.equal(classifyPhotoUploadResponse(503, { kind: "transient" }).message, "The photo store didn't answer — try again in a moment.");
  });

  it("maps status codes when the route sends no kind", () => {
    assert.equal(classifyPhotoUploadResponse(401, { error: "Sign in with Discord to use the marketplace." }).kind, "unauthorized");
    assert.equal(classifyPhotoUploadResponse(401, {}).message, "Sign in with Discord to upload photos.");
    assert.equal(classifyPhotoUploadResponse(429, {}).kind, "rate-limited");
    assert.equal(classifyPhotoUploadResponse(400, {}).kind, "validation");
    assert.equal(classifyPhotoUploadResponse(503, {}).kind, "transient");
    assert.equal(classifyPhotoUploadResponse(500, { error: "Something broke." }).kind, "unknown");
    assert.equal(classifyPhotoUploadResponse(500, { error: "Something broke." }).message, "Something broke.");
    assert.equal(classifyPhotoUploadResponse(500, {}).message, "Those photos didn't upload.");
  });

  it("treats a non-object payload as an unknown failure with the default message", () => {
    assert.deepEqual(classifyPhotoUploadResponse(500, null), { kind: "unknown", message: "Those photos didn't upload." });
    assert.deepEqual(classifyPhotoUploadResponse(500, "oops"), { kind: "unknown", message: "Those photos didn't upload." });
  });
});

describe("uploadListingPhotos", () => {
  const realFetch = globalThis.fetch;
  let payload: unknown = { urls: ["https://blob.example/photo.webp"] };
  let status = 201;
  let jsonThrows = false;
  let fetchThrows: Error | null = null;
  let bodies: unknown[] = [];

  function file(name: string) {
    return new File([new Uint8Array([1, 2, 3])], name, { type: "image/webp" });
  }

  before(() => {
    globalThis.fetch = (async (_url: string, init?: { body?: unknown }) => {
      bodies.push(init?.body);
      if (fetchThrows) throw fetchThrows;
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => {
          if (jsonThrows) throw new Error("not json");
          return payload;
        },
      } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  function reset() {
    payload = { urls: ["https://blob.example/photo.webp"] };
    status = 201;
    jsonThrows = false;
    fetchThrows = null;
    bodies = [];
  }

  it("returns the url on success and posts one file per request", async () => {
    reset();
    const results = await uploadListingPhotos([file("a.webp"), file("b.webp")]);
    assert.equal(results.length, 2);
    assert.equal(results[0]?.ok, true);
    assert.equal(results[1]?.ok, true);
    assert.equal(bodies.length, 2);
    assert.ok(bodies.every((body) => body instanceof FormData));
  });

  it("reports a network failure as a result instead of throwing, and never leaves the caller hanging", async () => {
    reset();
    fetchThrows = new Error("fetch failed");
    const results = await uploadListingPhotos([file("a.webp")]);
    assert.equal(results.length, 1);
    const only = results[0];
    assert.ok(only && !only.ok);
    if (only && !only.ok) {
      assert.equal(only.kind, "network");
      assert.equal(only.message, "No connection — the upload never reached Charsi. Check your connection and try again.");
    }
  });

  it("tolerates a non-JSON error body instead of throwing", async () => {
    reset();
    status = 502;
    jsonThrows = true;
    const results = await uploadListingPhotos([file("a.webp")]);
    assert.equal(results[0]?.ok, false);
    if (results[0] && !results[0].ok) assert.equal(results[0].kind, "unknown");
  });

  it("keeps per-file results in order and reports progress as each file lands", async () => {
    reset();
    status = 503;
    payload = { error: "Photo storage is full right now — the photo store hit its limit.", kind: "storage-unavailable" };
    const seen: { done: number; total: number }[] = [];
    const results = await uploadListingPhotos([file("a.webp"), file("b.webp")], (result, done, total) => {
      seen.push({ done, total });
      assert.equal(result.ok, false);
    });
    assert.deepEqual(seen, [
      { done: 1, total: 2 },
      { done: 2, total: 2 },
    ]);
    assert.equal(results.length, 2);
    if (results[0] && !results[0].ok) assert.equal(results[0].kind, "storage-unavailable");
    if (results[1] && !results[1].ok) assert.equal(results[1].message, "Photo storage is full right now — the photo store hit its limit.");
  });
});
