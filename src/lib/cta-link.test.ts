import assert from "node:assert/strict";
import { test } from "node:test";
import { CTA_LINK_CLASS, CTA_LINK_PRIMARY_CLASS } from "./cta-link";

/**
 * Slice 12 (Dec 25, 2026): a converted CTA must be unmistakably a
 * button — visible border or fill, padding, >=44px tap target, clear
 * separation from surrounding text. These tests pin the shared classes
 * to that rule so a later edit cannot silently shrink a CTA back into
 * plain text.
 */
test("cta link: outlined treatment has a visible border, padding, and a 44px tap target", () => {
  assert.match(CTA_LINK_CLASS, /min-h-11/);
  assert.match(CTA_LINK_CLASS, /border/);
  assert.match(CTA_LINK_CLASS, /rounded-full/);
  assert.match(CTA_LINK_CLASS, /px-5/);
  assert.match(CTA_LINK_CLASS, /py-2/);
  assert.match(CTA_LINK_CLASS, /inline-flex/);
  assert.match(CTA_LINK_CLASS, /items-center/);
  assert.match(CTA_LINK_CLASS, /justify-center/);
});

test("cta link: primary treatment has a fill, padding, and a 44px tap target", () => {
  assert.match(CTA_LINK_PRIMARY_CLASS, /min-h-11/);
  assert.match(CTA_LINK_PRIMARY_CLASS, /bg-\[#d4a574\]/);
  assert.match(CTA_LINK_PRIMARY_CLASS, /rounded-full/);
  assert.match(CTA_LINK_PRIMARY_CLASS, /px-5/);
  assert.match(CTA_LINK_PRIMARY_CLASS, /py-2/);
  assert.match(CTA_LINK_PRIMARY_CLASS, /inline-flex/);
  assert.match(CTA_LINK_PRIMARY_CLASS, /items-center/);
  assert.match(CTA_LINK_PRIMARY_CLASS, /justify-center/);
});

test("cta link: the two treatments are visibly different from each other", () => {
  assert.notEqual(CTA_LINK_CLASS, CTA_LINK_PRIMARY_CLASS);
});
