import { dbOne, dbQuery, isDbNotSetupError } from "./db";

/**
 * Server digests — storage (spec §27, slice 24).
 *
 * One row per server per period (migration 032). Every reader degrades
 * to an empty result when the migration is not applied yet (missing
 * table/column), so the site keeps working until Dan pastes the
 * migration into Neon — the same pattern as the rest of the Discord
 * store code. Nothing here is imported by client code.
 */

export type DigestPeriod = "daily" | "weekly" | "monthly";

export type DigestHighlightKind = "first-ever" | "top-listing" | "top-sale" | "most-discussed";

export type DigestHighlight = {
  kind: DigestHighlightKind;
  title: string;
  detail: string;
  messageId: string | null;
  channelId: string | null;
  authorId: string | null;
  authorName: string | null;
  listingId: string | null;
};

export type DigestNote = {
  text: string;
  messageId: string | null;
  channelId: string | null;
};

export type DigestStats = {
  messages: number;
  channels: number;
  newListings: number;
  soldListings: number;
};

export type ServerDigest = {
  id: number;
  guildId: string;
  period: DigestPeriod;
  periodStart: string;
  periodEnd: string;
  summary: string;
  highlights: DigestHighlight[];
  notes: DigestNote[];
  stats: DigestStats;
  generatedAt: string;
};

/** A pulled Discord message as the digest sees it. */
export type DigestMessage = {
  messageId: string;
  channelId: string;
  authorId: string;
  authorName: string | null;
  listingId: string | null;
  status: string;
  messageText: string;
  createdAt: string;
};

