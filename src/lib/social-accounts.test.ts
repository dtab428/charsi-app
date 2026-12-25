import assert from "node:assert/strict";
import { test } from "node:test";
import {
  claimCodeInText,
  generateClaimCode,
  isAdminUserId,
  normalizeHandle,
  parseSocialUrl,
  providerFromUrl,
  SOCIAL_PROVIDERS,
} from "./social-accounts";

test("normalizeHandle strips @, u/ and profile URLs, lowercases", () => {
  assert.equal(normalizeHandle("reddit", "u/Some_User-1"), "some_user-1");
  assert.equal(normalizeHandle("x", "@Vexius"), "vexius");
  assert.equal(normalizeHandle("instagram", "https://www.instagram.com/some.one/"), "some.one");
  assert.equal(normalizeHandle("ebay", "Seller-Name_1"), "seller-name_1");
  assert.equal(normalizeHandle("facebook", "https://facebook.com/some.name"), "some.name");
});

test("normalizeHandle rejects junk for each provider", () => {
  assert.equal(normalizeHandle("reddit", "ab"), null); // too short
  assert.equal(normalizeHandle("reddit", "a b"), null); // space
  assert.equal(normalizeHandle("x", "thishandleistoolong123"), null); // >15
  assert.equal(normalizeHandle("instagram", ".leadingdot"), null);
  assert.equal(normalizeHandle("ebay", "abc"), null); // too short
  assert.equal(normalizeHandle("facebook", "ab"), null);
  assert.equal(normalizeHandle("reddit", "not a url at all"), null);
});

test("providerFromUrl + parseSocialUrl identify post links", () => {
  assert.equal(providerFromUrl("https://x.com/someone/status/1234567890123456789"), "x");
  assert.equal(providerFromUrl("https://www.reddit.com/r/pkmntcgtrades/comments/abc123/title/"), "reddit");
  assert.equal(providerFromUrl("https://www.ebay.com/itm/123456789012"), "ebay");
  assert.equal(providerFromUrl("https://charsi-app.vercel.app/listings/1"), null);
  assert.deepEqual(parseSocialUrl("https://x.com/someone/status/1234567890123456789"), {
    provider: "x",
    postId: "1234567890123456789",
  });
  assert.deepEqual(parseSocialUrl("https://www.instagram.com/p/ABCdef123/"), {
    provider: "instagram",
    postId: "ABCdef123",
  });
  assert.deepEqual(parseSocialUrl("https://www.reddit.com/r/pkmntcgtrades/comments/abc123/title/"), {
    provider: "reddit",
    postId: "abc123",
  });
  assert.deepEqual(parseSocialUrl("https://www.ebay.com/itm/123456789012"), {
    provider: "ebay",
    postId: "123456789012",
  });
  assert.equal(parseSocialUrl("https://x.com/someone"), null);
  assert.equal(parseSocialUrl("not a url"), null);
});

test("generateClaimCode is CHARSI- + 6 unambiguous chars", () => {
  const code = generateClaimCode(() => 0.5);
  assert.match(code, /^CHARSI-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
  const seen = new Set(Array.from({ length: 20 }, () => generateClaimCode()));
  assert.ok(seen.size > 1, "codes vary");
});

test("claimCodeInText is case-insensitive, empty-safe", () => {
  assert.equal(claimCodeInText("CHARSI-ABC123", "my bio: charsi-abc123 here"), true);
  assert.equal(claimCodeInText("CHARSI-ABC123", "nothing here"), false);
  assert.equal(claimCodeInText("CHARSI-ABC123", null), false);
  assert.equal(claimCodeInText("", "CHARSI-ABC123"), false);
});

test("isAdminUserId reads ADMIN_DISCORD_USER_ID only", () => {
  const prev = process.env.ADMIN_DISCORD_USER_ID;
  process.env.ADMIN_DISCORD_USER_ID = "148966559056920577";
  assert.equal(isAdminUserId("148966559056920577"), true);
  assert.equal(isAdminUserId("123"), false);
  assert.equal(isAdminUserId(null), false);
  assert.equal(isAdminUserId(undefined), false);
  if (prev === undefined) delete process.env.ADMIN_DISCORD_USER_ID;
  else process.env.ADMIN_DISCORD_USER_ID = prev;
  assert.equal(isAdminUserId("148966559056920577"), false);
});

test("provider registry covers the five §36 sources, no tokens stored", () => {
  assert.deepEqual(
    SOCIAL_PROVIDERS.map((p) => p.id),
    ["reddit", "instagram", "x", "facebook", "ebay"],
  );
  for (const provider of SOCIAL_PROVIDERS) {
    assert.ok(provider.verifyNote.length > 0, `${provider.id} explains verification`);
  }
});
