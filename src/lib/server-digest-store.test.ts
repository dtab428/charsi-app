import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSearchPattern,
  discordMessageUrl,
  escapeLikeWord,
  snowflakeTime,
} from "./server-digest-store";

// Server digests (spec §27, slice 24) — pure helpers. No Postgres is
// ever touched: these run on values alone.

describe("snowflakeTime", () => {
  it("decodes a Discord snowflake to its creation time", () => {
    // 1584873131212800000 was created 2026-12-22T10:00:00.000Z.
    const time = snowflakeTime("1584873131212800000");
    assert.ok(time);
    assert.equal(time.toISOString(), "2026-12-22T10:00:00.000Z");
  });

  it("returns null for non-snowflakes", () => {
    assert.equal(snowflakeTime("not-a-snowflake"), null);
    assert.equal(snowflakeTime("123"), null);
    assert.equal(snowflakeTime(""), null);
  });
});

describe("discordMessageUrl", () => {
  it("links straight to the message in Discord", () => {
    assert.equal(
      discordMessageUrl("1169678288780804176", "1584680973507891260", "120000000000000001"),
      "https://discord.com/channels/1169678288780804176/1584680973507891260/120000000000000001",
    );
  });
});

describe("escapeLikeWord", () => {
  it("escapes LIKE wildcards so a search term is literal", () => {
    assert.equal(escapeLikeWord("100%_real\\"), "100\\%\\_real\\\\");
    assert.equal(escapeLikeWord("espeon"), "espeon");
  });
});

describe("buildSearchPattern", () => {
  it("ANDs the words, caps at six, and requires at least two characters", () => {
    const pattern = buildSearchPattern("Gold Star Espeon");
    assert.ok(pattern);
    assert.equal(pattern.words.length, 3);
    assert.equal(pattern.words[0], "Gold");
    assert.equal(pattern.words[2], "Espeon");
    assert.equal(pattern.pattern, "%Gold%%Star%%Espeon%");
    assert.equal(buildSearchPattern("a"), null);
    assert.equal(buildSearchPattern("  "), null);
    assert.equal(buildSearchPattern("one two three four five six seven eight")?.words.length, 6);
  });
});
