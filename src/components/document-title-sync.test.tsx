import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DocumentTitleSync } from "./document-title-sync";

// Tab-title count (brand slice, Dec 25): the tab shows "(N) …" while
// there are unread notifications and the plain title otherwise. The
// component itself renders nothing — it is an effect — so the
// behavior is pinned by the store tests plus these wiring checks:
// the component reads the shared store, the bell publishes to it, and
// the header mounts the component on every page.

function sourceOf(file: string): string {
  return readFileSync(new URL(file, import.meta.url), "utf8");
}

test("title sync renders nothing", () => {
  assert.equal(renderToStaticMarkup(<DocumentTitleSync />), "");
});

test("title sync reads the shared unread-count store", () => {
  const source = sourceOf("./document-title-sync.tsx");
  assert.match(source, /useUnreadCount\(\)/);
  assert.match(source, /formatTitleWithCount\(document\.title, unread\)/);
});

test("title sync re-applies the prefix when the head changes", () => {
  // Navigation swaps in a new page title; the observer catches the
  // change so the count survives a route change. document.title
  // writes are guarded so our own write never loops.
  const source = sourceOf("./document-title-sync.tsx");
  assert.match(source, /new MutationObserver\(apply\)/);
  assert.match(source, /observer\.observe\(document\.head/);
  assert.match(source, /if \(document\.title !== next\) document\.title = next/);
});

test("the bell publishes its count to the shared store", () => {
  // One mirror point: the bell's unread state is the source of truth,
  // and the title reads the same store — the two can never disagree.
  const source = sourceOf("./notification-bell.tsx");
  assert.match(source, /import \{ setUnreadCount \} from "@\/lib\/unread-count-store"/);
  assert.match(source, /setUnreadCount\(unread\)/);
});

test("the header mounts the title sync on every page", () => {
  const source = sourceOf("./account-menu.tsx");
  assert.match(source, /import \{ DocumentTitleSync \} from "@\/components\/document-title-sync"/);
  assert.match(source, /<DocumentTitleSync \/>/);
});

test("icon.svg is byte-identical to the shared mark source", async () => {
  // Brand slice (Dec 25): one drawing for every size — the static
  // favicon and the generated raster icons must never drift apart.
  const { MARK_SVG } = await import("../lib/brand-mark");
  const file = readFileSync(new URL("../app/icon.svg", import.meta.url), "utf8");
  assert.equal(file, MARK_SVG);
});

test("generated raster icons render the shared mark, not a second drawing", () => {
  // The raster icons render BrandMarkImage, whose geometry mirrors
  // MARK_SVG (same anvil path, same ball) — a data-URI <img> of the
  // SVG does not work in satori, so the drawing is inline JSX.
  const mark = readFileSync(new URL("./brand-mark-image.tsx", import.meta.url), "utf8");
  assert.match(mark, /M 8\.5 48 L 17 44\.5 L 46 44\.5/);
  assert.match(mark, /M 15\.5 27\.5 A 16\.5 16\.5 0 0 1 48\.5 27\.5 Z/);
  for (const file of ["../app/icon.tsx", "../app/apple-icon.tsx"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(source, /BrandMarkImage/);
  }
  const iconSource = readFileSync(new URL("../app/icon.tsx", import.meta.url), "utf8");
  assert.match(iconSource, /generateImageMetadata/);
  assert.match(iconSource, /"32"/);
  assert.match(iconSource, /"192"/);
  assert.match(iconSource, /"512"/);
  assert.match(iconSource, /"maskable"/);
});
