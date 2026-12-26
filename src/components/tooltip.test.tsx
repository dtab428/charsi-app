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

function html(props: Parameters<typeof Tooltip>[0]): string {
  return renderToStaticMarkup(<Tooltip {...props} />);
}

test("tooltip: closed by default — trigger only, no popover in the markup", () => {
  const rendered = html({ label: "What this means", children: "Tip body." });
  assert.match(rendered, /aria-label="What this means"/);
  assert.match(rendered, /charsi-tooltip-trigger/);
  assert.doesNotMatch(rendered, /role="tooltip"/);
  assert.doesNotMatch(rendered, /Tip body\./);
});

test("tooltip: renders only the trigger when closed — no panel, no layout taken", () => {
  const rendered = renderToStaticMarkup(
    <Tooltip label="How this line was read">
      <span>“Stamp” is read as the reverse holo.</span>
    </Tooltip>,
  );
  assert.match(rendered, /aria-label="How this line was read"/);
  assert.match(rendered, /aria-expanded="false"/);
  assert.doesNotMatch(rendered, /Stamp/);
});

test("tooltip: open state renders the popover with the anchored class", () => {
  const rendered = html({ label: "What this means", defaultOpen: true, children: "Tip body." });
  assert.match(rendered, /role="tooltip"/);
  assert.match(rendered, /Tip body\./);
  assert.match(rendered, /charsi-tooltip-pop/);
  assert.match(rendered, /aria-expanded="true"/);
});

test("tooltip: a custom trigger renders in place of the ? and stays the anchor", () => {
  const rendered = renderToStaticMarkup(
    <Tooltip label="Discord channel general" trigger={<span>#general</span>}>
      Channel ID: 123
    </Tooltip>,
  );
  assert.match(rendered, /#general/);
  assert.doesNotMatch(rendered, />\?<\/button>/);
  assert.match(rendered, /charsi-tooltip-trigger/);
});

test("tooltip: every instance gets its own anchor name", () => {
  const rendered = renderToStaticMarkup(
    <>
      <Tooltip label="First">One.</Tooltip>
      <Tooltip label="Second">Two.</Tooltip>
    </>,
  );
  const names = [...rendered.matchAll(/--charsi-tip-name:\s*(--tip-[a-zA-Z0-9]+)/g)].map((match) => match[1]);
  assert.equal(names.length, 2, "two triggers, two anchor names");
  assert.notEqual(names[0], names[1], "anchor names must not collide");
});
