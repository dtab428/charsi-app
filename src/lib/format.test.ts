import assert from "node:assert/strict";
import { test } from "node:test";
import { relativeDateLabel } from "./format";

const NOW = new Date("2026-12-23T12:00:00Z");

test("relative dates: today, yesterday, days, weeks, months", () => {
  assert.equal(relativeDateLabel("2026-12-23", NOW), "Today");
  assert.equal(relativeDateLabel("2026-12-22", NOW), "Yesterday");
  assert.equal(relativeDateLabel("2026-12-20", NOW), "3 days ago");
  assert.equal(relativeDateLabel("2026-12-09", NOW), "2 weeks ago");
  assert.equal(relativeDateLabel("2026-11-14", NOW), "1 month ago");
  assert.equal(relativeDateLabel("2026-09-01", NOW), "4 months ago");
});

test("relative dates: old dates fall back to the short date", () => {
  assert.equal(relativeDateLabel("2025-06-15", NOW), "Jun 15, 2025");
});

test("relative dates: non-date input passes through", () => {
  assert.equal(relativeDateLabel("sometime", NOW), "sometime");
});
