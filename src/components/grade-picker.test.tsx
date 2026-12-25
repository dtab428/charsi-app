import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { clampWheelIndex, GraderLogo, GradeWheel, WHEEL_ROW_HEIGHT, wheelIndexForOffset, wheelOffsetForIndex } from "./grade-picker";
import { COMPANIES, GRADES, type Company } from "../lib/feed";

// The raw/graded picker (Dan, Dec 25): graders show as logo marks, not
// plain text, and the grade is a thumb-drag wheel, not fifteen chips
// wrapping to two lines on a phone. Effects never run under
// renderToStaticMarkup, so these tests cover the initial render plus
// the wheel's snap math as pure functions — the same split other
// component tests in this repo use.

test("every grader has a logo mark with its letters", () => {
  for (const company of COMPANIES) {
    const rendered = renderToStaticMarkup(<GraderLogo company={company} className="h-5 w-auto" />);
    assert.match(rendered, /<svg/);
    assert.match(rendered, new RegExp(`>${company}<`));
    assert.match(rendered, new RegExp(`aria-label="${company} logo"`));
  }
});

test("the wheel centers the selected grade and fades its neighbors", () => {
  const rendered = renderToStaticMarkup(<GradeWheel options={GRADES.BGS} value="9.5" onChange={() => undefined} />);
  assert.match(rendered, /role="listbox"/);
  assert.match(rendered, /aria-label="Grade"/);
  // Selected row is large and marked selected; neighbors are present.
  assert.match(rendered, /aria-selected="true"/);
  assert.match(rendered, />9\.5</);
  assert.match(rendered, />10 Pristine</);
  assert.match(rendered, />10</);
  // The wheel is keyboard-operable and drag-snaps — source-level
  // wiring for the handlers the static render cannot exercise.
  assert.match(rendered, /tabindex="0"/i);
});

test("BGS offers 10 Pristine at the top, PSA does not", () => {
  assert.equal(GRADES.BGS[0], "10 Pristine");
  assert.equal(GRADES.BGS[1], "10");
  assert.ok(!GRADES.PSA.includes("10 Pristine"));
  const rendered = renderToStaticMarkup(<GradeWheel options={GRADES.BGS} value="10 Pristine" onChange={() => undefined} />);
  assert.match(rendered, />10 Pristine</);
  assert.match(rendered, /aria-selected="true"/);
});

test("wheel offset and index are inverses of each other", () => {
  const options = GRADES.BGS;
  for (let index = 0; index < options.length; index++) {
    const offset = wheelOffsetForIndex(index);
    assert.equal(wheelIndexForOffset(offset, options.length), index);
  }
});

test("wheel snap rounds a half-row drag to the nearest grade", () => {
  // Settled on index 2 (9.5 for BGS: 10 Pristine, 10, 9.5), dragged
  // down 20px — past half a row (18px) — so it snaps to index 1 (10).
  const settled = wheelOffsetForIndex(2);
  assert.equal(wheelIndexForOffset(settled + 20, GRADES.BGS.length), 1);
  // Dragged down only 10px — under half a row — stays on 9.5.
  assert.equal(wheelIndexForOffset(settled + 10, GRADES.BGS.length), 2);
  // Dragged up 20px moves to the next lower grade (index 3, 9).
  assert.equal(wheelIndexForOffset(settled - 20, GRADES.BGS.length), 3);
});

test("wheel index clamps at both ends", () => {
  assert.equal(clampWheelIndex(-1, 10), 0);
  assert.equal(clampWheelIndex(10, 10), 9);
  assert.equal(clampWheelIndex(0, 0), 0);
  // A huge offset in either direction clamps: dragged far down lands
  // on the top grade (index 0), dragged far up lands on the last.
  assert.equal(wheelIndexForOffset(10_000, 10), 0);
  assert.equal(wheelIndexForOffset(-10_000, 10), 9);
});

test("wheel rows are one row tall each", () => {
  assert.equal(WHEEL_ROW_HEIGHT, 36);
  // Three rows visible (108px window) — the whole point is less real
  // estate than the wrapping chip row.
  const rendered = renderToStaticMarkup(<GradeWheel options={GRADES.PSA} value="10" onChange={() => undefined} />);
  assert.match(rendered, /h-\[108px\]/);
});

test("each grader's logo is a distinct brand color", () => {
  const colors = new Set<string>();
  for (const company of COMPANIES as Company[]) {
    const rendered = renderToStaticMarkup(<GraderLogo company={company} />);
    const fill = rendered.match(/fill="(#[0-9a-f]{6})"/)?.[1];
    assert.ok(fill, `${company} logo has a fill color`);
    colors.add(fill);
  }
  assert.equal(colors.size, COMPANIES.length);
});
