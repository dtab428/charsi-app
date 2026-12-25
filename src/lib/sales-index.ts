import { getCatalog } from "./catalog";
import { compInputFromRow, compSummary, COMP_WINDOW_DAYS, medianCentsOf } from "./comp-engine";
import { DatabaseUnavailableError, dbQuery, isDbNotSetupError } from "./db";
import { PRICE_SALE_COLS, PRICE_SALE_COLS_LEGACY, type PriceSaleRow } from "./price-history";

/**
 * Set / character indices (slice 18C, spec §34.7): an index is just an
 * aggregate of its cards' recorded sales — the same rows the comp
 * engine prices, no separate data, the same as Cardboard Terminal's
 * index lines. One index value per grade scope (exact card + grade
 * only, never blended, never raw vs graded): the median of the cards'
 * comp estimates. A card whose own sales disagree by multiples
 * contributes no median (§34.4 hides it there), so it cannot anchor
 * the index either.
 *
 * The pure aggregate is tested without a database; the DB getters
 * below are thin wrappers over price_sales.
 */

export type IndexSummary = {
  /** Cards in the index, priced or not. */
  cardCount: number;
  /** Cards with a comp estimate behind the index value. */
  pricedCardCount: number;
  /** Usable recorded sales behind all the cards' estimates. */
  saleCount: number;
  /** Median of the cards' comp estimates, cents, or null when no card prices. */
  medianCents: number | null;
  lowCents: number | null;
  highCents: number | null;
  /** Fewer than 3 priced cards — the index is a hint, not a price. */
  thinMarket: boolean;
};

/** Pure: the index value from per-card comp medians. Null when no card has an estimate — an index of unpriced cards is not an index. */
export function aggregateIndex(cards: { cardId: string; medianCents: number | null; saleCount: number }[]): IndexSummary | null {
  if (cards.length === 0) return null;
  const priced = cards.filter((card) => card.medianCents != null && card.medianCents > 0);
  if (priced.length === 0) return null;
  const medians = priced.map((card) => card.medianCents as number);
  const sorted = [...medians].sort((a, b) => a - b);
  return {
    cardCount: cards.length,
    pricedCardCount: priced.length,
    saleCount: cards.reduce((sum, card) => sum + (card.saleCount || 0), 0),
    medianCents: medianCentsOf(medians),
    lowCents: sorted[0] ?? null,
    highCents: sorted[sorted.length - 1] ?? null,
    thinMarket: priced.length < 3,
  };
}

/**
 * Pure: the index from stored sale rows grouped by card — each card's
 * comp summary (same window, same hide-estimate rule) feeds the
 * aggregate. `rowsByCard` is keyed by card id; rows of other scopes
 * are ignored by the comp summary's grade-scope filter.
 */
export function indexSummaryFromRows(rowsByCard: Map<string, PriceSaleRow[]>, scope: string, asOf = new Date()): IndexSummary | null {
  const cards: { cardId: string; medianCents: number | null; saleCount: number }[] = [];
  for (const [cardId, rows] of rowsByCard) {
    const inputs = rows.map((row) => compInputFromRow(row)).filter((input): input is NonNullable<typeof input> => input !== null);
    const summary = compSummary(inputs, scope, asOf);
    cards.push({ cardId, medianCents: summary.medianCents, saleCount: summary.saleCount });
  }
  return aggregateIndex(cards);
}

/** Outer safety bound on how many cards one index read covers — a set can hold 200+ cards, and the read stays one query either way. */
const MAX_INDEX_CARDS = 200;

/**
 * Stored sales for a set of cards + one grade scope, within the
 * 3-year window (§34.5). A missing table or missing database answers
 * [] — the index simply has nothing to aggregate yet. A pre-025
 * database reads the legacy columns instead of failing.
 */
export async function getSalesByCardIds(cardIds: string[], scope: string, days = COMP_WINDOW_DAYS): Promise<PriceSaleRow[]> {
  const ids = [...new Set(cardIds.filter(Boolean))].slice(0, MAX_INDEX_CARDS);
  if (ids.length === 0) return [];
  const window = Math.max(1, Math.min(COMP_WINDOW_DAYS, Math.floor(days) || COMP_WINDOW_DAYS));
  try {
    return await dbQuery<PriceSaleRow>(
      `SELECT ${PRICE_SALE_COLS} FROM price_sales
        WHERE card_id = ANY($1::text[]) AND grade_scope = $2
          AND (sold_at IS NULL OR sold_at >= now() - ($3 || ' days')::interval)
        ORDER BY sold_at ASC NULLS LAST, fetched_at ASC`,
      [ids, scope, String(window)],
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return [];
    if (isDbNotSetupError(error)) {
      const code = (error as { code?: unknown }).code;
      if (code === "42703") {
        try {
          return await dbQuery<PriceSaleRow>(
            `SELECT ${PRICE_SALE_COLS_LEGACY} FROM price_sales
              WHERE card_id = ANY($1::text[]) AND grade_scope = $2
                AND (sold_at IS NULL OR sold_at >= now() - ($3 || ' days')::interval)
              ORDER BY sold_at ASC NULLS LAST, fetched_at ASC`,
            [ids, scope, String(window)],
          );
        } catch (fallbackError) {
          if (fallbackError instanceof DatabaseUnavailableError) return [];
          if (isDbNotSetupError(fallbackError)) return [];
          throw fallbackError;
        }
      }
      return [];
    }
    throw error;
  }
}

/** The index for a list of card ids + one grade scope, from stored sales only. Null when no card in the list has a comp estimate. */
export async function indexSummaryForCards(cardIds: string[], scope: string, asOf = new Date()): Promise<IndexSummary | null> {
  const rows = await getSalesByCardIds(cardIds, scope).catch(() => []);
  const byCard = new Map<string, PriceSaleRow[]>();
  for (const cardId of new Set(cardIds.filter(Boolean))) byCard.set(cardId, []);
  for (const row of rows) {
    const list = byCard.get(row.cardId);
    if (list) list.push(row);
  }
  return indexSummaryFromRows(byCard, scope, asOf);
}

/** The index for one set (catalog set id, e.g. "ex10" for Unseen Forces) + one grade scope. */
export async function getSetIndex(setId: string, scope: string, asOf = new Date()): Promise<IndexSummary | null> {
  const catalog = getCatalog();
  const cardIds = catalog.cards.filter((card) => card.set === setId).map((card) => card.id);
  if (cardIds.length === 0) return null;
  return indexSummaryForCards(cardIds, scope, asOf);
}

/** The index for one character (card name, e.g. "Espeon" — every print of that name) + one grade scope. */
export async function getCharacterIndex(cardName: string, scope: string, asOf = new Date()): Promise<IndexSummary | null> {
  const catalog = getCatalog();
  const wanted = cardName.trim().toLowerCase();
  if (!wanted) return null;
  const cardIds = catalog.cards.filter((card) => card.name.toLowerCase() === wanted).map((card) => card.id);
  if (cardIds.length === 0) return null;
  return indexSummaryForCards(cardIds, scope, asOf);
}
