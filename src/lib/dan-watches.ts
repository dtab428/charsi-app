/**
 * Dan's own watches (Dec 25 ~00:04am): the eight cards the hourly
 * scanner in chat watches for him, as Charsi watches — same cards,
 * same grades, same print rules. Delivery is Discord DM (his
 * preference, on by default); new listing or new sale, on Charsi or
 * eBay, with the previous-sale comparison on sale alerts. Cadence:
 * 15-minute eBay checks (the fast lane), instant for anything
 * Discord-sourced.
 *
 * Print rules, from the scanner: Rayquaza Deoxys #22 and Espeon
 * #4/113 are reverse holo ONLY; Dragonite Expedition is regular holo
 * only (both 1st-edition and unlimited holo — two print slugs).
 * Everything else watches every print (printSlug '').
 *
 * Umbreon ex #112 has Dan's $2,000–$2,500 range: flag in-range, note
 * above-range, auctions flagged regardless. That is why the seed sets
 * NO max-price cap on it — a cap would silently drop above-range
 * Buy It Now listings. The range rides in the saved-search name
 * instead, and every alert body carries the actual price.
 *
 * Card ids were resolved against the catalog Dec 25 (see the seed
 * script's notes): ex8-22 is plain "Rayquaza" #22 (not ex #102),
 * ex10-111 Tyranitar ex, ecard1-9 Dragonite (not #43), dpp-DP38 /
 * dpp-DP47, ja-VS1-091 Karen's Umbreon (Japanese name, so the saved
 * search is card-scoped with an empty query), ex10-112 Umbreon ex,
 * ex11-4 Espeon δ (Delta Species, not Unseen Forces).
 */

export type DanWatch = {
  /** Catalog card id. */
  cardId: string;
  /** Name for the saved-search label. */
  name: string;
  /** Print slugs to watch; [''] watches every print. */
  prints: string[];
  /** PSA grades to watch. */
  grades: string[];
  /** Note carried into the saved-search name, e.g. a price range. */
  note?: string;
};

export const DAN_WATCHES: DanWatch[] = [
  { cardId: "ex8-22", name: "Rayquaza Deoxys #22 reverse holo", prints: ["reverse-holo"], grades: ["8", "8.5"] },
  { cardId: "ex10-111", name: "Tyranitar ex #111", prints: [""], grades: ["8", "8.5"] },
  { cardId: "ecard1-9", name: "Dragonite Expedition #9 holo", prints: ["holo", "1st-edition-holo"], grades: ["8", "8.5"] },
  { cardId: "dpp-DP38", name: "Giratina LV.X DP38", prints: [""], grades: ["8", "8.5"] },
  { cardId: "dpp-DP47", name: "Rayquaza C LV.X DP47", prints: [""], grades: ["8", "8.5"] },
  { cardId: "ja-VS1-091", name: "Karen's Umbreon (Japanese VS)", prints: [""], grades: ["8", "8.5"] },
  { cardId: "ex10-112", name: "Umbreon ex #112", prints: [""], grades: ["8", "8.5"], note: "$2,000–$2,500 range" },
  { cardId: "ex11-4", name: "Espeon #4/113 reverse holo", prints: ["reverse-holo"], grades: ["8", "8.5", "9"] },
];

/** One favorite per (card, print, grade): 19 total. */
export function danWatchFavorites(): { cardId: string; printSlug: string; grade: string }[] {
  return DAN_WATCHES.flatMap((watch) =>
    watch.prints.flatMap((printSlug) => watch.grades.map((grade) => ({ cardId: watch.cardId, printSlug, grade }))),
  );
}

/** One saved search per (card, print, grade): 19 total, names carry the grade, print, and range note. */
export function danWatchSearches(): { cardId: string; printSlug: string; grade: string; name: string }[] {
  return DAN_WATCHES.flatMap((watch) =>
    watch.prints.flatMap((printSlug) =>
      watch.grades.map((grade) => {
        const parts = [watch.name, `PSA ${grade}`];
        if (printSlug) parts.push(printSlug);
        if (watch.note) parts.push(watch.note);
        return { cardId: watch.cardId, printSlug, grade, name: parts.join(" · ") };
      }),
    ),
  );
}