/** A listing from this server inside a digest window. */
export type DigestListing = {
  id: string;
  cardId: string;
  printSlug: string;
  kind: string;
  company: string | null;
  grade: string | null;
  priceCents: number;
  status: string;
  sellerName: string;
  sourceMessageId: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Link back to the original Discord message — every digest claim carries one. */
export function discordMessageUrl(guildId: string, channelId: string, messageId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}

/**
 * The true post time of a Discord message, from its snowflake id:
 * milliseconds since the Discord epoch (2015-01-01). The pull records
 * when it *imported* the message, which lags the post by up to 15
 * minutes; the snowflake is the post itself. Null when the id is not
 * a snowflake.
 */
export function snowflakeTime(messageId: string): Date | null {
  if (!/^\d{17,20}$/.test(messageId)) return null;
  try {
    const ms = Number((BigInt(messageId) >> BigInt(22)) + BigInt(1420070400000));
    const date = new Date(ms);
    return Number.isFinite(date.getTime()) ? date : null;
  } catch {
    return null;
  }
}

function toDigest(row: {
  id: number;
  guild_id: string;
  period: string;
  period_start: Date | string;
  period_end: Date | string;
  summary: string;
  highlights: unknown;
  notes: unknown;
  stats: unknown;
  generated_at: Date | string;
}): ServerDigest {
  const asDate = (value: Date | string): string =>
    value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  const asArray = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
  const stats = (value: unknown): DigestStats => {
    const record = (value ?? {}) as Partial<DigestStats>;
    return {
      messages: record.messages ?? 0,
      channels: record.channels ?? 0,
      newListings: record.newListings ?? 0,
      soldListings: record.soldListings ?? 0,
    };
  };
  return {
    id: row.id,
    guildId: row.guild_id,
    period: row.period as DigestPeriod,
    periodStart: asDate(row.period_start),
    periodEnd: asDate(row.period_end),
    summary: row.summary,
    highlights: asArray<DigestHighlight>(row.highlights),
    notes: asArray<DigestNote>(row.notes),
    stats: stats(row.stats),
    generatedAt: row.generated_at instanceof Date ? row.generated_at.toISOString() : String(row.generated_at),
  };
}

const DIGEST_COLS =
  "id, guild_id, period, period_start, period_end, summary, highlights, notes, stats, generated_at";

/** Latest digest of one period for one server, newest first. */
export async function getLatestDigest(guildId: string, period: DigestPeriod): Promise<ServerDigest | null> {
  try {
    const row = await dbOne<Parameters<typeof toDigest>[0]>(
      `SELECT ${DIGEST_COLS} FROM server_digests WHERE guild_id = $1 AND period = $2 ORDER BY period_start DESC LIMIT 1`,
      [guildId, period],
    );
    return row ? toDigest(row) : null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/** One archived digest: a server + period + window start. */
export async function getDigest(
  guildId: string,
  period: DigestPeriod,
  periodStart: string,
): Promise<ServerDigest | null> {
  try {
    const row = await dbOne<Parameters<typeof toDigest>[0]>(
      `SELECT ${DIGEST_COLS} FROM server_digests WHERE guild_id = $1 AND period = $2 AND period_start = $3 LIMIT 1`,
      [guildId, period, periodStart],
    );
    return row ? toDigest(row) : null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/** Latest digest of any period for one server — the digests index row. */
export async function getLatestDigestAny(guildId: string): Promise<ServerDigest | null> {
  try {
    const row = await dbOne<Parameters<typeof toDigest>[0]>(
      `SELECT ${DIGEST_COLS} FROM server_digests WHERE guild_id = $1 ORDER BY generated_at DESC LIMIT 1`,
      [guildId],
    );
    return row ? toDigest(row) : null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/** Archive for one server + period, newest first. */
export async function listDigests(
  guildId: string,
  period: DigestPeriod,
  limit = 12,
): Promise<ServerDigest[]> {
  const capped = Math.max(1, Math.min(52, limit));
  try {
    const rows = await dbQuery<Parameters<typeof toDigest>[0]>(
      `SELECT ${DIGEST_COLS} FROM server_digests WHERE guild_id = $1 AND period = $2 ORDER BY period_start DESC LIMIT $3`,
      [guildId, period, capped],
    );
    return rows.map(toDigest);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/**
 * Store one generated digest. Idempotent: a second save for the same
 * server + period + start is a no-op returning the stored row, so the
 * daily cron and the on-demand page backfill can never double-generate.
 */
export async function saveDigest(input: {
  guildId: string;
  period: DigestPeriod;
  periodStart: string;
  periodEnd: string;
  summary: string;
  highlights: DigestHighlight[];
  notes: DigestNote[];
  stats: DigestStats;
}): Promise<ServerDigest | null> {
  try {
    const row = await dbOne<Parameters<typeof toDigest>[0]>(
      `INSERT INTO server_digests (guild_id, period, period_start, period_end, summary, highlights, notes, stats)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (guild_id, period, period_start) DO NOTHING
       RETURNING ${DIGEST_COLS}`,
      [
        input.guildId,
        input.period,
        input.periodStart,
        input.periodEnd,
        input.summary,
        JSON.stringify(input.highlights),
        JSON.stringify(input.notes),
        JSON.stringify(input.stats),
      ],
    );
    if (row) return toDigest(row);
    return getLatestDigest(input.guildId, input.period);
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * Overwrite the stored digest for a server + period + start — the
 * manual "Check again" refresh. Same row as saveDigest, but a second
 * write replaces the summary/highlights/notes/stats instead of
 * no-op-ing: a refresh that found new posts must show the new digest,
 * not the stale one. The cron/page path keeps using saveDigest, so a
 * re-run there can never clobber a good digest. generated_at moves to
 * now() so the next refresh can tell what is new since this one.
 */
export async function replaceDigest(input: {
  guildId: string;
  period: DigestPeriod;
  periodStart: string;
  periodEnd: string;
  summary: string;
  highlights: DigestHighlight[];
  notes: DigestNote[];
  stats: DigestStats;
}): Promise<ServerDigest | null> {
  try {
    const row = await dbOne<Parameters<typeof toDigest>[0]>(
      `INSERT INTO server_digests (guild_id, period, period_start, period_end, summary, highlights, notes, stats)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (guild_id, period, period_start) DO UPDATE SET
         period_end = EXCLUDED.period_end,
         summary = EXCLUDED.summary,
         highlights = EXCLUDED.highlights,
         notes = EXCLUDED.notes,
         stats = EXCLUDED.stats,
         generated_at = now()
       RETURNING ${DIGEST_COLS}`,
      [
        input.guildId,
        input.period,
        input.periodStart,
        input.periodEnd,
        input.summary,
        JSON.stringify(input.highlights),
        JSON.stringify(input.notes),
        JSON.stringify(input.stats),
      ],
    );
    if (row) return toDigest(row);
    return getLatestDigest(input.guildId, input.period);
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

const IMPORT_COLS_WITH_NAME =
  "message_id, channel_id, author_id, author_name, listing_id, status, message_text, created_at";
const IMPORT_COLS = "message_id, channel_id, author_id, listing_id, status, message_text, created_at";

function toDigestMessage(row: {
  message_id: string;
  channel_id: string;
  author_id: string;
  author_name?: string | null;
  listing_id: string | null;
  status: string;
  message_text: string;
  created_at: Date | string;
}): DigestMessage {
  return {
    messageId: row.message_id,
    channelId: row.channel_id,
    authorId: row.author_id,
    authorName: row.author_name ?? null,
    listingId: row.listing_id,
    status: row.status,
    messageText: row.message_text,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

/**
 * Every message the pull ingested for one server inside a window,
 * oldest first. The window is on the import time (the pull runs every
 * 15 minutes, so it lags the post by at most that); the true post time
 * comes from the snowflake when displayed. Skipped posts are included
 * — the digest covers the whole server, not just the posts that became
 * listings (§27).
 */
export async function listRecentImports(
  guildId: string,
  since: Date,
  until: Date,
  limit = 500,
): Promise<DigestMessage[]> {
  const capped = Math.max(1, Math.min(1000, limit));
  const select = async (cols: string) =>
    dbQuery<{
      message_id: string;
      channel_id: string;
      author_id: string;
      author_name?: string | null;
      listing_id: string | null;
      status: string;
      message_text: string;
      created_at: Date;
    }>(
      `SELECT ${cols} FROM discord_imports
        WHERE guild_id = $1 AND created_at >= $2 AND created_at < $3
        ORDER BY created_at ASC LIMIT $4`,
      [guildId, since.toISOString(), until.toISOString(), capped],
    );
  try {
    const rows = await select(IMPORT_COLS_WITH_NAME);
    return rows.map((row) => toDigestMessage(row));
  } catch (error) {
    if (!isDbNotSetupError(error)) throw error;
    // The author_name column does not exist yet (migration 032 not
    // applied): the messages still list, just without author names.
    try {
      const rows = await select(IMPORT_COLS);
      return rows.map((row) => toDigestMessage(row));
    } catch (retryError) {
      if (isDbNotSetupError(retryError)) return [];
      throw retryError;
    }
  }
}

/**
 * Listings from this server inside a window: created in the window and
 * visible (not drafts), plus listings marked sold in the window (by
 * updated_at — there is no sold_at column, so an edit in the window
 * also counts; the digest only ever claims "sold" for status='sold'
 * rows). Drafts are excluded: an unreviewed draft is not a public
 * listing yet.
 */
export async function listGuildListingsInWindow(
  guildId: string,
  since: Date,
  until: Date,
  limit = 100,
): Promise<DigestListing[]> {
  const capped = Math.max(1, Math.min(200, limit));
  try {
    const rows = await dbQuery<{
      id: string;
      card_id: string;
      print_slug: string;
      kind: string;
      company: string | null;
      grade: string | null;
      price_cents: number;
      status: string;
      seller_name: string;
      source_message_id: string | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, card_id, print_slug, kind, company, grade, price_cents, status,
              seller_name, source_message_id, created_at, updated_at
         FROM listings
        WHERE source_guild_id = $1
          AND ((created_at >= $2 AND created_at < $3 AND status <> 'draft')
            OR (status = 'sold' AND updated_at >= $2 AND updated_at < $3))
        ORDER BY created_at DESC LIMIT $4`,
      [guildId, since.toISOString(), until.toISOString(), capped],
    );
    return rows.map((row) => ({
      id: row.id,
      cardId: row.card_id,
      printSlug: row.print_slug,
      kind: row.kind,
      company: row.company,
      grade: row.grade,
      priceCents: row.price_cents,
      status: row.status,
      sellerName: row.seller_name,
      sourceMessageId: row.source_message_id,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
    }));
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/**
 * First-ever check (§27): has this server ever posted this exact card
 * + kind + company + grade before `before`? "Posted" means an import
 * linked to a listing — a draft that never published still counts as
 * posted, because the card was in the server. Null company/grade
 * matches null (IS NOT DISTINCT FROM).
 */
export async function hasEarlierListing(
  guildId: string,
  cardId: string,
  kind: string,
  company: string | null,
  grade: string | null,
  before: Date,
): Promise<boolean> {
  try {
    const row = await dbOne<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM discord_imports i
           JOIN listings l ON l.id = i.listing_id
          WHERE i.guild_id = $1 AND l.card_id = $2 AND l.kind = $3
            AND l.company IS NOT DISTINCT FROM $4
            AND l.grade IS NOT DISTINCT FROM $5
            AND i.created_at < $6
       ) AS exists`,
      [guildId, cardId, kind, company, grade, before.toISOString()],
    );
    return row?.exists ?? false;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** Escape one word for a LIKE pattern: % _ and \ match literally. */
export function escapeLikeWord(word: string): string {
  return word.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

/** LIKE pattern for content search: every word must appear, any order. Null for queries too short to search (under 2 characters) or empty. */
export function buildSearchPattern(query: string): { pattern: string; words: string[] } | null {
  const trimmed = query.trim();
  if (trimmed.length < 2) return null;
  const words = trimmed
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word.length > 0)
    .slice(0, 6);
  if (words.length === 0) return null;
  const pattern = words.map((word) => `%${escapeLikeWord(word)}%`).join("");
  return { pattern, words };
}

export type ContentSearchResult = DigestMessage & {
  messageUrl: string;
};

/**
 * Discord-content search (§27): a query returns actual things said in
 * this server — posts, discussions, callouts — with channel, author,
 * time and a link back to the message. Every word must appear in the
 * post text (ILIKE); newest first. This is the content half of the
 * search box whose listings half is §26 (not built yet); the two modes
 * merge when that lands.
 */
export async function searchDiscordContent(
  guildId: string,
  query: string,
  limit = 20,
): Promise<ContentSearchResult[]> {
  const trimmed = query.trim().slice(0, 100);
  if (trimmed.length < 2) return [];
  const capped = Math.max(1, Math.min(50, limit));
  const built = buildSearchPattern(trimmed);
  if (!built) return [];
  const { words } = built;
  const clauses = words.map((_, index) => `message_text ILIKE $${index + 2} ESCAPE '\\'`);
  const params: unknown[] = [guildId, ...words.map((word) => `%${escapeLikeWord(word)}%`), capped];
  const select = async (cols: string) =>
    dbQuery<{
      message_id: string;
      channel_id: string;
      author_id: string;
      author_name?: string | null;
      listing_id: string | null;
      status: string;
      message_text: string;
      created_at: Date;
    }>(
      `SELECT ${cols} FROM discord_imports
        WHERE guild_id = $1 AND ${clauses.join(" AND ")}
        ORDER BY created_at DESC LIMIT $${params.length}`,
      params,
    );
  try {
    const rows = await select(IMPORT_COLS_WITH_NAME);
    return rows.map((row) => {
      const message = toDigestMessage(row);
      return { ...message, messageUrl: discordMessageUrl(guildId, message.channelId, message.messageId) };
    });
  } catch (error) {
    if (!isDbNotSetupError(error)) throw error;
    try {
      const rows = await select(IMPORT_COLS);
      return rows.map((row) => {
        const message = toDigestMessage(row);
        return { ...message, messageUrl: discordMessageUrl(guildId, message.channelId, message.messageId) };
      });
    } catch (retryError) {
      if (isDbNotSetupError(retryError)) return [];
      throw retryError;
    }
  }
}
