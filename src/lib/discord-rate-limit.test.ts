import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clearDiscordRateLimits, discordLimited, DISCORD_USER_LIMIT, DISCORD_USER_WINDOW_MS } from "./discord-rate-limit";

// Slice 5: per-user rate limits for Discord commands. The clock is
// injectable so the window can move without waiting.

describe("discordLimited", () => {
  it("allows up to the limit, then blocks, per user per command", () => {
    clearDiscordRateLimits();
    const now = 1_000_000;
    for (let i = 0; i < DISCORD_USER_LIMIT; i += 1) {
      assert.equal(discordLimited("user-1", "watch", now), false);
    }
    assert.equal(discordLimited("user-1", "watch", now), true);
    // Another user and another command are unaffected.
    assert.equal(discordLimited("user-2", "watch", now), false);
    assert.equal(discordLimited("user-1", "favorite", now), false);
  });

  it("frees the budget once the window passes", () => {
    clearDiscordRateLimits();
    const now = 1_000_000;
    for (let i = 0; i < DISCORD_USER_LIMIT; i += 1) {
      discordLimited("user-1", "alerts", now);
    }
    assert.equal(discordLimited("user-1", "alerts", now), true);
    assert.equal(discordLimited("user-1", "alerts", now + DISCORD_USER_WINDOW_MS), false);
  });
});
