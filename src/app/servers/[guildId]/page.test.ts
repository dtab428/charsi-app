import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Storefront hero (Dec 25, Dan's phone screenshots, 01:15am on
// "dan's server 2" and 04:04am on the "Charsi" server): the old
// `flex flex-wrap` row put the "All listings" pill on the same line
// as the icon + title column — the pill's content width fit beside
// the icon, so the flexible text column was starved to ~30px, the
// description wrapped one word per line, and the unbreakable title
// overflowed under the pill. The hero is now a pure vertical stack:
// icon, title, description, chips, and pills each take the full
// width, nothing shares a line with anything.

function source(): string {
  return readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
}

test("storefront hero is a pure vertical stack, not a wrapping flex row", () => {
  const src = source();
  assert.doesNotMatch(src, /flex flex-wrap items-start gap-4/);
  // The stack opens with the icon, then the title on its own line —
  // no icon + title row for a long name to squeeze beside.
  assert.match(src, /<div className="flex flex-col gap-4">\s*<ServerIcon name=\{config\.name\}/);
  assert.doesNotMatch(src, /<div className="flex items-start gap-4">/);
});

test("hero title sits on its own line with room to wrap, never under a pill", () => {
  const src = source();
  assert.match(src, /<h1 className="break-words font-serif text-4xl/);
  // The pills live in their own row below the chips, not as flex
  // siblings of the title column.
  const pillsAt = src.indexOf("All listings in the marketplace");
  const chipsAt = src.indexOf("flex flex-wrap gap-2");
  assert.ok(chipsAt > 0 && pillsAt > chipsAt, "pills must come after the chips row");
});

test("hero pills are full-width on mobile, auto-width from sm up", () => {
  const src = source();
  assert.match(src, /w-full justify-center.*sm:w-auto/);
  assert.match(src, /<div className="flex flex-col gap-2 sm:flex-row">/);
});
