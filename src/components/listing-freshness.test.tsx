import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  FreshFirstList,
  isStaleListing,
  splitFreshStale,
  FIRST_PAGE_SIZE,
  STALE_LISTING_DAYS,
} from "./listing-freshness";

// Listing freshness (Dec 25, Dan): older than 8 days goes behind
// pagination, never hidden; the existing sort order is kept exactly
// (no re-sort — auctions ending soonest first, Buy It Now newest first);
// page 1 caps at 20 fresh rows so a busy modern card doesn't run long.
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);

const item = (id: string, daysAgo: number | null) => ({
  id,
  at: daysAgo == null ? null : NOW - daysAgo * DAY,
});

const renderList = (items: ReturnType<typeof item>[], props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    <ul>
      <FreshFirstList
        items={items}
        dateOf={(row) => row.at}
        now={NOW}
        renderItem={(row) => <li key={row.id}>{row.id}</li>}
        {...props}
      />
    </ul>,
  );

test("stale boundary: exactly 8 days is fresh, 8 days + 1ms is stale", () => {
  assert.equal(STALE_LISTING_DAYS, 8);
  assert.equal(isStaleListing(NOW - 8 * DAY, NOW), false);
  assert.equal(isStaleListing(NOW - 8 * DAY - 1, NOW), true);
  assert.equal(isStaleListing(NOW - 9 * DAY, NOW), true);
});

test("undated and invalid dates are fresh — never bury what can't be dated", () => {
  assert.equal(isStaleListing(null, NOW), false);
  assert.equal(isStaleListing(undefined, NOW), false);
  assert.equal(isStaleListing(Number.NaN, NOW), false);
});

test("split preserves input order inside each group — no re-sort", () => {
  const rows = [item("a-1d", 1), item("b-20d", 20), item("c-2d", 2), item("d-30d", 30), item("e-undated", null)];
  const { fresh, stale } = splitFreshStale(rows, (row) => row.at, NOW);
  assert.deepEqual(
    fresh.map((row) => row.id),
    ["a-1d", "c-2d", "e-undated"],
  );
  assert.deepEqual(
    stale.map((row) => row.id),
    ["b-20d", "d-30d"],
  );
});

test("collapsed render shows fresh rows + 'Show older listings (N)', not stale rows", () => {
  const html = renderList([item("fresh-1d", 1), item("stale-20d", 20)]);
  assert.ok(html.includes("fresh-1d"));
  assert.ok(!html.includes("stale-20d"));
  assert.ok(html.includes("Show older listings (1)"));
});

test("page-1 cap is 20 fresh rows; a quiet card with 5 shows them all, no buttons", () => {
  assert.equal(FIRST_PAGE_SIZE, 20);
  const busy = Array.from({ length: 25 }, (_, i) => item(`fresh-${i}`, 1));
  const busyHtml = renderList(busy);
  assert.ok(busyHtml.includes("fresh-0") && busyHtml.includes("fresh-19"));
  assert.ok(!busyHtml.includes("fresh-20"));
  assert.ok(busyHtml.includes("Show more listings (5 more)"));
  const quiet = Array.from({ length: 5 }, (_, i) => item(`quiet-${i}`, 2));
  const quietHtml = renderList(quiet);
  for (const row of quiet) assert.ok(quietHtml.includes(row.id));
  assert.ok(!quietHtml.includes("Show more listings"));
  assert.ok(!quietHtml.includes("Show older listings"));
});

test("expanded older rows page at 20 with the older divider", () => {
  const rows = [item("fresh-1d", 1), ...Array.from({ length: 25 }, (_, i) => item(`old-${i}`, 20))];
  const html = renderList(rows, { initialOlderOpen: true });
  assert.ok(html.includes("Older listings — listed more than 8 days ago"));
  assert.ok(html.includes("old-0") && html.includes("old-19"));
  assert.ok(!html.includes("old-20"));
  assert.ok(html.includes("Show more older listings (5 more)"));
  assert.ok(html.includes("Hide older listings"));
});

test("no fresh rows: the first page of stale rows shows directly with the label", () => {
  const html = renderList([item("old-1", 20), item("old-2", 30)]);
  assert.ok(html.includes("old-1") && html.includes("old-2"));
  assert.ok(html.includes("Older listings — listed more than 8 days ago"));
  assert.ok(!html.includes("Show older listings"));
});
