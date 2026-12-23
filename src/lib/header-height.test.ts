import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SITE_HEADER_HEIGHT_VAR, SITE_HEADER_HEIGHT_FALLBACK, setSiteHeaderHeight } from "./header-height";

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
});
