import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PhotoOrderGrid, type PhotoGridItem } from "./listing-photo-grid";

function html(items: PhotoGridItem[]): string {
  return renderToStaticMarkup(<PhotoOrderGrid items={items} onMove={() => undefined} onRemove={() => undefined} />);
}

const three: PhotoGridItem[] = [
  { id: "a", src: "https://example.com/a.jpg" },
  { id: "b", src: "https://example.com/b.jpg", caption: "Your photo" },
  { id: "c", src: "https://example.com/c.jpg", caption: "Slab photo" },
];

describe("PhotoOrderGrid", () => {
  test("the first photo is labelled the cover, and only the first", () => {
    const rendered = html(three);
    assert.equal((rendered.match(/>Cover</g) ?? []).length, 1);
    assert.match(rendered, /Cover · main photo/);
    assert.match(rendered, /alt="Cover photo"/);
    assert.match(rendered, /alt="Photo 2"/);
    assert.match(rendered, /alt="Photo 3"/);
  });

  test("every photo gets a drag handle and move-left / move-right buttons", () => {
    const rendered = html(three);
    assert.equal((rendered.match(/Drag to reorder photo/g) ?? []).length, 3);
    assert.equal((rendered.match(/Move photo \d left/g) ?? []).length, 3);
    assert.equal((rendered.match(/Move photo \d right/g) ?? []).length, 3);
    assert.equal((rendered.match(/Remove photo \d/g) ?? []).length, 3);
  });

  test("the move buttons at the ends are disabled — the cover can't move left, the last can't move right", () => {
    const rendered = html(three);
    // Attribute order in the markup is disabled-then-aria-label.
    assert.match(rendered, /disabled[^>]*aria-label="Move photo 1 left"/);
    assert.match(rendered, /disabled[^>]*aria-label="Move photo 3 right"/);
    assert.doesNotMatch(rendered, /disabled[^>]*aria-label="Move photo 1 right"/);
    assert.doesNotMatch(rendered, /disabled[^>]*aria-label="Move photo 2 left"/);
  });

  test("the hint names the cover rule, and a single photo still reads as the cover", () => {
    assert.match(html(three), /First photo is the cover/);
    const single = html([{ id: "only", src: "https://example.com/only.jpg" }]);
    assert.match(single, /This photo is the cover/);
    assert.match(single, />Cover</);
    assert.match(single, /disabled[^>]*aria-label="Move photo 1 left"/);
    assert.match(single, /disabled[^>]*aria-label="Move photo 1 right"/);
  });

  test("empty renders nothing — the caller owns the empty state", () => {
    assert.equal(html([]), "");
  });

  test("per-photo captions stay on their photo's tile", () => {
    const rendered = html(three);
    assert.match(rendered, /Slab photo/);
    assert.match(rendered, /Your photo/);
  });
});
