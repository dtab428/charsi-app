import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { TEST_BYPASS_USER_ID, testBypassEnabled, testBypassUser } from "./session";

// The test-only login bypass (Dec 25, Dan): CHARSI_TEST_BYPASS lets a
// preview deployment treat the visitor as a fake test user so the
// signed-in Desk can be tested without Dan's Discord passkey. The
// gate must NEVER open on production — these tests pin that down
// from every angle, so a future edit that weakens the gate fails here
// first. Production ALWAYS requires a real Discord login.
describe("testBypassEnabled — the test-only login bypass gate", () => {
  const saved: Record<string, string | undefined> = {
    CHARSI_TEST_BYPASS: process.env.CHARSI_TEST_BYPASS,
    VERCEL_ENV: process.env.VERCEL_ENV,
    NODE_ENV: process.env.NODE_ENV,
  };
  // process.env.NODE_ENV is typed read-only; the gate reads it at call
  // time, so the tests set it through a plain record cast.
  const env = process.env as Record<string, string | undefined>;
  const setNodeEnv = (value: string) => {
    env.NODE_ENV = value;
  };
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("off by default: no flag, no bypass anywhere", () => {
    delete process.env.CHARSI_TEST_BYPASS;
    delete process.env.VERCEL_ENV;
    setNodeEnv("development");
    assert.equal(testBypassEnabled(), false);
    assert.equal(testBypassUser(), null);
  });

  test("on for a Vercel preview deployment with the flag set", () => {
    process.env.CHARSI_TEST_BYPASS = "1";
    process.env.VERCEL_ENV = "preview";
    setNodeEnv("production"); // Vercel previews run NODE_ENV=production
    assert.equal(testBypassEnabled(), true);
    const user = testBypassUser();
    assert.ok(user);
    assert.equal(user.id, TEST_BYPASS_USER_ID);
    assert.equal(user.provider, "discord");
  });

  test("on for local dev with the flag set", () => {
    process.env.CHARSI_TEST_BYPASS = "true";
    delete process.env.VERCEL_ENV;
    setNodeEnv("development");
    assert.equal(testBypassEnabled(), true);
  });

  test("REFUSED on Vercel production even with the flag set", () => {
    process.env.CHARSI_TEST_BYPASS = "1";
    process.env.VERCEL_ENV = "production";
    setNodeEnv("production");
    assert.equal(testBypassEnabled(), false);
    assert.equal(testBypassUser(), null);
  });

  test("REFUSED on a self-hosted production host even with the flag set", () => {
    process.env.CHARSI_TEST_BYPASS = "1";
    delete process.env.VERCEL_ENV;
    setNodeEnv("production");
    assert.equal(testBypassEnabled(), false);
    assert.equal(testBypassUser(), null);
  });

  test("a junk flag value does not open the bypass", () => {
    process.env.CHARSI_TEST_BYPASS = "yes";
    process.env.VERCEL_ENV = "preview";
    assert.equal(testBypassEnabled(), false);
  });

  test("the bypass user is a clearly-fake id, never a real account", () => {
    process.env.CHARSI_TEST_BYPASS = "1";
    process.env.VERCEL_ENV = "preview";
    const user = testBypassUser();
    assert.ok(user);
    // Not Dan's Discord id (the admin gate) and not any plausible
    // real account: it is the documented fake id, all zeros but one.
    assert.equal(user.id, "100000000000000001");
    assert.notEqual(user.id, process.env.ADMIN_DISCORD_USER_ID);
  });
});
