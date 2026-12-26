import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DISCORD_PROVENANCE_UNRESOLVED_TOOLTIP,
  discordProvenanceTooltipText,
  formatPostedAt,
  type DiscordProvenance,
} from "./discord-provenance";

// Noon UTC: Dec 24 in every timezone from UTC-12 to UTC+12, so the
// date part is stable wherever the suite runs; the clock part is
// matched by shape, not by value.
const NOON_UTC = "2026-12-24T12:00:00.000Z";

function provenance(overrides: Partial<DiscordProvenance> = {}): DiscordProvenance {
  return {
    messageUrl: "https://discord.com/channels/1/2/3",
    postedAtISO: NOON_UTC,
    channelName: "testtt",
    serverName: "Charsi",
    ...overrides,
  };
}

describe("formatPostedAt", () => {
  it("formats a valid ISO timestamp as a short date + time", () => {
    const formatted = formatPostedAt(NOON_UTC);
    assert.ok(formatted?.includes("Dec 24, 2026"), `expected a Dec 24, 2026 date, got ${formatted}`);
    assert.match(formatted ?? "", /\d{1,2}:\d{2} [AP]M/);
  });

  it("returns null for missing or unparseable input", () => {
    assert.equal(formatPostedAt(null), null);
    assert.equal(formatPostedAt(undefined), null);
    assert.equal(formatPostedAt(""), null);
    assert.equal(formatPostedAt("not-a-date"), null);
  });
});

describe("discordProvenanceTooltipText", () => {
  it("names the channel, server, and posted time when all resolve", () => {
    const text = discordProvenanceTooltipText(provenance());
    assert.ok(text.startsWith("Posted in #testtt on Charsi · Dec 24, 2026, "), text);
    assert.ok(text.endsWith(" — this listing was created automatically from that Discord message."), text);
  });

  it("omits the parts that did not resolve, never a raw id", () => {
    assert.equal(
      discordProvenanceTooltipText(provenance({ channelName: null, serverName: null })),
      "Posted " + formatPostedAt(NOON_UTC) + " — this listing was created automatically from that Discord message.",
    );
    assert.equal(
      discordProvenanceTooltipText(provenance({ postedAtISO: null })),
      "Posted in #testtt on Charsi — this listing was created automatically from that Discord message.",
    );
    assert.equal(
      discordProvenanceTooltipText(provenance({ channelName: null, serverName: null, postedAtISO: null })),
      "Posted — this listing was created automatically from that Discord message.",
    );
  });

  it("never shows a raw channel or guild id", () => {
    const text = discordProvenanceTooltipText(provenance());
    assert.ok(!text.includes("1169678288780804176"), "no guild id in the tooltip");
    assert.ok(!text.includes("1584680973507891260"), "no channel id in the tooltip");
  });
});

describe("DISCORD_PROVENANCE_UNRESOLVED_TOOLTIP", () => {
  it("says plainly the link was not recorded", () => {
    assert.equal(
      DISCORD_PROVENANCE_UNRESOLVED_TOOLTIP,
      "Imported from Discord — the original message link wasn't recorded for this listing.",
    );
  });
});
