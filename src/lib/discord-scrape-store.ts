import { dbOne, dbQuery, isDbNotSetupError } from "./db";

/**
 * Server-only data access for the Discord channel scrape (slice 7).
 * Routes and the pull cron call these; nothing here is imported by
 * client code. Every function degrades to an empty result when
 * migration 011 is not applied yet (missing table/column), so the
 * site keeps working until Dan pastes the migration into Neon — the
 * same pattern as the auction code with a missing migration 008.
 */

export type ScrapedChannel = {
  guildId: string;
  channelId: string;
  kind: string;
  lastMessageId: string | null;
};

export type DiscordServer = {
  guildId: string;
  name: string;
};

export type DiscordImportRow = {
  messageId: string;
  guildId: string;
  channelId: string;
  authorId: string;
  listingId: string | null;
  status: string;
  messageText: string;
  createdAt: string;
  /** The author's collection entry the draft was pre-filled from (slice 8, migration 015); null when the author doesn't own the card. */
  collectionEntryId: string | null;
};

/** Channels the bot may pull, in servers that opted in. */
export async function listEnabledChannels(): Promise<ScrapedChannel[]> {
  try {
    const rows = await dbQuery<{
      guild_id: string;
      channel_id: string;
      kind: string;
      last_message_id: string | null;
    }>(
      `SELECT c.guild_id, c.channel_id, c.kind, c.last_message_id
         FROM discord_channels c
         JOIN discord_servers s ON s.guild_id = c.guild_id
        WHERE c.enabled AND s.enabled
        ORDER BY c.guild_id, c.channel_id`,
    );
    return rows.map((row) => ({ guildId: row.guild_id, channelId: row.channel_id, kind: row.kind, lastMessageId: row.last_message_id }));
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** Servers the bot is in and allowed to scrape, for the marketplace filter. */
export async function listDiscordServers(): Promise<DiscordServer[]> {
  try {
    const rows = await dbQuery<{ guild_id: string; name: string }>(
      `SELECT guild_id, name FROM discord_servers WHERE enabled ORDER BY name`,
    );
    return rows.map((row) => ({ guildId: row.guild_id, name: row.name }));
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** Message ids already pulled for one channel — the dedupe set for a run. */
export async function listImportedMessageIds(channelId: string): Promise<Set<string>> {
  try {
    const rows = await dbQuery<{ message_id: string }>(`SELECT message_id FROM discord_imports WHERE channel_id = $1`, [channelId]);
    return new Set(rows.map((row) => row.message_id));
  } catch (error) {
    if (isDbNotSetupError(error)) return new Set();
    throw error;
  }
}

/**
 * Record one pulled message. Returns false when the message was already
 * recorded (the unique index is the second dedupe layer, for races).
 * `status` is 'draft' when a draft listing was created, 'skipped' when
 * the post named no card or no price, 'failed' when drafting threw.
 */
export async function recordImport(input: {
  messageId: string;
  guildId: string;
  channelId: string;
  authorId: string;
  listingId: string | null;
  status: "draft" | "published" | "skipped" | "failed";
  messageText: string;
  /** Slice 8: the matched collection entry, when the draft was pre-filled from the author's collection. */
  collectionEntryId?: string | null;
}): Promise<boolean> {
  const values: unknown[] = [input.messageId, input.guildId, input.channelId, input.authorId, input.listingId, input.status, input.messageText];
  try {
    const row = await dbOne<{ message_id: string }>(
      `INSERT INTO discord_imports (message_id, guild_id, channel_id, author_id, listing_id, status, message_text, collection_entry_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (message_id) DO NOTHING
       RETURNING message_id`,
      [...values, input.collectionEntryId ?? null],
    );
    return row !== null;
  } catch (error) {
    if (!isDbNotSetupError(error)) throw error;
    // The collection_entry_id column does not exist yet (migration 015
    // not applied): record without it so the dedupe still lands.
    try {
      const row = await dbOne<{ message_id: string }>(
        `INSERT INTO discord_imports (message_id, guild_id, channel_id, author_id, listing_id, status, message_text)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (message_id) DO NOTHING
         RETURNING message_id`,
        values,
      );
      return row !== null;
    } catch (retryError) {
      if (isDbNotSetupError(retryError)) return false;
      throw retryError;
    }
  }
}

/**
 * Advance a channel's high-water mark. Only moves forward: the mark is
 * the newest message id the pull has looked at, so each run only reads
 * what arrived since.
 */
export async function markChannelSeen(channelId: string, lastMessageId: string): Promise<void> {
  if (!/^\d{17,20}$/.test(lastMessageId)) return;
  try {
    const current = await dbOne<{ last_message_id: string | null }>(`SELECT last_message_id FROM discord_channels WHERE channel_id = $1`, [channelId]);
    if (!current) return;
    const oldId = current.last_message_id;
    if (oldId && /^\d{17,20}$/.test(oldId) && BigInt(lastMessageId) <= BigInt(oldId)) return;
    await dbQuery(`UPDATE discord_channels SET last_message_id = $2 WHERE channel_id = $1`, [channelId, lastMessageId]);
  } catch (error) {
    if (isDbNotSetupError(error)) return;
    throw error;
  }
}

/** The viewer's own Discord drafts, newest first — the Trades tab section. Only the author ever sees their drafts. */
export async function listViewerDiscordDrafts(viewerId: string, limit = 10): Promise<DiscordImportRow[]> {
  const capped = Math.max(1, Math.min(50, limit));
  const toRow = (row: {
    message_id: string;
    guild_id: string;
    channel_id: string;
    author_id: string;
    listing_id: string | null;
    status: string;
    message_text: string;
    collection_entry_id?: string | null;
    created_at: Date;
  }): DiscordImportRow => ({
    messageId: row.message_id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    authorId: row.author_id,
    listingId: row.listing_id,
    status: row.status,
    messageText: row.message_text,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    collectionEntryId: row.collection_entry_id ?? null,
  });
  try {
    const rows = await dbQuery<Parameters<typeof toRow>[0]>(
      `SELECT message_id, guild_id, channel_id, author_id, listing_id, status, message_text, collection_entry_id, created_at
         FROM discord_imports
        WHERE author_id = $1 AND status = 'draft' AND listing_id IS NOT NULL
        ORDER BY created_at DESC
        LIMIT $2`,
      [viewerId, capped],
    );
    return rows.map(toRow);
  } catch (error) {
    if (!isDbNotSetupError(error)) throw error;
    // The collection_entry_id column does not exist yet (migration 015
    // not applied): the drafts still list, just without the match flag.
    try {
      const rows = await dbQuery<Parameters<typeof toRow>[0]>(
        `SELECT message_id, guild_id, channel_id, author_id, listing_id, status, message_text, created_at
           FROM discord_imports
          WHERE author_id = $1 AND status = 'draft' AND listing_id IS NOT NULL
          ORDER BY created_at DESC
          LIMIT $2`,
        [viewerId, capped],
      );
      return rows.map(toRow);
    } catch (retryError) {
      if (isDbNotSetupError(retryError)) return [];
      throw retryError;
    }
  }
}
