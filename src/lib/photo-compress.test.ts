import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COMPRESSION_ATTEMPTS,
  fitWithin,
  formatBytes,
  formatPhotoFeedback,
  isCompressiblePhotoInput,
  isHeicInput,
  preparePhotoFile,
  preparePhotoFileDetailed,
  tryCompressPhoto,
  tryCompressPhotoDetailed,
  type PhotoCompressorEnv,
  type PhotoPrepareDetail,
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

test("the schedule is quality-first: lossless 2048px first, near-lossless next, small steps only as a last resort", () => {
  assert.deepEqual(COMPRESSION_ATTEMPTS[0], { maxDimension: 2048, quality: 1 });
  assert.ok(COMPRESSION_ATTEMPTS[1]?.maxDimension === 2048 && (COMPRESSION_ATTEMPTS[1]?.quality ?? 0) >= 0.9);
  assert.ok(COMPRESSION_ATTEMPTS.every((attempt) => attempt.quality >= 0.88 || attempt.maxDimension < 2048));
  assert.ok(COMPRESSION_ATTEMPTS.some((attempt) => attempt.maxDimension <= 640), "a last-resort step must exist so a normal phone photo always fits");
});

test("isHeicInput catches HEIC/HEIF by type and by .heic name when the picker leaves the type blank", () => {
  assert.equal(isHeicInput({ type: "image/heic", name: "IMG_1234.heic" }), true);
  assert.equal(isHeicInput({ type: "image/heif", name: "IMG_1234.heif" }), true);
  assert.equal(isHeicInput({ type: "", name: "IMG_1234.HEIC" }), true);
  assert.equal(isHeicInput({ type: "image/jpeg", name: "card.jpg" }), false);
  assert.equal(isCompressiblePhotoInput({ type: "image/heic", name: "IMG_1234.heic" }), true);
  assert.equal(isCompressiblePhotoInput({ type: "image/gif", name: "anim.gif" }), false);
});

function bigHeic(): File {
  return new File([new Uint8Array(3_000_000)], "IMG_4821.heic", { type: "image/heic" });
}

test("an iPhone HEIC is compressed to WebP under the cap, at near-lossless quality", async () => {
  const { file, detail } = await preparePhotoFileDetailed(bigHeic(), fakeEnv([900_000, 650_000]));
  assert.equal(file.type, "image/webp");
  assert.equal(file.size, 650_000);
  assert.ok(file.size <= MAX_LISTING_PHOTO_BYTES);
  assert.equal(file.name, "IMG_4821.webp");
  assert.equal(detail.outcome, "compressed");
  assert.equal(detail.convertedFromHeic, true);
  assert.equal(detail.quality, 0.95);
  assert.equal(detail.maxDimension, 2048);
  assert.equal(detail.originalSize, 3_000_000);
});

test("tryCompressPhotoDetailed reports the winning attempt", async () => {
  const out = await tryCompressPhotoDetailed(bigPng(), fakeEnv([900_000, 650_000]));
  assert.ok(out);
  assert.equal(out.quality, 0.95);
  assert.equal(out.maxDimension, 2048);
  assert.equal(out.mime, "image/webp");
});

test("a very detailed photo keeps shrinking until it fits instead of being rejected", async () => {
  const sizes = [2_000_000, 1_800_000, 1_600_000, 1_400_000, 1_200_000, 1_000_000, 900_000, 800_000, 650_000];
  const out = await tryCompressPhoto(bigPng(), fakeEnv(sizes));
  assert.ok(out);
  assert.ok(out.size <= MAX_LISTING_PHOTO_BYTES);
  assert.equal(out.size, 650_000);
});

test("preparePhotoFileDetailed flags a HEIC no browser here can decode as unconvertible, file untouched", async () => {
  const env: PhotoCompressorEnv = {
    decode: async () => null,
    render: async () => new Blob([new Uint8Array(10)]),
  };
  const heic = bigHeic();
  const { file, detail } = await preparePhotoFileDetailed(heic, env);
  assert.equal(file, heic);
  assert.equal(detail.outcome, "unconvertible");
  assert.equal(detail.convertedFromHeic, true);
});

test("formatPhotoFeedback names the conversion, the quality, and the before/after sizes", () => {
  const detail: PhotoPrepareDetail = {
    outcome: "compressed",
    originalSize: 1_800_000,
    outputSize: 420_000,
    outputType: "image/webp",
    convertedFromHeic: true,
    quality: 0.95,
    maxDimension: 2048,
  };
  assert.equal(formatPhotoFeedback(detail), "iPhone photo converted to WebP · high quality · 1.8 MB → 420 KB");
  assert.equal(formatPhotoFeedback({ ...detail, convertedFromHeic: false, quality: 0.7 }), "Photo converted to WebP · good quality · 1.8 MB → 420 KB");
  assert.equal(formatPhotoFeedback({ ...detail, quality: 0.4 }), "iPhone photo converted to WebP · compressed to fit · 1.8 MB → 420 KB");
  assert.equal(formatPhotoFeedback({ ...detail, outcome: "already-fit" }), null);
  assert.equal(formatBytes(420_000), "420 KB");
  assert.equal(formatBytes(1_800_000), "1.8 MB");
});
