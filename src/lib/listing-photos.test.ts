import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isListingPhotoFile, LISTING_PHOTO_INPUT_ACCEPT, movePhoto, photoExtension, photoListError, remainingPhotoSlots, UNCONVERTIBLE_PHOTO_ERROR } from "./listing-photos";

describe("photoExtension", () => {
  it("sniffs JPEG, PNG, and WebP off the first bytes and rejects anything else", () => {
    assert.equal(photoExtension(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "jpg");
    assert.equal(photoExtension(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "png");
    assert.equal(photoExtension(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])), "webp");
    // GIF, a truncated PNG, and an empty file are not listing photos.
    assert.equal(photoExtension(new Uint8Array([0x47, 0x49, 0x46, 0x38])), null);
    assert.equal(photoExtension(new Uint8Array([0x89, 0x50, 0x4e])), null);
    assert.equal(photoExtension(new Uint8Array([])), null);
    // A RIFF file that is not WebP is not a listing photo either.
    assert.equal(photoExtension(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x41, 0x56, 0x49, 0x20])), null);
  });
});

describe("isListingPhotoFile", () => {
  it("accepts JPEG, PNG, and WebP up to 700 KB and rejects the rest", () => {
    assert.equal(isListingPhotoFile({ size: 100_000, type: "image/jpeg" }), true);
    assert.equal(isListingPhotoFile({ size: 700_000, type: "image/png" }), true);
    assert.equal(isListingPhotoFile({ size: 700_000, type: "image/webp" }), true);
    assert.equal(isListingPhotoFile({ size: 700_001, type: "image/jpeg" }), false);
    assert.equal(isListingPhotoFile({ size: 0, type: "image/jpeg" }), false);
    assert.equal(isListingPhotoFile({ size: 100_000, type: "image/gif" }), false);
    assert.equal(isListingPhotoFile({ size: 100_000, type: "image/heic" }), false);
    assert.equal(isListingPhotoFile({ size: 100_000, type: "" }), false);
  });
});

describe("photoListError", () => {
  it("is null for a good set and names the limit when any file is bad", () => {
    assert.equal(photoListError([]), null);
    assert.equal(photoListError([{ size: 100_000, type: "image/jpeg" }]), null);
    assert.equal(
      photoListError([
        { size: 100_000, type: "image/jpeg" },
        { size: 800_000, type: "image/jpeg" },
      ]),
      "Each photo must be a JPEG, PNG, or WebP under 700 KB.",
    );
    assert.equal(photoListError([{ size: 100_000, type: "image/gif" }]), "Each photo must be a JPEG, PNG, or WebP under 700 KB.");
  });
});

describe("remainingPhotoSlots", () => {
  it("counts down from 6 and never goes below 0", () => {
    assert.equal(remainingPhotoSlots(0), 6);
    assert.equal(remainingPhotoSlots(4), 2);
    assert.equal(remainingPhotoSlots(6), 0);
    assert.equal(remainingPhotoSlots(9), 0);
  });
});

describe("movePhoto — drag handle and ‹ › buttons reorder the same way", () => {
  it("moves a photo left and right, keeps every photo, never mutates", () => {
    const photos = ["a.jpg", "b.jpg", "c.jpg", "d.jpg"];
    assert.deepEqual(movePhoto(photos, 0, 2), ["b.jpg", "c.jpg", "a.jpg", "d.jpg"]);
    assert.deepEqual(movePhoto(photos, 3, 0), ["d.jpg", "a.jpg", "b.jpg", "c.jpg"]);
    assert.deepEqual(movePhoto(photos, 1, 2), ["a.jpg", "c.jpg", "b.jpg", "d.jpg"]);
    assert.deepEqual(photos, ["a.jpg", "b.jpg", "c.jpg", "d.jpg"]);
  });

  it("a no-op move, an end move, and out-of-range indexes leave the order alone", () => {
    const photos = ["a.jpg", "b.jpg"];
    assert.deepEqual(movePhoto(photos, 0, 0), ["a.jpg", "b.jpg"]);
    assert.deepEqual(movePhoto(photos, 0, -1), ["a.jpg", "b.jpg"]);
    assert.deepEqual(movePhoto(photos, 0, 2), ["a.jpg", "b.jpg"]);
    assert.deepEqual(movePhoto(photos, 5, 0), ["a.jpg", "b.jpg"]);
    assert.deepEqual(movePhoto(photos, -1, 0), ["a.jpg", "b.jpg"]);
    assert.deepEqual(movePhoto(["only.jpg"], 0, 0), ["only.jpg"]);
    assert.deepEqual(movePhoto([], 0, 0), []);
  });

  it("moves the photo object, not the index — per-photo state keyed by the object follows it", () => {
    const first = { id: "1", status: "uploading" };
    const second = { id: "2", status: "failed" };
    const moved = movePhoto([first, second], 0, 1);
    assert.equal(moved[1], first);
    assert.equal(moved[1]?.status, "uploading");
    assert.equal(moved[0], second);
  });
});

describe("LISTING_PHOTO_INPUT_ACCEPT", () => {
  it("lets iPhone HEIC/HEIF into the picker — the compressor converts them, the stored types stay JPEG/PNG/WebP", () => {
    assert.ok(LISTING_PHOTO_INPUT_ACCEPT.includes("image/heic"));
    assert.ok(LISTING_PHOTO_INPUT_ACCEPT.includes("image/heif"));
    assert.ok(LISTING_PHOTO_INPUT_ACCEPT.includes("image/jpeg"));
    // A raw HEIC is still not a valid stored photo until converted.
    assert.equal(isListingPhotoFile({ size: 100_000, type: "image/heic" }), false);
  });

  it("the unconvertible message never blames the 700 KB cap", () => {
    assert.ok(UNCONVERTIBLE_PHOTO_ERROR.length > 0);
    assert.ok(!UNCONVERTIBLE_PHOTO_ERROR.includes("700 KB"));
  });
});
