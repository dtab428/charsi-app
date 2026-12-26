import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "./ui/button";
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
  // down 20px — past half a row (15px) — so it snaps to index 1 (10).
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
  assert.equal(WHEEL_ROW_HEIGHT, 30);
  // Three rows visible (90px window) — the whole point is less real
  // estate than the wrapping chip row. Dan Dec 26: the panel was very
  // tall, so the rows went 36px -> 30px and the window 108px -> 90px.
  const rendered = renderToStaticMarkup(<GradeWheel options={GRADES.PSA} value="10" onChange={() => undefined} />);
  assert.match(rendered, /h-\[90px\]/);
});

test("dragging a grade into the center selects exactly that grade (Dan, Dec 25)", () => {
  // PSA grades are whole: ["10","9","8","7",...]. Dan picked 8 and it
  // landed on 7: the old offset double-counted the padding row, so the
  // settled wheel centered the grade above the selected one and a drag
  // that centered 8 snapped to index 3 ("7"). The padding row lives
  // inside the translated column, so centering index i is -i rows.
  const psa = GRADES.PSA;
  assert.equal(psa[2], "8");
  // Settled on "8": its top edge must be the center band's top (one
  // row height, 30px).
  assert.equal(wheelOffsetForIndex(2), -2 * WHEEL_ROW_HEIGHT);
  assert.equal(WHEEL_ROW_HEIGHT + WHEEL_ROW_HEIGHT * 2 + wheelOffsetForIndex(2), WHEEL_ROW_HEIGHT);
  // Drag "8" into the center from "10" (offset 0, drag up 60px).
  assert.equal(wheelIndexForOffset(-60, psa.length), 2);
  assert.equal(psa[wheelIndexForOffset(-60, psa.length)], "8");
  // One row in either direction from "8" is exactly one grade.
  assert.equal(psa[wheelIndexForOffset(wheelOffsetForIndex(2) + WHEEL_ROW_HEIGHT, psa.length)], "9");
  assert.equal(psa[wheelIndexForOffset(wheelOffsetForIndex(2) - WHEEL_ROW_HEIGHT, psa.length)], "7");
  // The rendered wheel agrees: value "8" puts translateY(-60px) on the
  // column, which centers the "8" row in the 90px window.
  const rendered = renderToStaticMarkup(<GradeWheel options={psa} value="8" onChange={() => undefined} />);
  assert.match(rendered, /translateY\(-60px\)/);
});

test("the logo sizes itself inline so a Button cannot crush it (Dan, Dec 25)", () => {
  // The Button's svg rule ([&_svg:not([class*='size-'])]:size-3) forced
  // every class-sized svg child to 12px — the marks rendered ~12px wide
  // with ~2.75px letters. GraderLogo now carries its size as an inline
  // style, which beats that class rule, with a tight viewBox and a
  // 13px font so the badge is mostly letters.
  const rendered = renderToStaticMarkup(<GraderLogo company="PSA" />);
  assert.match(rendered, /viewBox="0 0 36 22"/);
  assert.match(rendered, /font-size="13"/);
  assert.match(rendered, /style="height:22px;width:36px;max-width:100%"/);
  // Inside a Button xs — the exact spot that crushed it — the inline
  // size survives.
  const inButton = renderToStaticMarkup(
    <Button type="button" size="xs" variant="outline">
      <GraderLogo company="BGS" />
    </Button>,
  );
  assert.match(inButton, /style="height:22px;width:36px;max-width:100%"/);
});

test("BGS 10 Pristine is the top option for BGS only, and grade 10 stays 10", () => {
  assert.equal(GRADES.BGS[0], "10 Pristine");
  assert.ok(!GRADES.PSA.includes("10 Pristine"));
  // A BGS slab at grade "10" shows "10" selected — the wheel never
  // promotes it to Pristine on its own (the pickers fall back to "10"
  // for a grade that is not valid for the company).
  const rendered = renderToStaticMarkup(<GradeWheel options={GRADES.BGS} value="10" onChange={() => undefined} />);
  const selected = rendered.match(/aria-selected="true"[^>]*>([^<]*)</)?.[1];
  assert.equal(selected, "10");
  const pristine = renderToStaticMarkup(<GradeWheel options={GRADES.BGS} value="10 Pristine" onChange={() => undefined} />);
  assert.equal(pristine.match(/aria-selected="true"[^>]*>([^<]*)</)?.[1], "10 Pristine");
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
