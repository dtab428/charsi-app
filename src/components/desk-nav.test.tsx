import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DeskNav } from "./desk";
import type { PublicCard } from "@/lib/types";

function card(id: string, name: string, number: string): PublicCard {
  return {
    id,
    name,
    number,
    setId: "base1",
    setName: "Base Set",
    setNumber: number,
    printedTotal: "102",
    releaseDate: "1999-01-09",
    supertype: "Pokémon",
    subtypes: [],
    types: ["Colorless"],
    small: `https://images.example/${id}.jpg`,
    large: null,
    artist: null,
    flavorText: null,
    series: "Base",
  } as unknown as PublicCard;
}

const items = [
  { key: "a", card: card("base1-4", "Charizard", "4") },
  { key: "b", card: card("base1-25", "Pikachu", "25") },
  { key: "c", card: card("base1-16", "Mew", "16") },
];

test("sticky nav: exactly one card is active, on a solid sky-blue tile with no border radius", () => {
  // Dec 25, Dan on phone: the gold ring was barely visible and
  // clashed with the yellow borders of the card art itself. The
  // active card now sits on a solid sky-blue tile — a color that
  // never appears on a card border — with a dark separator and a
  // lift, and the nav buttons have no border radius at all.
  const html = renderToStaticMarkup(createElement(DeskNav, { items, activeKey: "b" }));
  assert.equal((html.match(/aria-current="true"/g) ?? []).length, 1);
  assert.equal((html.match(/bg-\[#5ec8f2\]/g) ?? []).length, 1);
  assert.equal((html.match(/bg-transparent/g) ?? []).length, 2);
  assert.ok(!html.includes("rounded-lg"), "nav buttons must not carry a border radius");
  assert.ok(html.includes("rounded-none"), "nav buttons are square");
  assert.ok(html.includes("scale-110"), "the active card lifts");
  assert.ok(html.includes("border-[#14110e]"), "the active card has a dark separator");
  assert.ok(!html.includes("ring-[#f0d7a4]"), "no gold ring left");
});

test("sticky nav: no active key, no tile anywhere", () => {
  const html = renderToStaticMarkup(createElement(DeskNav, { items, activeKey: null }));
  assert.equal((html.match(/aria-current="true"/g) ?? []).length, 0);
  assert.equal((html.match(/bg-\[#5ec8f2\]/g) ?? []).length, 0);
});
