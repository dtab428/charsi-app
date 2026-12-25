import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ListingThumb } from "./listing-thumb";

function html(props: Parameters<typeof ListingThumb>[0]): string {
  return renderToStaticMarkup(<ListingThumb {...props} />);
}

test("own photo wins over the catalog picture", () => {
  const out = html({
    photos: ["https://public.blob.vercel-storage.com/listings/abc.jpg"],
    catalogImage: "https://images.pokemon.com/card.jpg",
    title: "Espeon Gold Star",
  });
  assert.match(out, /src="https:\/\/public\.blob\.vercel-storage\.com\/listings\/abc\.jpg"/);
  assert.doesNotMatch(out, /images\.pokemon\.com/);
});

test("no own photo shows the catalog picture (the cert rung loads lazily in the browser)", () => {
  const out = html({
    photos: [],
    company: "PSA",
    certNumber: "12345678",
    catalogImage: "https://images.pokemon.com/card.jpg",
    title: "Espeon Gold Star",
  });
  assert.match(out, /images\.pokemon\.com/);
  assert.doesNotMatch(out, /api\/cert-photo/);
});

test("a non-PSA slab falls straight to the catalog picture", () => {
  const out = html({
    photos: [],
    company: "CGC",
    certNumber: "1234567890",
    catalogImage: "https://images.pokemon.com/card.jpg",
    title: "Charizard",
  });
  assert.match(out, /images\.pokemon\.com/);
});

test("no photo and no catalog art renders the name tile, not a broken image", () => {
  const out = html({ photos: [], catalogImage: null, title: "Mystery Lot" });
  assert.match(out, /Mystery Lot/);
  assert.doesNotMatch(out, /<img/);
});

test("a lot resolves through the catalog picture passed in (first card's art)", () => {
  const out = html({
    photos: [],
    catalogImage: "https://images.pokemon.com/first-card.jpg",
    title: "Lot · 3 cards",
  });
  assert.match(out, /first-card\.jpg/);
});
