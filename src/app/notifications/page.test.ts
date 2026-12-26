import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// IA slice 4: the bell dropdown and the full feed are the same feed,
// two doors — the full-feed page says so in one line under its heading.
// Source check: the page is a server component with DB calls, so it is
// not rendered in tests.
const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");

test("notifications page states the bell and the feed are one feed, two doors", () => {
  assert.ok(source.includes("One feed, two doors"), "page must carry the one-feed-two-doors subtitle");
  assert.ok(source.includes("the bell in the header and this page show the same notifications"), "subtitle must name both doors");
});

test("notifications subtitle sits under the heading, above the intro", () => {
  const headingAt = source.indexOf(">Notifications</h1>");
  const subtitleAt = source.indexOf("One feed, two doors");
  const introAt = source.indexOf("Everything in one place");
  assert.ok(headingAt > 0 && subtitleAt > headingAt, "subtitle must follow the heading");
  assert.ok(introAt > subtitleAt, "subtitle must come before the intro paragraph");
});
