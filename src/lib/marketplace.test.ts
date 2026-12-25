import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { asPhotoUrls, hasOwnPhoto, isImportedPhoto, mergePhotos } from "./marketplace";

describe("asPhotoUrls", () => {
  it("keeps Blob uploads, PSA slab photos, and imported eBay/Reddit/Imgur photos; rejects any other host", () => {
    assert.deepEqual(asPhotoUrls(["https://public.blob.vercel-storage.com/listings/a.jpg"]), [
      "https://public.blob.vercel-storage.com/listings/a.jpg",
    ]);
    assert.deepEqual(asPhotoUrls(["https://images.psacard.com/slab.jpg"]), ["https://images.psacard.com/slab.jpg"]);
    assert.deepEqual(asPhotoUrls(["https://i.ebayimg.com/images/g/abc/s-l1600.jpg"]), ["https://i.ebayimg.com/images/g/abc/s-l1600.jpg"]);
    assert.deepEqual(asPhotoUrls(["https://i.redd.it/photo1.jpg", "https://i.imgur.com/photo1.jpg"]), [
      "https://i.redd.it/photo1.jpg",
      "https://i.imgur.com/photo1.jpg",
    ]);
    assert.deepEqual(asPhotoUrls(["https://cdn.discordapp.com/attachments/1/2/photo.jpg", "https://media.discordapp.net/attachments/1/2/photo.png"]), [
      "https://cdn.discordapp.com/attachments/1/2/photo.jpg",
      "https://media.discordapp.net/attachments/1/2/photo.png",
    ]);
    assert.equal(asPhotoUrls(["https://evil.example.com/photo.jpg"]), null);
    assert.equal(asPhotoUrls(["https://images.pokemontcg.io/xy8/153.png"]), null);
    assert.equal(asPhotoUrls(["http://public.blob.vercel-storage.com/listings/a.jpg"]), null);
    assert.equal(asPhotoUrls(["https://public.blob.vercel-storage.com"]), null);
    assert.equal(asPhotoUrls([]), null);
    assert.equal(asPhotoUrls("https://public.blob.vercel-storage.com/listings/a.jpg"), null);
  });
});

describe("hasOwnPhoto", () => {
  it("counts uploads and slab photos as the seller's own, Reddit/Imgur/eBay/Discord photos as imported", () => {
    assert.equal(hasOwnPhoto(["https://public.blob.vercel-storage.com/listings/a.jpg"]), true);
    assert.equal(hasOwnPhoto(["https://images.psacard.com/slab.jpg"]), true);
    assert.equal(hasOwnPhoto(["https://i.redd.it/photo1.jpg"]), false);
    assert.equal(hasOwnPhoto(["https://preview.redd.it/photo1.jpg"]), false);
    assert.equal(hasOwnPhoto(["https://i.imgur.com/photo1.jpg"]), false);
    assert.equal(hasOwnPhoto(["https://i.ebayimg.com/images/g/abc/s-l1600.jpg"]), false);
    assert.equal(hasOwnPhoto(["https://cdn.discordapp.com/attachments/1/2/photo.jpg"]), false);
    assert.equal(hasOwnPhoto(["https://media.discordapp.net/attachments/1/2/photo.png"]), false);
    assert.equal(hasOwnPhoto([]), false);
    assert.equal(hasOwnPhoto(null), false);
    assert.equal(hasOwnPhoto(["https://i.redd.it/photo1.jpg", "https://public.blob.vercel-storage.com/listings/a.jpg"]), true);
  });
});

describe("mergePhotos", () => {
  it("puts the seller's uploads first, then slab photos, deduped and capped at 6", () => {
    const upload = "https://public.blob.vercel-storage.com/listings/a.jpg";
    const slab = "https://images.psacard.com/slab.jpg";
    assert.deepEqual(mergePhotos([upload], [slab]), [upload, slab]);
    assert.deepEqual(mergePhotos([upload], [upload, slab]), [upload, slab]);
    assert.deepEqual(mergePhotos([], [slab]), [slab]);
    assert.deepEqual(mergePhotos([], []), []);
    // Past the cap the seller's uploads win and the inherited photos are cut.
    const uploads = ["a", "b", "c", "d", "e"].map((n) => `https://public.blob.vercel-storage.com/listings/${n}.jpg`);
    const inherited = ["f", "g"].map((n) => `https://images.psacard.com/${n}.jpg`);
    assert.deepEqual(mergePhotos(uploads, inherited), [...uploads, inherited[0]]);
  });
});

describe("isImportedPhoto", () => {
  it("spots Reddit, Imgur, eBay, and Discord hosts", () => {
    assert.equal(isImportedPhoto("https://i.redd.it/photo1.jpg"), true);
    assert.equal(isImportedPhoto("https://i.imgur.com/photo1.jpg"), true);
    assert.equal(isImportedPhoto("https://i.ebayimg.com/images/g/abc/s-l1600.jpg"), true);
    assert.equal(isImportedPhoto("https://cdn.discordapp.com/attachments/1/2/photo.jpg"), true);
    assert.equal(isImportedPhoto("https://media.discordapp.net/attachments/1/2/photo.png"), true);
    assert.equal(isImportedPhoto("https://public.blob.vercel-storage.com/listings/a.jpg"), false);
  });
});

describe("listingSourceGroup", () => {
  it("maps the repo's source values into the §21 vocabulary without renaming them", async () => {
    const { listingSourceGroup, isListingOrigin } = await import("./marketplace");
    assert.equal(listingSourceGroup("charsi"), "web");
    assert.equal(listingSourceGroup("discord"), "discord");
    assert.equal(listingSourceGroup("ebay"), "external_import");
    assert.equal(listingSourceGroup("reddit"), "external_import");
    assert.equal(listingSourceGroup("external_import"), "external_import");
    assert.equal(isListingOrigin("auto"), true);
    assert.equal(isListingOrigin("manual"), true);
    assert.equal(isListingOrigin("charsi"), false);
  });
});

describe("asMessage", () => {
  it("an empty note is fine — the offer note is optional (Dec 25: a $5 offer with no note was rejected and blamed on the amount)", async () => {
    const { asMessage } = await import("./marketplace");
    assert.equal(asMessage(""), "");
    assert.equal(asMessage("   "), "");
    assert.equal(asMessage("hello"), "hello");
    assert.equal(asMessage("  hello  "), "hello");
  });

  it("still rejects a note over 1,000 characters and a non-string", async () => {
    const { asMessage } = await import("./marketplace");
    assert.equal(asMessage("x".repeat(1000)), "x".repeat(1000));
    assert.equal(asMessage("x".repeat(1001)), null);
    assert.equal(asMessage(5), null);
    assert.equal(asMessage(null), null);
  });
});
