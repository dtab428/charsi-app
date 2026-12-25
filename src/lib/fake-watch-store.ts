import { dbOne, dbQuery, isDbNotSetupError } from "./db";
import type { FakeWatchEntryInput } from "./fake-watch";

/**
 * Fake Watch — storage (migration 040).
 *
 * Every reader degrades to an empty result when the migration is
 * not applied yet (missing table/column), so the site keeps working
 * until Dan pastes the migration into Neon — the same pattern as
 * the rest of the Discord store code. Nothing here is imported by
 * client code.
 */

export type FakeWatchEntry = FakeWatchEntryInput & {
  id: number;
  createdAt: string;
  updatedAt: string;
};

type FakeWatchRow = {
  id: number;
  ebay_item_id: string | null;
  card_name: string;
  set_name: string | null;
  claimed_grade: string | null;
  seller_name: string | null;
  price_cents: number | null;
  price_currency: string;
  spotted_at: Date;
  source: string;
  source_message_id: string | null;
  source_guild_id: string | null;
  source_channel_id: string | null;
  source_url: string | null;
  signals: string[];
  notes: string;
  listing_status: string;
  image_urls: string[];
  created_at: Date;
  updated_at: Date;
};

const ENTRY_COLS = `id, ebay_item_id, card_name, set_name, claimed_grade, seller_name,
  price_cents, price_currency, spotted_at, source, source_message_id,
  source_guild_id, source_channel_id, source_url, signals, notes,
  listing_status, image_urls, created_at, updated_at`;

function toEntry(row: FakeWatchRow): FakeWatchEntry {
  return {
    id: row.id,
    ebayItemId: row.ebay_item_id,
    cardName: row.card_name,
    setName: row.set_name,
    claimedGrade: row.claimed_grade,
    sellerName: row.seller_name,
    priceCents: row.price_cents,
    priceCurrency: row.price_currency ?? "USD",
    spottedAt: new Date(row.spotted_at).toISOString(),
    source: row.source === "discord-fakes-channel" ? "discord-fakes-channel" : "chat",
    sourceMessageId: row.source_message_id,
    sourceGuildId: row.source_guild_id,
    sourceChannelId: row.source_channel_id,
    sourceUrl: row.source_url,
    signals: (row.signals ?? []).filter((signal): signal is FakeWatchEntry["signals"][number] =>
      ["texture", "font", "holo-pattern", "holo-dark", "back-colors", "edge-roundness"].includes(signal),
    ),
    notes: row.notes ?? "",
    listingStatus:
      row.listing_status === "active" || row.listing_status === "ended" || row.listing_status === "gone"
        ? row.listing_status
        : "unknown",
    imageUrls: row.image_urls ?? [],
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/** Newest first — the page is a mini-blog, latest flag on top. */
export async function listFakeWatchEntries(): Promise<FakeWatchEntry[]> {
  try {
    const rows = await dbQuery<FakeWatchRow>(
      `SELECT ${ENTRY_COLS} FROM fake_watch_entries ORDER BY spotted_at DESC, id DESC`,
    );
    return rows.map(toEntry);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/**
 * Insert one entry. Re-posts dedupe: the same eBay item id, or the
 * same Discord source message, returns the existing row instead of
 * a second one. Returns null only when the insert itself fails.
 */
export async function createFakeWatchEntry(input: FakeWatchEntryInput): Promise<FakeWatchEntry | null> {
  const existing = await findFakeWatchEntry(input);
  if (existing) return existing;
  const row = await dbOne<FakeWatchRow>(
    `INSERT INTO fake_watch_entries
       (ebay_item_id, card_name, set_name, claimed_grade, seller_name,
        price_cents, price_currency, spotted_at, source, source_message_id,
        source_guild_id, source_channel_id, source_url, signals, notes,
        listing_status, image_urls)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
     RETURNING ${ENTRY_COLS}`,
    [
      input.ebayItemId,
      input.cardName,
      input.setName,
      input.claimedGrade,
      input.sellerName,
      input.priceCents,
      input.priceCurrency,
      input.spottedAt,
      input.source,
      input.sourceMessageId,
      input.sourceGuildId,
      input.sourceChannelId,
      input.sourceUrl,
      input.signals,
      input.notes,
      input.listingStatus,
      input.imageUrls,
    ],
  );
  return row ? toEntry(row) : null;
}

async function findFakeWatchEntry(input: FakeWatchEntryInput): Promise<FakeWatchEntry | null> {
  try {
    if (input.ebayItemId) {
      const row = await dbOne<FakeWatchRow>(
        `SELECT ${ENTRY_COLS} FROM fake_watch_entries WHERE ebay_item_id = $1`,
        [input.ebayItemId],
      );
      if (row) return toEntry(row);
    }
    if (input.sourceMessageId) {
      const row = await dbOne<FakeWatchRow>(
        `SELECT ${ENTRY_COLS} FROM fake_watch_entries WHERE source_message_id = $1`,
        [input.sourceMessageId],
      );
      if (row) return toEntry(row);
    }
    return null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/** Batch insert for the #fakes-channel seed: creates what is new,
 *  counts what already existed. */
export async function createFakeWatchEntries(
  inputs: FakeWatchEntryInput[],
): Promise<{ created: FakeWatchEntry[]; skipped: number }> {
  const created: FakeWatchEntry[] = [];
  let skipped = 0;
  for (const input of inputs) {
    const existing = await findFakeWatchEntry(input);
    if (existing) {
      skipped += 1;
      continue;
    }
    const row = await createFakeWatchEntry(input);
    if (row) created.push(row);
    else skipped += 1;
  }
  return { created, skipped };
}
