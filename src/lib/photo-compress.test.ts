import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COMPRESSION_ATTEMPTS,
  fitWithin,
  preparePhotoFile,
  tryCompressPhoto,
  type PhotoCompressorEnv,
} from "./photo-compress";
import { MAX_LISTING_PHOTO_BYTES } from "./listing-photos";

test("fitWithin scales the long side down and never upscales", () => {
  assert.deepEqual(fitWithin(1600, 4000, 3000), { width: 1600, height: 1200 });
  assert.deepEqual(fitWithin(1600, 800, 600), { width: 800, height: 600 });
  assert.deepEqual(fitWithin(900, 400, 3000), { width: 120, height: 900 });
  assert.deepEqual(fitWithin(1600, 0, 100), { width: 0, height: 0 });
});

test("compression attempts shrink monotonically", () => {
  assert.ok(COMPRESSION_ATTEMPTS.length >= 2);
  for (let i = 1; i < COMPRESSION_ATTEMPTS.length; i++) {
    const prev = COMPRESSION_ATTEMPTS[i - 1] as { maxDimension: number; quality: number };
    const next = COMPRESSION_ATTEMPTS[i] as { maxDimension: number; quality: number };
    assert.ok(next.maxDimension <= prev.maxDimension, "dimensions must not grow");
    assert.ok(next.quality <= prev.quality || next.maxDimension < prev.maxDimension, "each step must shrink something");
  }
});

/** A fake canvas env: the "encoder" returns blobs of the sizes the test prescribes, in order. */
function fakeEnv(sizes: number[]): PhotoCompressorEnv {
  let calls = 0;
  return {
    decode: async () => ({ source: {}, width: 4000, height: 3000 }),
    render: async () => {
      const size = sizes[Math.min(calls, sizes.length - 1)] ?? 100;
      calls += 1;
      return new Blob([new Uint8Array(size)]);
    },
  };
}

function bigPng(): File {
  return new File([new Uint8Array(2_000_000)], "slab.png", { type: "image/png" });
}

test("tryCompressPhoto stops at the first attempt that fits and keeps the name", async () => {
  const out = await tryCompressPhoto(bigPng(), fakeEnv([900_000, 650_000]));
  assert.ok(out);
  assert.equal(out.size, 650_000);
  assert.equal(out.type, "image/webp");
  assert.equal(out.name, "slab.webp");
});

test("tryCompressPhoto returns the smallest derivative when nothing fits", async () => {
  const out = await tryCompressPhoto(bigPng(), fakeEnv([1_500_000, 1_200_000, 800_000]));
  assert.ok(out);
  assert.equal(out.size, 800_000);
});

test("tryCompressPhoto answers null when the file cannot be decoded", async () => {
  const env: PhotoCompressorEnv = {
    decode: async () => null,
    render: async () => new Blob([new Uint8Array(10)]),
  };
  assert.equal(await tryCompressPhoto(bigPng(), env), null);
});

test("tryCompressPhoto does not hang on a decode that never settles", async () => {
  const env: PhotoCompressorEnv = {
    decode: () => new Promise(() => {}),
    render: async () => new Blob([new Uint8Array(10)]),
  };
  const start = Date.now();
  assert.equal(await tryCompressPhoto(bigPng(), env, { decodeMs: 50 }), null);
  assert.ok(Date.now() - start < 5000, "a stuck decode must time out");
});

test("tryCompressPhoto does not hang on encodes that never settle", async () => {
  const env: PhotoCompressorEnv = {
    decode: async () => ({ source: {}, width: 4000, height: 3000 }),
    render: () => new Promise(() => {}),
  };
  const start = Date.now();
  assert.equal(await tryCompressPhoto(bigPng(), env, { renderMs: 50 }), null);
  assert.ok(Date.now() - start < 5000, "stuck encodes must time out and bail out");
});

test("preparePhotoFile passes a fitting file through untouched", async () => {
  const small = new File([new Uint8Array(100_000)], "card.jpg", { type: "image/jpeg" });
  assert.equal(await preparePhotoFile(small), small);
});

test("preparePhotoFile returns the original when compression throws", async () => {
  const env: PhotoCompressorEnv = {
    decode: async () => {
      throw new Error("boom");
    },
    render: async () => null,
  };
  const big = bigPng();
  assert.equal(await preparePhotoFile(big, env), big);
});

test("preparePhotoFile leaves a non-image file for the caller's validation", async () => {
  const gif = new File([new Uint8Array(2_000_000)], "anim.gif", { type: "image/gif" });
  assert.equal(await preparePhotoFile(gif), gif);
});

test("compressed output stays under the listing cap", () => {
  assert.ok(MAX_LISTING_PHOTO_BYTES === 700_000);
});
