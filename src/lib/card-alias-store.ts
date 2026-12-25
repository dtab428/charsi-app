import { dbQuery, isDbNotSetupError } from "./db";
import { SEEDED_ALIASES, type CardAlias } from "./card-aliases";

/**
 * Server-only loader for the card_aliases table (migration 041).
 * Never imported from client components — it pulls in the pg pool.
 *
 * The DB is the durable store of record for community nicknames; the
 * seed in card-aliases.ts mirrors it exactly. Verified DB rows win
 * over the seed on the same normalized nickname; the seed fills any
 * gap. Until migration 041 is applied — or when there is no database
 * at all — the seed is the whole list, so search never breaks.
 */

type AliasRow = {
  alias: string;
  alias_normalized: string;
  card_id: string;
  source: string;
  verified: boolean;
};

let cached: Promise<CardAlias[]> | null = null;

export function loadCardAliases(): Promise<CardAlias[]> {
  if (!cached) {
    cached = (async (): Promise<CardAlias[]> => {
      try {
        const rows = await dbQuery<AliasRow>(
          "SELECT alias, alias_normalized, card_id, source, verified FROM card_aliases WHERE verified = TRUE",
        );
        const byKey = new Map(SEEDED_ALIASES.map((entry) => [entry.aliasNormalized, entry]));
        for (const row of rows) {
          const key = (row.alias_normalized ?? "").trim();
          if (!key || !row.card_id) continue;
          byKey.set(key, {
            alias: row.alias,
            aliasNormalized: key,
            cardId: row.card_id,
            source: row.source ?? "community",
            verified: true,
          });
        }
        return [...byKey.values()];
      } catch (error) {
        // Missing table (migration not applied yet) or no database:
        // the seed is the list. Any other error degrades the same way
        // rather than failing a search.
        if (isDbNotSetupError(error) || error instanceof Error) return [...SEEDED_ALIASES];
        return [...SEEDED_ALIASES];
      }
    })();
  }
  return cached;
}
