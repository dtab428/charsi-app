import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Tooltip, clampTooltipShift } from "./tooltip";

describe("clampTooltipShift — a tooltip never overflows the viewport (Dec 25)", () => {
  test("a panel that fits stays exactly where it is", () => {
    assert.equal(clampTooltipShift({ left: 16, width: 260, viewportWidth: 390 }), 0);
  });

  test("a panel running off the right edge shifts left by the overflow", () => {
    // Trigger near the right edge of a 390px phone: 260px panel at
    // left 200 would end at 460, 78px past the 382px safe edge.
    assert.equal(clampTooltipShift({ left: 200, width: 260, viewportWidth: 390 }), -78);
  });

  test("a panel running off the left edge shifts right to the margin", () => {
    assert.equal(clampTooltipShift({ left: 2, width: 260, viewportWidth: 390 }), 6);
  });

  test("exactly at the safe edge needs no shift", () => {
    assert.equal(clampTooltipShift({ left: 122, width: 260, viewportWidth: 390 }), 0);
  });
});

describe("Tooltip — closed by default, one tap away (Dec 25)", () => {
  test("renders only the trigger when closed — no panel, no layout taken", () => {
    const html = renderToStaticMarkup(
      <Tooltip label="How this line was read">
        <span>“Stamp” is read as the reverse holo.</span>
      </Tooltip>,
    );
    assert.match(html, /aria-label="How this line was read"/);
    assert.match(html, /aria-expanded="false"/);
    assert.doesNotMatch(html, /Stamp/);
  });
});
