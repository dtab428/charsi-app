import test from "node:test";
import assert from "node:assert/strict";
import { deliverProductPurchase, deliveryFromDetails, type ProductDelivery } from "./product-delivery";
import type { ProductDetails } from "./product-types";

const DOWNLOAD: ProductDetails = { downloadUrl: "https://example.com/guide.pdf", fileName: "guide.pdf" };
const KEY: ProductDetails = { licenseKey: "TEST-KEY-0001" };

test("deliveryFromDetails: file for downloads, key for keys, nothing for the rest", () => {
  assert.deepEqual(deliveryFromDetails("digital_download", DOWNLOAD), { deliveryUrl: "https://example.com/guide.pdf", deliveryKey: null });
  assert.deepEqual(deliveryFromDetails("license_key", KEY), { deliveryUrl: null, deliveryKey: "TEST-KEY-0001" });
  assert.equal(deliveryFromDetails("card", null), null);
  assert.equal(deliveryFromDetails("physical_item", null), null);
  assert.equal(deliveryFromDetails("service", { serviceIncludes: "One hour of help." }), null);
  // Missing the field the type needs means do not deliver — never a broken link or an empty key.
  assert.equal(deliveryFromDetails("digital_download", {}), null);
  assert.equal(deliveryFromDetails("license_key", {}), null);
  assert.equal(deliveryFromDetails("digital_download", null), null);
});

test("deliverProductPurchase: a paid download order gets its file, once", async () => {
  const recorded: ProductDelivery[] = [];
  const delivered = await deliverProductPurchase(
    { id: "order-1", status: "paid" },
    { id: "listing-1", productType: "digital_download", productDetails: DOWNLOAD },
    {
      readDelivery: async () => null,
      record: async (input) => {
        const row: ProductDelivery = { orderId: input.orderId, listingId: input.listingId, productType: input.productType, deliveryUrl: input.deliveryUrl, deliveryKey: input.deliveryKey, deliveredAt: "2026-12-22T00:00:00.000Z" };
        recorded.push(row);
        return row;
      },
    },
  );
  assert.equal(delivered?.deliveryUrl, "https://example.com/guide.pdf");
  assert.equal(delivered?.deliveryKey, null);
  assert.equal(recorded.length, 1);
});

test("deliverProductPurchase: a paid license-key order gets its key", async () => {
  const delivered = await deliverProductPurchase(
    { id: "order-2", status: "paid" },
    { id: "listing-2", productType: "license_key", productDetails: KEY },
    {
      readDelivery: async () => null,
      record: async (input) => ({
        orderId: input.orderId,
        listingId: input.listingId,
        productType: input.productType,
        deliveryUrl: input.deliveryUrl,
        deliveryKey: input.deliveryKey,
        deliveredAt: "2026-12-22T00:00:00.000Z",
      }),
    },
  );
  assert.equal(delivered?.deliveryKey, "TEST-KEY-0001");
  assert.equal(delivered?.deliveryUrl, null);
});

test("deliverProductPurchase: NOTHING delivers before payment confirms", async () => {
  let recorded = 0;
  for (const status of ["unpaid", "cancelled", "refunded", "disputed"]) {
    const delivered = await deliverProductPurchase(
      { id: "order-3", status },
      { id: "listing-3", productType: "digital_download", productDetails: DOWNLOAD },
      {
        readDelivery: async () => null,
        record: async (input) => {
          recorded += 1;
          return { orderId: input.orderId, listingId: input.listingId, productType: input.productType, deliveryUrl: input.deliveryUrl, deliveryKey: input.deliveryKey, deliveredAt: "2026-12-22T00:00:00.000Z" };
        },
      },
    );
    assert.equal(delivered, null, `status ${status} must not deliver`);
  }
  assert.equal(recorded, 0);
});

test("deliverProductPurchase: cards, physical items and services never get a delivery row", async () => {
  let recorded = 0;
  for (const productType of ["card", "physical_item", "service"] as const) {
    const delivered = await deliverProductPurchase(
      { id: "order-4", status: "paid" },
      { id: "listing-4", productType, productDetails: KEY },
      {
        readDelivery: async () => null,
        record: async (input) => {
          recorded += 1;
          return { orderId: input.orderId, listingId: input.listingId, productType: "license_key", deliveryUrl: input.deliveryUrl, deliveryKey: input.deliveryKey, deliveredAt: "2026-12-22T00:00:00.000Z" };
        },
      },
    );
    assert.equal(delivered, null, `${productType} must not deliver`);
  }
  assert.equal(recorded, 0);
});

test("deliverProductPurchase: an already-recorded delivery is returned, never re-recorded", async () => {
  const existing: ProductDelivery = {
    orderId: "order-5",
    listingId: "listing-5",
    productType: "license_key",
    deliveryUrl: null,
    deliveryKey: "TEST-KEY-0001",
    deliveredAt: "2026-12-22T00:00:00.000Z",
  };
  let recorded = 0;
  const delivered = await deliverProductPurchase(
    { id: "order-5", status: "paid" },
    { id: "listing-5", productType: "license_key", productDetails: KEY },
    {
      readDelivery: async () => existing,
      record: async () => {
        recorded += 1;
        return null;
      },
    },
  );
  assert.deepEqual(delivered, existing);
  assert.equal(recorded, 0);
});

test("deliverProductPurchase: details are read from the store when the listing does not carry them", async () => {
  let read = 0;
  const delivered = await deliverProductPurchase(
    { id: "order-6", status: "paid" },
    { id: "listing-6", productType: "digital_download" },
    {
      readDetails: async (listingId) => {
        read += 1;
        assert.equal(listingId, "listing-6");
        return DOWNLOAD;
      },
      readDelivery: async () => null,
      record: async (input) => ({
        orderId: input.orderId,
        listingId: input.listingId,
        productType: input.productType,
        deliveryUrl: input.deliveryUrl,
        deliveryKey: input.deliveryKey,
        deliveredAt: "2026-12-22T00:00:00.000Z",
      }),
    },
  );
  assert.equal(read, 1);
  assert.equal(delivered?.deliveryUrl, "https://example.com/guide.pdf");
});

test("deliverProductPurchase: a paid order whose stored details are missing delivers nothing", async () => {
  let recorded = 0;
  const delivered = await deliverProductPurchase(
    { id: "order-7", status: "paid" },
    { id: "listing-7", productType: "license_key", productDetails: {} },
    {
      readDelivery: async () => null,
      record: async () => {
        recorded += 1;
        return null;
      },
    },
  );
  assert.equal(delivered, null);
  assert.equal(recorded, 0);
});

test("deliverProductPurchase: a failing store never throws — the webhook must not fail on delivery", async () => {
  const delivered = await deliverProductPurchase(
    { id: "order-8", status: "paid" },
    { id: "listing-8", productType: "digital_download", productDetails: DOWNLOAD },
    {
      readDelivery: async () => {
        throw new Error("db down");
      },
    },
  );
  assert.equal(delivered, null);
});
