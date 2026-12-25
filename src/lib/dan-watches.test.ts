import assert from "node:assert/strict";
import { test } from "node:test";
import { DAN_WATCHES, danWatchFavorites, danWatchSearches } from "./dan-watches";

// Dan's eight scanner cards (Dec 25 ~00:04am), same grades as the
// scanner. A typo in a card id would silently watch the wrong card,
// so the seed data is pinned here.
test("danWatchFavorites covers the eight scanner cards with the right grades and prints", () => {
  assert.equal(DAN_WATCHES.length, 8);
  assert.deepEqual(
    DAN_WATCHES.map((watch) => watch.cardId),
    ["ex8-22", "ex10-111", "ecard1-9", "dpp-DP38", "dpp-DP47", "ja-VS1-091", "ex10-112", "ex11-4"],
  );
  const favorites = danWatchFavorites();
  assert.equal(favorites.length, 19);
  // Reverse holo only for Rayquaza #22 and Espeon #4/113.
  assert.deepEqual(
    favorites.filter((favorite) => favorite.cardId === "ex8-22"),
    [
      { cardId: "ex8-22", printSlug: "reverse-holo", grade: "8" },
      { cardId: "ex8-22", printSlug: "reverse-holo", grade: "8.5" },
    ],
  );
  assert.deepEqual(
    favorites.filter((favorite) => favorite.cardId === "ex11-4").map((favorite) => favorite.grade),
    ["8", "8.5", "9"],
  );
  assert.ok(favorites.filter((favorite) => favorite.cardId === "ex11-4").every((favorite) => favorite.printSlug === "reverse-holo"));
  // Dragonite holo only: both holo prints, never reverse holo.
  assert.deepEqual(
    favorites
      .filter((favorite) => favorite.cardId === "ecard1-9")
      .map((favorite) => `${favorite.printSlug} PSA ${favorite.grade}`)
      .sort(),
    ["1st-edition-holo PSA 8", "1st-edition-holo PSA 8.5", "holo PSA 8", "holo PSA 8.5"],
  );
  // No favorite watches a price cap — Umbreon's range is a note, not a filter.
  assert.ok(favorites.every((favorite) => favorite.grade === "8" || favorite.grade === "8.5" || favorite.grade === "9"));
});

test("danWatchSearches is one search per favorite, with the Umbreon range in the name", () => {
  const searches = danWatchSearches();
  const favorites = danWatchFavorites();
  assert.equal(searches.length, favorites.length);
  for (const favorite of favorites) {
    assert.ok(
      searches.some(
        (search) => search.cardId === favorite.cardId && search.printSlug === favorite.printSlug && search.grade === favorite.grade,
      ),
      `missing search for ${favorite.cardId} ${favorite.printSlug} PSA ${favorite.grade}`,
    );
  }
  const umbreon = searches.filter((search) => search.cardId === "ex10-112");
  assert.equal(umbreon.length, 2);
  assert.ok(umbreon.every((search) => search.name.includes("$2,000–$2,500 range")));
});
