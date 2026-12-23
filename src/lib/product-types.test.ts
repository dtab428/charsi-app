import test from "node:test";
import assert from "node:assert/strict";
import {
  displayTitleForListing,
  fulfillmentForProductType,
  isProductType,
  parseProductDetails,
  parseProductType,
  productTypeLabel,
  asProductTitle,
  PRODUCT_TYPES,
} from "./product-types";

test("product types: the five types, card first and default", () => {
  assert.deepEqual([...PRODUCT_TYPES], ["card", "digital_download", "license_key", "physical_item", "service"]);
  assert.equal(isProductType("card"), true);
  assert.equal(isProductType("digital_download"), true);
  assert.equal(isProductType("role"), false);
  assert.equal(isProductType(""), false);
  assert.equal(isProductType(undefined), false);
  assert.equal(parseProductType("service"), "service");
  assert.equal(parseProductType("nope"), null);
  assert.equal(productTypeLabel("digital_download"), "Digital download");
  assert.equal(productTypeLabel("license_key"), "License key");
  assert.equal(productTypeLabel("physical_item"), "Physical item");
  assert.equal(productTypeLabel("service"), "Service");
});

test("product title: 1–120 characters, trimmed", () => {
  assert.equal(asProductTitle("  A guide to deck building  "), "A guide to deck building");
  assert.equal(asProductTitle(""), null);
  assert.equal(asProductTitle("   "), null);
  assert.equal(asProductTitle("x".repeat(121)), null);
  assert.equal(asProductTitle("x".repeat(120)), "x".repeat(120));
  assert.equal(asProductTitle(42), null);
});

test("digital download details: needs a real https link, file name optional", () => {
  const ok = parseProductDetails("digital_download", { downloadUrl: "https://example.com/guide.pdf", fileName: "guide.pdf" });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.details, { downloadUrl: "https://example.com/guide.pdf", fileName: "guide.pdf" });
  const noFileName = parseProductDetails("digital_download", { downloadUrl: "https://example.com/guide.pdf" });
  assert.equal(noFileName.ok, true);
  assert.equal(parseProductDetails("digital_download", { downloadUrl: "http://example.com/guide.pdf" }).ok, false);
  assert.equal(parseProductDetails("digital_download", { downloadUrl: "not a url" }).ok, false);
  assert.equal(parseProductDetails("digital_download", {}).ok, false);
  assert.equal(parseProductDetails("digital_download", null).ok, false);
});

test("license key details: 4–128 characters, kept as one field", () => {
  const ok = parseProductDetails("license_key", { licenseKey: "TEST-KEY-0001" });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.details, { licenseKey: "TEST-KEY-0001" });
  assert.equal(parseProductDetails("license_key", { licenseKey: "abc" }).ok, false);
  assert.equal(parseProductDetails("license_key", { licenseKey: "x".repeat(129) }).ok, false);
  assert.equal(parseProductDetails("license_key", {}).ok, false);
});

test("physical item details: shipping notes optional, service must say what the buyer gets", () => {
  assert.deepEqual(parseProductDetails("physical_item", {}), { ok: true, details: {} });
  const withNotes = parseProductDetails("physical_item", { shippingNotes: "Ships in a bubble mailer." });
  assert.equal(withNotes.ok, true);
  if (withNotes.ok) assert.deepEqual(withNotes.details, { shippingNotes: "Ships in a bubble mailer." });
  assert.equal(parseProductDetails("service", {}).ok, false);
  assert.equal(parseProductDetails("service", { serviceIncludes: "  " }).ok, false);
  const service = parseProductDetails("service", { serviceIncludes: "One hour of deck-building help over Discord." });
  assert.equal(service.ok, true);
  if (service.ok) assert.deepEqual(service.details, { serviceIncludes: "One hour of deck-building help over Discord." });
  // Cards carry no product details — anything handed in is dropped.
  assert.deepEqual(parseProductDetails("card", { licenseKey: "TEST-KEY-0001" }), { ok: true, details: {} });
});

test("fulfillment: file/key deliver on payment, physical ships, service has no shipping", () => {
  assert.deepEqual(fulfillmentForProductType("card"), { needsShipping: true, deliversOnPayment: null, buyerLine: "Ships to you." });
  const download = fulfillmentForProductType("digital_download");
  assert.equal(download.needsShipping, false);
  assert.equal(download.deliversOnPayment, "file");
  assert.match(download.buyerLine, /payment confirms/);
  const key = fulfillmentForProductType("license_key");
  assert.equal(key.needsShipping, false);
  assert.equal(key.deliversOnPayment, "key");
  const physical = fulfillmentForProductType("physical_item");
  assert.equal(physical.needsShipping, true);
  assert.equal(physical.deliversOnPayment, null);
  const service = fulfillmentForProductType("service", { serviceIncludes: "One hour of help." });
  assert.equal(service.needsShipping, false);
  assert.equal(service.deliversOnPayment, null);
  assert.match(service.buyerLine, /One hour of help/);
  assert.match(service.buyerLine, /no shipping/i);
});

test("display title: card name for cards, seller title for anything else", () => {
  assert.equal(displayTitleForListing({ productType: "card", title: null, cardName: "Karen's Umbreon" }), "Karen's Umbreon");
  assert.equal(displayTitleForListing({ productType: "digital_download", title: "Deck guide PDF", cardName: null }), "Deck guide PDF");
  assert.equal(displayTitleForListing({ productType: "service", title: null, cardName: null }), "Item");
  assert.equal(displayTitleForListing({ productType: "physical_item", title: "Booster box sleeve", cardName: null }), "Booster box sleeve");
});
