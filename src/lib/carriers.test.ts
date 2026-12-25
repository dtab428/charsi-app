import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  carrierTrackingUrl,
  configuredCarriers,
  detectCarrier,
  getTrackingStatus,
  trackingStatusLabel,
} from "./carriers";

// Carrier tracking layer: detection off the number's shape, public
// tracking links with no keys, and an honest "unknown" whenever no
// carrier API is configured. No test ever hits a live carrier API —
// with no keys set, getTrackingStatus answers from its own shape.

describe("detectCarrier", () => {
  it("reads UPS 1Z numbers", () => {
    assert.equal(detectCarrier("1Z999AA10123456784"), "ups");
  });

  it("reads USPS 22-digit and international numbers", () => {
    assert.equal(detectCarrier("9400111899562968765432"), "usps");
    assert.equal(detectCarrier("EC123456789US"), "usps");
  });

  it("reads FedEx 12-digit numbers", () => {
    assert.equal(detectCarrier("123456789012"), "fedex");
  });

  it("says unknown when unsure — never guesses a carrier", () => {
    assert.equal(detectCarrier(""), "unknown");
    assert.equal(detectCarrier(null), "unknown");
    assert.equal(detectCarrier("not-a-tracking-number"), "unknown");
    assert.equal(detectCarrier("12345"), "unknown");
  });
});

describe("carrierTrackingUrl", () => {
  it("builds the public tracking page per carrier, with no keys", () => {
    assert.equal(
      carrierTrackingUrl("usps", "9400111899562968765432"),
      "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899562968765432",
    );
    assert.equal(carrierTrackingUrl("ups", "1Z999AA10123456784"), "https://www.ups.com/track?tracknum=1Z999AA10123456784");
    assert.equal(carrierTrackingUrl("fedex", "123456789012"), "https://www.fedex.com/fedextrack/?trknbr=123456789012");
  });

  it("is null with no number or no known carrier", () => {
    assert.equal(carrierTrackingUrl("usps", null), null);
    assert.equal(carrierTrackingUrl("unknown", "9400111899562968765432"), null);
  });
});

describe("trackingStatusLabel", () => {
  it("says the status in plain words", () => {
    assert.equal(trackingStatusLabel("in_transit"), "In transit");
    assert.equal(trackingStatusLabel("out_for_delivery"), "Out for delivery");
    assert.equal(trackingStatusLabel("delivered"), "Delivered");
    assert.equal(trackingStatusLabel("exception"), "Delivery exception");
    assert.equal(trackingStatusLabel("unknown"), "Unknown");
  });
});

describe("getTrackingStatus without keys", () => {
  it("answers unknown with source none — never a guessed status", async () => {
    // Keys are never set in tests; if a local env leaks one in, drop it
    // for this check so the test proves the no-key path.
    const saved = {
      USPS_CLIENT_ID: process.env.USPS_CLIENT_ID,
      USPS_CLIENT_SECRET: process.env.USPS_CLIENT_SECRET,
      UPS_CLIENT_ID: process.env.UPS_CLIENT_ID,
      UPS_CLIENT_SECRET: process.env.UPS_CLIENT_SECRET,
      FEDEX_CLIENT_ID: process.env.FEDEX_CLIENT_ID,
      FEDEX_CLIENT_SECRET: process.env.FEDEX_CLIENT_SECRET,
    };
    delete process.env.USPS_CLIENT_ID;
    delete process.env.USPS_CLIENT_SECRET;
    delete process.env.UPS_CLIENT_ID;
    delete process.env.UPS_CLIENT_SECRET;
    delete process.env.FEDEX_CLIENT_ID;
    delete process.env.FEDEX_CLIENT_SECRET;
    try {
      assert.deepEqual(configuredCarriers(), []);
      const status = await getTrackingStatus("USPS", "9400111899562968765432");
      assert.equal(status.status, "unknown");
      assert.equal(status.source, "none");
      assert.equal(status.estimatedDelivery, null);
      assert.equal(status.trackingUrl, "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899562968765432");
      const noNumber = await getTrackingStatus(null, null);
      assert.equal(noNumber.status, "unknown");
      assert.equal(noNumber.trackingUrl, null);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
