/**
 * Image fallback for Japanese cards that TCGdex has no art for.
 *
 * TCGdex only ships images for 2022-and-later Japanese sets (about 4,010
 * of 13,362 cards). For the rest, Limitless TCG hosts scans of the same
 * Japanese prints, and its CDN URL follows a fixed pattern:
 *   https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/tpc/{SET}/{SET}_{NUM}_R_JP_LG.png
 * with the collector number unpadded. Verified Dec 8 2026 from Limitless
 * pages: M6a/77 (30th Celebration Umbreon) and SM2K/1 (a Common
 * Bellsprout, so the _R_ segment is constant across rarities, not a
 * rarity code). Limitless's Japanese database starts at Black & White
 * (released 2010-12-17), so pre-BW cards get no fallback and stay name
 * tiles. The pattern is best-effort: CardPicture gives up to the name
 * tile when every URL in its chain fails, so a set whose code or
 * numbering differs on Limitless degrades instead of breaking.
 *
 * Curated one-off scans (Bulbapedia archive URLs verified by hand) do not
 * live here — they go in the "images" map in data/catalog/ja-aliases.json
 * and are applied by scripts/build-catalog-ja.py.
 */
const LIMITLESS_CDN = "https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/tpc";
// First Japanese set Limitless carries (Black Collection, 2010-12-17).
const LIMITLESS_JA_EARLIEST = "2010-12-17";

export function limitlessJaImageUrl(input: { setCode: string; number: string; releaseDate: string }): string | null {
  const { setCode, number, releaseDate } = input;
  if (!setCode || !/^[A-Za-z0-9]+$/.test(setCode)) return null;
  if (!/^\d+$/.test(number)) return null;
  if (!releaseDate || releaseDate < LIMITLESS_JA_EARLIEST) return null;
  const num = String(parseInt(number, 10));
  return `${LIMITLESS_CDN}/${setCode}/${setCode}_${num}_R_JP_LG.png`;
}
