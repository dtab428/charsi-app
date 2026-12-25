import assert from "node:assert/strict";
import { test } from "node:test";
import { relativeDateLabel, relativeTimeLabel, exactDateTime } from "./format";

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

test("relative times: just now, minutes, hours, days", () => {
  assert.equal(relativeTimeLabel("2026-12-23T11:59:30Z", NOW), "just now");
  assert.equal(relativeTimeLabel("2026-12-23T11:55:00Z", NOW), "5m ago");
  assert.equal(relativeTimeLabel("2026-12-23T10:00:00Z", NOW), "2h ago");
  assert.equal(relativeTimeLabel("2026-12-20T12:00:00Z", NOW), "3d ago");
});

test("relative times: a month out falls back to the short date", () => {
  assert.equal(relativeTimeLabel("2026-11-13T12:00:00Z", NOW), "Nov 13, 2026");
});

test("relative times: bad input passes through", () => {
  assert.equal(relativeTimeLabel("sometime", NOW), "sometime");
});

test("exact date-time: bad input passes through, good input renders", () => {
  assert.equal(exactDateTime("sometime"), "sometime");
  const rendered = exactDateTime("2026-12-23T12:00:00Z");
  assert.notEqual(rendered, "2026-12-23T12:00:00Z");
  assert.ok(rendered.includes("2026"));
});
