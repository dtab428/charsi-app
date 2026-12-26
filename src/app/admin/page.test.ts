import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Admin panel (spec §37): /admin is Dan-only. The page is a server
// component with DB calls, so it is not rendered in tests — the checks
// below are source checks on the gate and the sections, the same
// pattern as src/app/account/page.test.ts.
const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");

test("admin page 404s for anyone who is not the admin — no leak", () => {
  assert.ok(source.includes('import { notFound } from "next/navigation"'), "page must import notFound");
  assert.ok(source.includes('if (access.state !== "ok") notFound()'), "every non-ok access state must 404");
  // No denial copy anywhere: a non-admin must not learn the page
  // exists, that it needs sign-in, or that an admin id is unconfigured.
  for (const leak of ["This page is for the platform admin only", "Sign in with Discord", "isn't configured yet"]) {
    assert.ok(!source.includes(leak), `page must not render ${JSON.stringify(leak)}`);
  }
});

test("admin page is never prerendered — content depends on the viewer", () => {
  assert.ok(source.includes('export const dynamic = "force-dynamic"'), "page must be force-dynamic");
});

test("admin page shows the spec sections", () => {
  for (const section of [
    "Overview",
    "API limits",
    "Cron health",
    "Delivery watch",
    "Servers (",
    "Users (",
    "Everyone's purchases",
    "Tickets (",
    "Database",
  ]) {
    assert.ok(source.includes(section), `page must render the ${section} section`);
  }
});

test("admin page groups servers under their owner and shows payment state", () => {
  assert.ok(source.includes("byOwner"), "servers must be grouped under their owner");
  assert.ok(source.includes("stripeSubscriptionId"), "server rows must show the Stripe subscription id");
  assert.ok(source.includes("pilotEndsAt"), "server rows must show the pilot end date");
  assert.ok(source.includes("Owner not set yet"), "a server with no owner must read as unset, never a guess");
});

test("admin page surfaces failing crons as a banner, not a buried line", () => {
  assert.ok(source.includes("failing.length > 0"), "a failing cron must raise the banner");
  assert.ok(source.includes("Failing since"), "the banner must name the failing-since time");
  assert.ok(source.includes("Discord pull — recent runs"), "the pull's run history must be visible");
});
