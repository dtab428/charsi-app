import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasOwnPhoto, isImportedPhoto } from "./marketplace";

describe("hasOwnPhoto", () => {
  it("counts uploads and slab photos as the seller's own, Reddit/Imgur/eBay photos as imported", () => {
    assert.equal(hasOwnPhoto(["https://public.blob.vercel-storage.com/listings/a.jpg"]), true);
    assert.equal(hasOwnPhoto(["https://images.psacard.com/slab.jpg"]), true);
    assert.equal(hasOwnPhoto(["https://i.redd.it/photo1.jpg"]), false);
    assert.equal(hasOwnPhoto(["https://preview.redd.it/photo1.jpg"]), false);
    assert.equal(hasOwnPhoto(["https://i.imgur.com/photo1.jpg"]), false);
    assert.equal(hasOwnPhoto(["https://i.ebayimg.com/images/g/abc/s-l1600.jpg"]), false);
    assert.equal(hasOwnPhoto([]), false);
    assert.equal(hasOwnPhoto(null), false);
    assert.equal(hasOwnPhoto(["https://i.redd.it/photo1.jpg", "https://public.blob.vercel-storage.com/listings/a.jpg"]), true);
  });
});

describe("isImportedPhoto", () => {
  it("spots Reddit, Imgur, and eBay hosts", () => {
    assert.equal(isImportedPhoto("https://i.redd.it/photo1.jpg"), true);
    assert.equal(isImportedPhoto("https://i.imgur.com/photo1.jpg"), true);
    assert.equal(isImportedPhoto("https://i.ebayimg.com/images/g/abc/s-l1600.jpg"), true);
    assert.equal(isImportedPhoto("https://public.blob.vercel-storage.com/listings/a.jpg"), false);
  });
});
