import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SITE_HEADER_HEIGHT_FALLBACK, SITE_HEADER_HEIGHT_FALLBACK_NARROW, SITE_HEADER_HEIGHT_VAR, setSiteHeaderHeight } from "./header-height";

describe("setSiteHeaderHeight", () => {
  function fakeRoot() {
    const props = new Map<string, string>();
    return {
      props,
      style: { setProperty: (name: string, value: string) => props.set(name, value) },
    };
  }

  test("publishes the measured height as a whole-pixel CSS variable", () => {
    const root = fakeRoot();
    setSiteHeaderHeight(root, 184.4);
    assert.equal(root.props.get(SITE_HEADER_HEIGHT_VAR), "184px");
  });

  test("never publishes a negative height", () => {
    const root = fakeRoot();
    setSiteHeaderHeight(root, -12);
    assert.equal(root.props.get(SITE_HEADER_HEIGHT_VAR), "0px");
  });

  test("the fallback matches the wrapped two-row header round 3 assumed", () => {
    assert.equal(SITE_HEADER_HEIGHT_FALLBACK, "9rem");
  });

  test("the narrow fallback clears the three-row phone header", () => {
    // Follow-up (Dec 22 evening): the 9rem fallback is shorter than the
    // three-row header at 320–390px (~179px live, signed out or in), so
    // the sticky nav would sit under the header in the pre-measure
    // window — the original bug, one frame wide. globals.css raises the
    // fallback at 480px and under; the value must clear 179px.
    assert.equal(SITE_HEADER_HEIGHT_FALLBACK_NARROW, "12rem");
    const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    const narrow = css.match(/@media \(max-width: 480px\) \{\s*:root \{\s*--site-header-height: ([^;]+);/);
    assert.ok(narrow, "globals.css has a narrow pre-measure fallback tier");
    assert.equal(narrow[1], SITE_HEADER_HEIGHT_FALLBACK_NARROW);
  });

  test("SiteHeader measures before first paint", () => {
    // Follow-up (Dec 22 evening): useEffect measured after first paint,
    // so one frame could render with the fallback. The measure effect
    // must run in useLayoutEffect.
    const menu = readFileSync(new URL("../components/account-menu.tsx", import.meta.url), "utf8");
    const siteHeader = menu.slice(menu.indexOf("export function SiteHeader"));
    assert.ok(siteHeader.includes("useLayoutEffect(() => {"), "SiteHeader measures in useLayoutEffect");
    assert.ok(!siteHeader.includes("useEffect(() => {"), "no post-paint measure effect left in SiteHeader");
  });
});
