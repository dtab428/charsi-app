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
 * Buy It Now listings. The range rides in the watch note, and every
 * alert body carries the actual price.
 *
 * Saved searches are gone (Dec 25, ~02:53am — the wishlist is the
 * only watch): the favorites below are the whole watch list, and the
 * seed script removes the 19 saved searches that used to duplicate
 * them instead of creating new ones.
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
  /** Human label for the watch. */
  name: string;
  /** Print slugs to watch; [''] watches every print. */
  prints: string[];
  /** PSA grades to watch. */
  grades: string[];
  /** Note carried with the watch, e.g. a price range. */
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
