import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { channelKindLabel } from "./channel-kind";

describe("channelKindLabel", () => {
  it("says what the channel is read for in plain words, and null for anything unknown", () => {
    assert.equal(channelKindLabel("both"), "Reads trade and sell posts");
    assert.equal(channelKindLabel("trade"), "Reads trade posts");
    assert.equal(channelKindLabel("sell"), "Reads sell posts");
    assert.equal(channelKindLabel("other"), null);
    assert.equal(channelKindLabel(null), null);
    assert.equal(channelKindLabel(undefined), null);
  });
});
