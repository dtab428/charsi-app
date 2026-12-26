import { dbOne, dbQuery, isDbNotSetupError } from "./db";
import { buildWelcomeMessage, sendChannelMessage } from "./discord";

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

/** Message ids already pulled for one channel — the dedupe set for a run.
 * 'failed' rows are NOT in the set: a failed import is retryable, so
 * the next run (or a backfill) re-processes the message instead of
 * treating it as handled. Only draft / published / skipped mark a
 * message done. (Dec 25: failed candidates used to leave no row at
 * all, so this exclusion had nothing to exclude — now that the runner
 * records 'failed' rows, the exclusion is what keeps them retryable.) */
export async function listImportedMessageIds(channelId: string): Promise<Set<string>> {
  try {
    const rows = await dbQuery<{ message_id: string }>(`SELECT message_id FROM discord_imports WHERE channel_id = $1 AND status <> 'failed'`, [channelId]);
    return new Set(rows.map((row) => row.message_id));
  } catch (error) {
    if (isDbNotSetupError(error)) return new Set();
    throw error;
  }
}

/**
 * One-message dedupe check for the gateway (Dec 24): the pull loads
 * the whole channel's seen set once per run, but a gateway event is
 * one message — a single-row lookup is cheaper and always fresh, so
 * a message the pull just drafted is never drafted twice. A 'failed'
 * row does NOT count as imported: the message stays retryable, like
 * listImportedMessageIds above.
 */
