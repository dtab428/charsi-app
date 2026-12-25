import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "./ui/button";
import { HoldingToggles, toggleButtonClass } from "./holding-toggles";

// Dan, Dec 25: the "In collection" pill on the card page rendered its text
// black on the dark theme. The Button's outline variant carries
// `dark:bg-input/30`, `dark:hover:bg-input/50` and `dark:border-input`, and
// this site is always dark (`<html class="dark">`) — those `dark:` classes
// survived the merge and beat the active state's unprefixed cream
// background, leaving dark text on a dark pill. These tests assert the
// merged classes the real Button produces, not just the input string.

function mergedClasses(active: boolean): string[] {
  const html = renderToStaticMarkup(
    <Button type="button" size="sm" variant="outline" className={`rounded-full ${toggleButtonClass(active)}`}>
      x
    </Button>,
  );
  const match = html.match(/class="([^"]*)"/);
  assert.ok(match, "button renders a class attribute");
  return match[1].split(" ");
}

describe("holding-toggles", () => {
  it("active toggle keeps its cream pill in dark mode", () => {
    const classes = mergedClasses(true);
    for (const expected of [
      "bg-[#efe6d4]",
      "dark:bg-[#efe6d4]",
      "dark:hover:bg-[#efe6d4]",
      "dark:border-transparent",
      "text-[#241c14]",
    ]) {
      assert.ok(classes.includes(expected), `active toggle keeps ${expected}`);
    }
    for (const gone of ["dark:bg-input/30", "dark:hover:bg-input/50", "dark:border-input"]) {
      assert.ok(!classes.includes(gone), `active toggle drops the outline's ${gone}`);
    }
  });

  it("inactive toggle stays a plain outline pill", () => {
    const classes = mergedClasses(false);
    assert.ok(classes.includes("border-white/20"));
    assert.ok(!classes.includes("bg-[#efe6d4]"));
    assert.ok(!classes.includes("text-[#241c14]"));
  });

  it("renders both labelled toggles on the card page", () => {
    const html = renderToStaticMarkup(
      <HoldingToggles cardId="ecard3-H30" printing="holo" condition="all" grade="9" labeled />,
    );
    assert.match(html, /Wishlist/);
    assert.match(html, /Collection/);
    assert.match(html, /border-white\/20/);
  });
});
