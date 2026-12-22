import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSaleRemovalComponents,
  buildSaleRemovalEmbed,
  decodeSaleRemovalButtonId,
  encodeSaleRemovalButtonId,
  saleRemovalButtonIsYours,
} from "./discord-interactions";

// Sale-removal yes/no buttons (slice 8): the button only ever moves
// the seller's own collection entry, and carries the entry id + the
// quantity it had when the prompt was sent, so a second answer cannot
// decrement the same sale twice.

const LISTING_ID = "00000000-0000-4000-8000-000000000001";
const SELLER_ID = "111111111111111111";
const ENTRY_ID = "entry-1";

describe("sale removal buttons", () => {
  it("round-trips the yes button", () => {
    const customId = encodeSaleRemovalButtonId("y", LISTING_ID, SELLER_ID, ENTRY_ID, 2);
    assert.deepEqual(decodeSaleRemovalButtonId(customId), {
      answer: "y",
      listingId: LISTING_ID,
      sellerId: SELLER_ID,
      entryId: ENTRY_ID,
      quantityAtPrompt: 2,
    });
  });

  it("round-trips the no button", () => {
    const customId = encodeSaleRemovalButtonId("n", LISTING_ID, SELLER_ID, ENTRY_ID, 1);
    assert.equal(decodeSaleRemovalButtonId(customId)?.answer, "n");
  });

  it("rejects foreign ids and malformed quantities", () => {
    assert.equal(decodeSaleRemovalButtonId("sale:y:not-a-uuid:111111111111111111:entry-1:2"), null);
    assert.equal(decodeSaleRemovalButtonId("sale:y:00000000-0000-4000-8000-000000000001:111111111111111111:entry-1:not-a-number"), null);
    assert.equal(decodeSaleRemovalButtonId("f:karens-umbreon:-:111111111111111111"), null);
    assert.equal(decodeSaleRemovalButtonId(""), null);
  });

  it("only the seller owns the button", () => {
    const decoded = decodeSaleRemovalButtonId(encodeSaleRemovalButtonId("y", LISTING_ID, SELLER_ID, ENTRY_ID, 2));
    assert.equal(decoded && saleRemovalButtonIsYours(decoded, SELLER_ID), true);
    assert.equal(decoded && saleRemovalButtonIsYours(decoded, "222222222222222222"), false);
    assert.equal(decoded && saleRemovalButtonIsYours(decoded, null), false);
  });

  it("builds yes/no components under Discord's 100-character custom_id cap", () => {
    const components = buildSaleRemovalComponents(LISTING_ID, SELLER_ID, ENTRY_ID, 2) ?? [];
    const buttons = components[0]?.components ?? [];
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0]?.label, "Yes, take it out");
    assert.equal(buttons[1]?.label, "Keep it");
    for (const button of buttons) assert.ok((button.custom_id ?? "").length <= 100);
  });

  it("builds the prompt embed with the card label and listing link", () => {
    const embed = buildSaleRemovalEmbed("Karen's Umbreon PSA 8", "https://charsi-app.vercel.app/listings/abc");
    assert.match(embed.description ?? "", /Karen's Umbreon PSA 8/);
    assert.match(embed.description ?? "", /listings\/abc/);
    assert.match(embed.footer?.text ?? "", /Nothing is removed until you answer/);
  });
});