export async function isMessageImported(messageId: string): Promise<boolean> {
  try {
    const row = await dbOne<{ one: number }>(`SELECT 1 AS one FROM discord_imports WHERE message_id = $1 AND status <> 'failed' LIMIT 1`, [messageId]);
    return row !== null;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/**
 * Is this guild+channel opted in to the import? The gateway checks
 * every MESSAGE_CREATE against it — a post in a channel the server
 * never opted in never drafts.
 */
export async function isDiscordChannelEnabled(guildId: string, channelId: string): Promise<boolean> {
  try {
    const row = await dbOne<{ one: number }>(
      `SELECT 1 AS one
         FROM discord_channels c
         JOIN discord_servers s ON s.guild_id = c.guild_id
        WHERE c.guild_id = $1 AND c.channel_id = $2 AND c.enabled AND s.enabled
        LIMIT 1`,
      [guildId, channelId],
    );
    return row !== null;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/**
 * Record one pulled message. Returns false when the message was already
 * recorded (the unique index is the second dedupe layer, for races).
 * `status` is 'draft' when a draft listing was created, 'reposted'
 * when a repost refreshed an existing listing (Dec 22 repost rule —
 * never 'draft': the Trades drafts list renders one row per 'draft'
 * import row, so a 'draft' repost row would show the same listing
 * twice), 'skipped' when the post is not a sale post at all, 'failed'
 * when drafting threw.
 * One message can hold several drafts (Dec 24: a multi-card post
 * drafts one listing per card), so the dedupe key is
 * (message_id, listing_id) after migration 034 — on a pre-034 database
 * the old (message_id) key still applies and only the first draft's
 * row lands, which is fine: the seen set is per message either way.
 */
export async function recordImport(input: {
  messageId: string;
  guildId: string;
  channelId: string;
  authorId: string;
  /** Display name for the digest + content search (slice 24, migration 032). */
  authorName?: string | null;
  listingId: string | null;
  status: "draft" | "published" | "skipped" | "failed" | "reposted";
  messageText: string;
  /** Slice 8: the matched collection entry, when the draft was pre-filled from the author's collection. */
  collectionEntryId?: string | null;
}): Promise<boolean> {
  // One insert attempt: `conflict` is the ON CONFLICT target, and the
  // two flags drop columns a stale database does not have yet
  // (collection_entry_id from migration 015, author_name from 032).
  const attempt = async (conflict: string, withCollection: boolean, withAuthor: boolean): Promise<boolean> => {
    const columns = ["message_id", "guild_id", "channel_id", "author_id"];
    const values: unknown[] = [input.messageId, input.guildId, input.channelId, input.authorId];
    if (withAuthor) {
      columns.push("author_name");
      values.push(input.authorName ?? null);
    }
    columns.push("listing_id", "status", "message_text");
    values.push(input.listingId, input.status, input.messageText);
    if (withCollection) {
      columns.push("collection_entry_id");
      values.push(input.collectionEntryId ?? null);
    }
    const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");
    const row = await dbOne<{ message_id: string }>(
      `INSERT INTO discord_imports (${columns.join(", ")}) VALUES (${placeholders}) ON CONFLICT ${conflict} DO NOTHING RETURNING message_id`,
      values,
    );
    return row !== null;
  };
  // A composite-key attempt that falls back to the old message_id key
  // when the (message_id, listing_id) index does not exist yet (42P10,
  // pre-034 database) — only the first draft's row lands then, and the
  // seen set is per message either way.
  const attemptKey = async (withCollection: boolean, withAuthor: boolean): Promise<boolean> => {
    try {
      return await attempt("(message_id, listing_id)", withCollection, withAuthor);
    } catch (error) {
      if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "42P10") {
        return attempt("(message_id)", withCollection, withAuthor);
      }
      throw error;
    }
  };
  try {
    return await attemptKey(true, true);
  } catch (error) {
    if (!isDbNotSetupError(error)) throw error;
    // The collection_entry_id column does not exist yet (migration 015
    // not applied): record without it so the dedupe still lands.
    try {
      return await attemptKey(false, true);
    } catch (retryError) {
      if (!isDbNotSetupError(retryError)) throw retryError;
      // The author_name column does not exist yet either (migration 032
      // not applied): record without it; the digest falls back to the
      // author id for these rows.
      try {
        return await attemptKey(false, false);
      } catch (finalError) {
        if (isDbNotSetupError(finalError)) return false;
        throw finalError;
      }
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

/**
 * Per-run stats — the capacity trail (spec §15.1, migration 028).
 * One row per pull run in `discord_pull_runs`, written best-effort at
 * the end of every run — including a run that fails partway, with
 * partial counts + errors — so the free-tier limits are watchable as
 * servers join. The row is the queryable trail; the cron output stays
 * the structured log. No dashboard yet — a weekly watch job reads
 * this table.
 */

/** One channel's contribution to a run, as the pull route accumulates it. */
export type PullRunChannel = {
  guildId: string;
  channelId: string;
  fetched: number;
  drafted: number;
  skipped: number;
  skippedNoPrice: number;
  failed: number;
  /** Set when the channel fetch failed; `timeout` says it was a timeout rather than a Discord error reply. */
  error?: string;
  timeout?: boolean;
  /**
   * First per-message draft failure in this channel (the runner's
   * error string). Recorded as an `errors` entry by buildPullRunStats
   * so the run row itself says WHY messages failed — before Dec 25
   * the errors array only ever held channel-fetch failures, which is
   * how a run could show failed=29 with errors=[].
   */
  failedError?: string;
};

/** One problem channel, as stored in the `errors` JSONB column. */
export type PullRunError = {
  guild_id: string;
  channel_id: string;
  error: string;
  timeout: boolean;
};

/** One run's stats, as stored in `discord_pull_runs`. */
export type PullRunStats = {
  serversPulled: number;
  channelsPulled: number;
  messagesFetched: number;
  draftsCreated: number;
  /** All skip reasons combined, including no-price skips. */
  skipped: number;
  failed: number;
  durationMs: number;
  errors: PullRunError[];
};

/** Fold per-channel summaries into one run's stats. Pure — no DB, no Discord.
 * `runNote` is a run-level problem (e.g. the time budget stopped the
 * run early); it lands as a channel-less errors entry so the row says
 * the run was partial instead of looking complete. */
export function buildPullRunStats(channels: PullRunChannel[], durationMs: number, runNote?: string): PullRunStats {
  const guilds = new Set<string>();
  const errors: PullRunError[] = [];
  let messagesFetched = 0;
  let draftsCreated = 0;
  let skipped = 0;
  let failed = 0;
  for (const channel of channels) {
    guilds.add(channel.guildId);
    messagesFetched += channel.fetched;
    draftsCreated += channel.drafted;
    skipped += channel.skipped + channel.skippedNoPrice;
    failed += channel.failed;
    if (channel.error) {
      errors.push({ guild_id: channel.guildId, channel_id: channel.channelId, error: channel.error, timeout: channel.timeout ?? false });
    }
    // A channel whose messages failed to draft records its first
    // failure reason here — the run row is the queryable trail, and
    // a failed count with no reason is what hid the Dec 25 outage.
    // (No entry when nothing failed: a clean channel stays silent.)
    if (channel.failedError) {
      errors.push({ guild_id: channel.guildId, channel_id: channel.channelId, error: channel.failedError, timeout: false });
    }
  }
  if (runNote) {
    errors.push({ guild_id: "", channel_id: "", error: runNote, timeout: false });
  }
  return {
    serversPulled: guilds.size,
    channelsPulled: channels.length,
    messagesFetched,
    draftsCreated,
    skipped,
    failed,
    durationMs,
    errors,
  };
}

/**
 * Write one run's stats row. Best-effort by design: it never throws,
 * so a stats failure can never fail the pull itself. A missing table
 * (migration 028 not applied yet — Dan pastes migrations himself) is
 * swallowed silently; any other failure is logged and swallowed.
 * `deps.insert` exists so tests can observe the row without Postgres.
 */
export async function recordPullRun(
  stats: PullRunStats,
  deps: { insert?: (text: string, params: unknown[]) => Promise<unknown> } = {},
): Promise<void> {
  const insert = deps.insert ?? ((text: string, params: unknown[]) => dbOne(text, params));
  try {
    await insert(
      `INSERT INTO discord_pull_runs (servers_pulled, channels_pulled, messages_fetched, drafts_created, skipped, failed, duration_ms, errors)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        stats.serversPulled,
        stats.channelsPulled,
        stats.messagesFetched,
        stats.draftsCreated,
        stats.skipped,
        stats.failed,
        stats.durationMs,
        JSON.stringify(stats.errors),
      ],
    );
  } catch (error) {
    if (isDbNotSetupError(error)) return;
    console.error("[discord-pull] failed to record pull run stats", error);
  }
}

/**
 * Open a run's stats row BEFORE the pull does any work, and hand back
 * its id. The route updates the same row when the run finishes
 * (finishPullRun) — so a run that dies mid-flight still leaves a
 * visible row: zero counts, and an error saying it never finished.
 * Dec 25: a tesseract worker crash killed the function before the old
 * end-of-run insert, so the pull looked "paused" for hours with no
 * trace in Neon. A failing cron must be OBVIOUS — a row stuck on
 * "run started" is the signal. Best-effort like recordPullRun: never
 * throws; null when the table is missing or the insert fails.
 * `deps.query` exists so tests can observe the row without Postgres.
 */
export async function startPullRun(
  deps: { query?: (text: string, params: unknown[]) => Promise<{ id: number } | null> } = {},
): Promise<number | null> {
  const query = deps.query ?? ((text: string, params: unknown[]) => dbOne<{ id: number }>(text, params));
  try {
    const row = await query(
      `INSERT INTO discord_pull_runs (servers_pulled, channels_pulled, messages_fetched, drafts_created, skipped, failed, duration_ms, errors)
       VALUES (0, 0, 0, 0, 0, 0, 0, $1::jsonb) RETURNING id`,
      [JSON.stringify([{ guild_id: "", channel_id: "", error: "run started — no completion recorded yet", timeout: false }])],
    );
    return typeof row?.id === "number" ? row.id : null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    console.error("[discord-pull] failed to open pull run stats row", error);
    return null;
  }
}

/**
 * Finish a run opened by startPullRun: overwrite the placeholder row
 * with the run's final stats, so there is still exactly one row per
 * run. Falls back to a fresh insert when the row is gone (null id, or
 * the update matched nothing), so the stats are never lost.
 * Best-effort; never throws.
 */
export async function finishPullRun(
  id: number | null,
  stats: PullRunStats,
  deps: {
    query?: (text: string, params: unknown[]) => Promise<{ id: number } | null>;
    insert?: (text: string, params: unknown[]) => Promise<unknown>;
  } = {},
): Promise<void> {
  if (id === null) {
    await recordPullRun(stats, { insert: deps.insert });
    return;
  }
  const query = deps.query ?? ((text: string, params: unknown[]) => dbOne<{ id: number }>(text, params));
  try {
    const row = await query(
      `UPDATE discord_pull_runs
          SET servers_pulled = $1, channels_pulled = $2, messages_fetched = $3, drafts_created = $4,
              skipped = $5, failed = $6, duration_ms = $7, errors = $8::jsonb
        WHERE id = $9
        RETURNING id`,
      [
        stats.serversPulled,
        stats.channelsPulled,
        stats.messagesFetched,
        stats.draftsCreated,
        stats.skipped,
        stats.failed,
        stats.durationMs,
        JSON.stringify(stats.errors),
        id,
      ],
    );
    if (!row) await recordPullRun(stats, { insert: deps.insert });
  } catch (error) {
    if (isDbNotSetupError(error)) return;
    console.error("[discord-pull] failed to finish pull run stats row", error);
    await recordPullRun(stats, { insert: deps.insert });
  }
}

/** The viewer's own Discord drafts, newest first — the Trades tab section. Only the author ever sees their drafts. */export async function listViewerDiscordDrafts(viewerId: string, limit = 10): Promise<DiscordImportRow[]> {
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

/**
 * Guild config for slice 10 (spec §15.4 + §16.2): which channel a
 * server's sales announcements go to, and its welcome message. All
 * of it lives on the discord_servers row (migration 017) — never a
 * hard-coded guild/channel id, never a new env var. A server with no
 * announcements channel configured gets no announcements at all
 * (disabled by default); the welcome message is OFF by default too.
 * Every reader degrades to "not configured" when migration 017 is
 * not applied yet, so the site keeps working until Dan pastes it.
 *
 * The new-listings feed channel (migration 048, Dan Dec 24 ~11:52pm)
 * rides on the same row: null = no feed, nothing is ever posted
 * until a channel is configured. It degrades the same way when 048
 * is not applied yet.
 */

export type GuildConfig = {
  guildId: string;
  name: string;
  announcementsChannelId: string | null;
  listingsFeedChannelId: string | null;
  welcomeChannelId: string | null;
  welcomeMessage: string | null;
  welcomeEnabled: boolean;
};

export type AnnouncementChannel = {
  guildId: string;
  channelId: string;
};

/** Enabled servers with an announcements channel configured — the only servers a sale is ever announced in. */
export async function listAnnouncementChannels(): Promise<AnnouncementChannel[]> {
  try {
    const rows = await dbQuery<{ guild_id: string; announcements_channel_id: string }>(
      `SELECT guild_id, announcements_channel_id FROM discord_servers WHERE enabled AND announcements_channel_id IS NOT NULL ORDER BY guild_id`,
    );
    return rows
      .filter((row) => /^[0-9]{5,25}$/.test(row.announcements_channel_id))
      .map((row) => ({ guildId: row.guild_id, channelId: row.announcements_channel_id }));
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** Enabled servers with a listings-feed channel configured — the only servers a new listing is ever posted in. */
export async function listListingsFeedChannels(): Promise<AnnouncementChannel[]> {
  try {
    const rows = await dbQuery<{ guild_id: string; listings_feed_channel_id: string }>(
      `SELECT guild_id, listings_feed_channel_id FROM discord_servers WHERE enabled AND listings_feed_channel_id IS NOT NULL ORDER BY guild_id`,
    );
    return rows
      .filter((row) => /^[0-9]{5,25}$/.test(row.listings_feed_channel_id))
      .map((row) => ({ guildId: row.guild_id, channelId: row.listings_feed_channel_id }));
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** One server's slice-10 config, or null when the server is unknown. Missing 017 columns read as "not configured". */
export async function getGuildConfig(guildId: string): Promise<GuildConfig | null> {
  const toConfig = (row: {
    guild_id: string;
    name: string;
    announcements_channel_id?: string | null;
    listings_feed_channel_id?: string | null;
    welcome_channel_id?: string | null;
    welcome_message?: string | null;
    welcome_enabled?: boolean | null;
  }): GuildConfig => ({
    guildId: row.guild_id,
    name: row.name,
    announcementsChannelId: row.announcements_channel_id ?? null,
    listingsFeedChannelId: row.listings_feed_channel_id ?? null,
    welcomeChannelId: row.welcome_channel_id ?? null,
    welcomeMessage: row.welcome_message ?? null,
    welcomeEnabled: row.welcome_enabled ?? false,
  });
  try {
    const row = await dbOne<{
      guild_id: string;
      name: string;
      announcements_channel_id: string | null;
      listings_feed_channel_id: string | null;
      welcome_channel_id: string | null;
      welcome_message: string | null;
      welcome_enabled: boolean;
    }>(
      `SELECT guild_id, name, announcements_channel_id, listings_feed_channel_id, welcome_channel_id, welcome_message, welcome_enabled FROM discord_servers WHERE guild_id = $1`,
      [guildId],
    );
    return row ? toConfig(row) : null;
  } catch (error) {
    if (!isDbNotSetupError(error)) throw error;
    // Migration 017 not applied: the server is known, just unconfigured.
    try {
      const row = await dbOne<{ guild_id: string; name: string }>(`SELECT guild_id, name FROM discord_servers WHERE guild_id = $1`, [guildId]);
      return row ? toConfig(row) : null;
    } catch (retryError) {
      if (isDbNotSetupError(retryError)) return null;
      throw retryError;
    }
  }
}

/** Set (or clear, with null) a server's announcements channel. False when the column is not there yet. */
export async function setGuildAnnouncementChannel(guildId: string, channelId: string | null): Promise<boolean> {
  if (channelId !== null && !/^[0-9]{5,25}$/.test(channelId)) return false;
  try {
    const rows = await dbQuery<{ guild_id: string }>(`UPDATE discord_servers SET announcements_channel_id = $2 WHERE guild_id = $1 RETURNING guild_id`, [guildId, channelId]);
    return rows.length > 0;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** Set (or clear, with null) a server's listings-feed channel. False when the column is not there yet. */
export async function setGuildListingsFeedChannel(guildId: string, channelId: string | null): Promise<boolean> {
  if (channelId !== null && !/^[0-9]{5,25}$/.test(channelId)) return false;
  try {
    const rows = await dbQuery<{ guild_id: string }>(`UPDATE discord_servers SET listings_feed_channel_id = $2 WHERE guild_id = $1 RETURNING guild_id`, [guildId, channelId]);
    return rows.length > 0;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** Set a server's welcome config (channel, message, on/off). False when the columns are not there yet. */
export async function setWelcomeConfig(
  guildId: string,
  input: { channelId: string | null; message: string | null; enabled: boolean },
): Promise<boolean> {
  if (input.channelId !== null && !/^[0-9]{5,25}$/.test(input.channelId)) return false;
  try {
    const rows = await dbQuery<{ guild_id: string }>(
      `UPDATE discord_servers SET welcome_channel_id = $2, welcome_message = $3, welcome_enabled = $4 WHERE guild_id = $1 RETURNING guild_id`,
      [guildId, input.channelId, input.message, input.enabled],
    );
    return rows.length > 0;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/**
 * Post a server's welcome message for a new member (slice 10, §16.2).
 * Channel-only: the welcome never goes as a DM. Returns posted:false
 * when the welcome is off, unconfigured, or the post fails — and the
 * reason why. The trigger is the follow-up: a member-join event needs
 * the gateway (a later slice with its own hosting), so this posts on
 * demand today and the join event calls it once the gateway exists.
 */
export async function postWelcomeMessage(
  guildId: string,
  memberName: string,
  deps: {
    config: () => Promise<GuildConfig | null>;
    send: (channelId: string, text: string) => Promise<{ configured: boolean; ok: boolean; error?: string }>;
  } = {
    config: () => getGuildConfig(guildId),
    send: (channelId, text) => sendChannelMessage(channelId, [{ description: text, color: 0xd4a574 }]),
  },
): Promise<{ posted: boolean; reason?: string }> {
  const config = await deps.config();
  if (!config) return { posted: false, reason: "unknown-server" };
  if (!config.welcomeEnabled) return { posted: false, reason: "welcome-off" };
  if (!config.welcomeChannelId) return { posted: false, reason: "no-welcome-channel" };
  const text = buildWelcomeMessage({ message: config.welcomeMessage, memberName, serverName: config.name || "the server" });
  const result = await deps.send(config.welcomeChannelId, text);
  if (!result.configured) return { posted: false, reason: "discord-unconfigured" };
  if (!result.ok) return { posted: false, reason: result.error ?? "send-failed" };
  return { posted: true };
}
