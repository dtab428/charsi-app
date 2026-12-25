import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { caretLineTopPx, dropdownAboveTopPx, dropdownAnchorTopPx, dropdownFlipsAbove, DROPDOWN_MIN_SPACE_BELOW_PX, suggestFetchDecision, SUGGEST_SKELETON_DELAY_MS } from "./search-suggest";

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

// The dropdown flips ABOVE the caret line when there is no room below
// it (Dec 25, Dan on phone: the iOS autofill bar + keyboard sit right
// under a low caret line — the dropdown must go above it instead of
// sliding under the OS bar, which no web code can move). The above
// anchor is the caret line's top minus one gap; the dropdown renders
// with translateY(-100%), so its bottom edge sits on that anchor and
// it grows upward. The loading skeleton only appears once a fetch has
// run past its delay — instant results never flash it.
describe("dropdownFlipsAbove + dropdownAboveTopPx — no room below means above the line", () => {
  test("a low caret line with the keyboard up flips above", () => {
    // iPhone viewport ~700px with the keyboard up; caret bottom at
    // 640px leaves 60px — far under two result rows.
    assert.equal(dropdownFlipsAbove({ caretBottomViewportY: 640, viewportHeight: 700 }), true);
  });

  test("a high caret line with room below stays below", () => {
    assert.equal(dropdownFlipsAbove({ caretBottomViewportY: 200, viewportHeight: 800 }), false);
  });

  test("exactly the minimum room stays below — the flip is a strict shortfall", () => {
    assert.equal(
      dropdownFlipsAbove({ caretBottomViewportY: 800 - DROPDOWN_MIN_SPACE_BELOW_PX, viewportHeight: 800 }),
      false,
    );
    assert.equal(
      dropdownFlipsAbove({ caretBottomViewportY: 800 - DROPDOWN_MIN_SPACE_BELOW_PX + 1, viewportHeight: 800 }),
      true,
    );
  });

  test("the above anchor sits one gap above the caret line's top", () => {
    assert.equal(dropdownAboveTopPx({ lineTop: 104, scrollTop: 0 }), 96);
    assert.equal(dropdownAboveTopPx({ lineTop: 104, scrollTop: 52 }), 44);
  });

  test("the skeleton only appears after a noticeable delay, never on instant results", () => {
    assert.ok(
      SUGGEST_SKELETON_DELAY_MS >= 100 && SUGGEST_SKELETON_DELAY_MS <= 500,
      `skeleton delay is ${SUGGEST_SKELETON_DELAY_MS}ms`,
    );
  });
});

// The picker must ALWAYS appear when the user is typing on an unmatched
// line (Dec 25, Dan on his phone: after a pick, deleting the text and
// retyping on a fresh line opened NO picker at all until the page was
// refreshed). The old gate was "typed since focus" — a ref set only in
// onFocus, and only when the focused line wasn't the just-picked one —
// so on iOS, where focus never leaves the box, it stayed false for the
// whole session after a pick and every keystroke skipped the fetch.
// The gate is the line now: a line fetches unless it is the
// just-picked line or the already-picked line untouched since focus.
describe("suggestFetchDecision — the picker never strands itself closed", () => {
  const base = {
    show: true,
    focused: true,
    line: "Gold Star Espeon",
    pickedLine: null as string | null,
    lastPickedLine: null as string | null,
    lineAtFocus: null as string | null,
  };

  test("no focus, or nothing typed: no fetch — a restored list stays closed on load", () => {
    assert.equal(suggestFetchDecision({ ...base, focused: false }), "skip");
    assert.equal(suggestFetchDecision({ ...base, show: false }), "skip");
  });

  test("the line just picked: no fetch, and the drawer stays closed", () => {
    assert.equal(
      suggestFetchDecision({ ...base, line: "Espeon ★ 16 · Non-holo", pickedLine: "Espeon ★ 16 · Non-holo" }),
      "picked",
    );
  });

  test("refocus on the already-picked line, untouched: no fetch — the match is made", () => {
    assert.equal(
      suggestFetchDecision({
        ...base,
        line: "Espeon ★ 16 · Non-holo",
        lastPickedLine: "Espeon ★ 16 · Non-holo",
        lineAtFocus: "Espeon ★ 16 · Non-holo",
      }),
      "skip",
    );
  });

  test("delete and retype on a fresh line after a pick: fetches — the picker comes back", () => {
    assert.equal(
      suggestFetchDecision({
        ...base,
        line: "Gold Star Espeon",
        lastPickedLine: "Espeon ★ 16 · Non-holo",
        // Focus began on the picked line; the user deleted it and typed
        // a new line in the same focus session, without blurring.
        lineAtFocus: "Espeon ★ 16 · Non-holo",
      }),
      "fetch",
    );
  });

  test("an edit to the picked line in the same focus session: fetches — the user is re-matching it", () => {
    assert.equal(
      suggestFetchDecision({
        ...base,
        line: "Espeon ★ 16 · Holo",
        lastPickedLine: "Espeon ★ 16 · Non-holo",
        lineAtFocus: "Espeon ★ 16 · Non-holo",
      }),
      "fetch",
    );
  });

  test("refocus on a line that never got a pick: fetches — the drawer comes back", () => {
    assert.equal(suggestFetchDecision({ ...base, lineAtFocus: "Gold Star Espeon" }), "fetch");
  });
});
