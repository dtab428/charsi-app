import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AnvilIcon, EmberIcon, LiveDot, PokeballIcon, RuneIcon, ShieldIcon, SwordIcon } from "./charsi-icons";

const icons = { PokeballIcon, AnvilIcon, RuneIcon, EmberIcon, ShieldIcon, SwordIcon };

describe("charsi-icons", () => {
  for (const [name, Icon] of Object.entries(icons)) {
    it(`${name} renders a labelled SVG with no emoji`, () => {
      const html = renderToStaticMarkup(<Icon label={name} />);
      assert.match(html, /<svg/);
      assert.match(html, new RegExp(`<title>${name}</title>`));
      assert.doesNotMatch(html, /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
    });
    it(`${name} is aria-hidden decoration without a label`, () => {
      const html = renderToStaticMarkup(<Icon />);
      assert.match(html, /aria-hidden="true"/);
      assert.doesNotMatch(html, /<title>/);
    });
  }

  it("LiveDot renders a pulsing red dot, not the 🔴 emoji", () => {
    const html = renderToStaticMarkup(<LiveDot />);
    assert.match(html, /animate-ping/);
    assert.match(html, /bg-\[#e5484d\]/);
    assert.doesNotMatch(html, /🔴/);
  });
});
