import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { caretLineTopPx, dropdownAnchorTopPx } from "./search-suggest";

// The drawer anchors to the CARET line (Dec 25, Dan on phone): after
// deleting lines above it the drawer used to sit far below where the
// user was typing, because it anchored to the bottom of the whole box.
// The Desk measures each line's real visual height (lines wrap now)
// and recomputes this on every content change — these tests pin the
// pure anchor math, so a regression fails here without a browser.
describe("caretLineTopPx + dropdownAnchorTopPx — the drawer sits on the caret line", () => {
  test("8 lines of 26px, caret on line 5: the drawer sits just below line 5", () => {
    const heights = Array.from({ length: 8 }, () => 26);
    const top = caretLineTopPx(heights, 4);
    assert.equal(top, 104);
    assert.equal(dropdownAnchorTopPx({ lineTop: top, lineHeight: 26, scrollTop: 0 }), 138);
  });

  test("deleting 3 lines above the caret re-anchors the drawer up with it", () => {
    const before = Array.from({ length: 8 }, () => 26);
    const beforeTop = dropdownAnchorTopPx({
      lineTop: caretLineTopPx(before, 4),
      lineHeight: 26,
      scrollTop: 0,
    });
    // Three lines above the caret are deleted; the caret is now line 2.
    const after = Array.from({ length: 5 }, () => 26);
    const afterTop = dropdownAnchorTopPx({
      lineTop: caretLineTopPx(after, 1),
      lineHeight: 26,
      scrollTop: 0,
    });
    assert.equal(beforeTop, 138);
    assert.equal(afterTop, 60);
    assert.ok(afterTop < beforeTop);
  });

  test("a wrapped line (two visual rows) pushes the drawer below its second row", () => {
    const heights = [26, 52, 26];
    assert.equal(caretLineTopPx(heights, 1), 26);
    assert.equal(dropdownAnchorTopPx({ lineTop: caretLineTopPx(heights, 1), lineHeight: 52, scrollTop: 0 }), 86);
    assert.equal(caretLineTopPx(heights, 2), 78);
  });

  test("scrolling the box moves the anchor up with the caret line", () => {
    const heights = Array.from({ length: 8 }, () => 26);
    const unscrolled = dropdownAnchorTopPx({
      lineTop: caretLineTopPx(heights, 4),
      lineHeight: 26,
      scrollTop: 0,
    });
    const scrolled = dropdownAnchorTopPx({
      lineTop: caretLineTopPx(heights, 4),
      lineHeight: 26,
      scrollTop: 52,
    });
    assert.equal(unscrolled, 138);
    assert.equal(scrolled, 86);
  });

  test("first line anchors at the top, empty heights fall back to one row", () => {
    assert.equal(caretLineTopPx([], 0), 0);
    assert.equal(dropdownAnchorTopPx({ lineTop: 0, lineHeight: 26, scrollTop: 0 }), 34);
  });
});
