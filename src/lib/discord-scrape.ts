import type { TradePost } from "./reddit";

/**
 * Discord channel scrape (slice 7) — read trade/sell channel history over
 * the Discord REST API and normalize posts to TradePost records, the same
 * shape the Trades tab already reads for Reddit. Plain fetch, bot-token
 * auth, no SDK, no gateway — the same transport as sendDiscordDM in
 * discord.ts. The bot token lives in DISCORD_BOT_TOKEN and is never
 * written anywhere; only the env var name appears here.
 *
 * Two Discord facts shape this module:
 * - Read Message History is required to see anything: without it, GET
 *   /channels/{id}/messages succeeds but returns no messages — an empty
 *   channel, not an error.
 * - The Message Content intent gates `content`, `embeds` and
 *   `attachments` in REST responses too, not just gateway events.
 *   Without it, messages come back with empty content (the author and
 *   timestamp still arrive). Enable the intent in the Developer Portal
 *   (Bot page) for the Charsi app — it is a portal toggle, not a code
 *   change, and apps under 10,000 users can turn it on themselves.
 *   `fetchChannelMessages` reports `contentEmpty` when every message
 *   came back blank, so the cron can say so plainly instead of
 *   drafting nothing.
 * - A failed read records the HTTP status in the error: a 401 means
 *   the token in Vercel is stale or the wrong value was pasted (bot
 *   token, not client secret) — a human fix, never a retry. 429s and
 *   Discord 5xx get one retry, honoring Retry-After.
 */

const DISCORD_API = "https://discord.com/api/v10";

/** Discord snowflakes are 17–20 decimal digits. */
const SNOWFLAKE = /^\d{17,20}$/;

export function isSnowflake(value: string): boolean {
  return SNOWFLAKE.test(value);
}

export type DiscordMessageAuthor = {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
  bot?: boolean;
};

export type DiscordMessageAttachment = {
  url: string;
  content_type?: string;
  width?: number | null;
  height?: number | null;
};

export type DiscordMessageEmbed = {
  image?: { url?: string };
  thumbnail?: { url?: string };
};

export type DiscordMessage = {
  id: string;
  content: string;
  author: DiscordMessageAuthor;
  timestamp: string;
  attachments?: DiscordMessageAttachment[];
  embeds?: DiscordMessageEmbed[];
};

export type ChannelFetchResult = {
  configured: boolean;
  ok: boolean;
  error?: string;
  /** Messages, newest first — Discord's order. Empty when the fetch failed. */
  messages: DiscordMessage[];
  /** True when messages arrived but every one has empty content and no pictures: the Message Content intent is off. */
  contentEmpty: boolean;
};

export function discordScrapeConfigured(): boolean {
  return Boolean(process.env.DISCORD_BOT_TOKEN?.trim());
}

/**
 * What a failed history read means, in the words the pull-run stats
 * record. The status is always part of the message now: the old
 * generic "Discord did not return the channel history." hid whether
 * the token was rejected (401 — the token in Vercel is stale, or the
 * wrong value was pasted), the bot cannot see the channel (403), or
 * Discord itself errored (5xx) — three different fixes. `detail` is
 * Discord's own error message when the body parsed, never a secret.
 */
function fetchError(status: number, detail?: string): string {
  if (status === 401) {
    return "Discord rejected the bot token (HTTP 401). The DISCORD_BOT_TOKEN in Vercel is no longer valid — paste a fresh bot token from the Discord Developer Portal (Bot page → Reset Token) into DISCORD_BOT_TOKEN and redeploy. Use the bot token, not the client secret.";
  }
  if (status === 403) return "Discord would not let the bot read this channel (it needs View Channel + Read Message History there).";
  if (status === 404) return "Discord does not know this channel.";
  if (status === 429) return "Discord is rate-limiting reads right now.";
  const suffix = detail ? ` Discord said: ${detail}` : "";
  return `Discord returned HTTP ${status} for the channel history.${suffix}`;
}

/** Discord's error body, when it parsed: {message, code}. Never a secret — just the words Discord sent back. */
function discordErrorDetail(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const record = payload as Record<string, unknown>;
  if (typeof record.message !== "string") return undefined;
  const code = typeof record.code === "number" ? ` (code ${record.code})` : "";
  return `${record.message}${code}`.slice(0, 200);
}

/** Retryable: rate-limited (honor Retry-After) or Discord's own 5xx. 401/403/404 never get better on retry. */
function retryDelayMs(response: Response, attempt: number): number | null {
  if (response.status === 429) {
    const retryAfter = Number(response.headers?.get?.("retry-after"));
    if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, 10_000);
    return 1000;
  }
  if (response.status >= 500) return 1000 * attempt;
  return null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function isMessageRecord(value: unknown): value is DiscordMessage {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || typeof record.content !== "string") return false;
  const author = record.author as Record<string, unknown> | undefined;
  return typeof author?.id === "string" && typeof author?.username === "string" && typeof record.timestamp === "string";
}

/**
 * Read one channel's recent history, newest first. `after` is the
 * high-water mark: only messages newer than that id come back.
 * `before` pages backwards: only messages older than that id come
 * back — the onboarding backfill's cursor. Never throws — a failure
 * is a result, so one bad channel never fails a whole pull. A custom
 * fetcher exists for tests; production uses the global fetch.
 */
export async function fetchChannelMessages(
  channelId: string,
  opts: { after?: string; before?: string; limit?: number; fetcher?: typeof fetch } = {},
): Promise<ChannelFetchResult> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) return { configured: false, ok: false, error: "Discord bot is not configured.", messages: [], contentEmpty: false };
  if (!isSnowflake(channelId)) return { configured: true, ok: false, error: "That is not a Discord channel id.", messages: [], contentEmpty: false };
  const limit = Math.max(1, Math.min(100, opts.limit ?? 100));
  const params = new URLSearchParams({ limit: String(limit) });
  if (opts.after && isSnowflake(opts.after)) params.set("after", opts.after);
  // `before` pages backwards through history — the onboarding backfill
  // walks old posts newest-to-oldest, one page per pull run.
  if (opts.before && isSnowflake(opts.before)) params.set("before", opts.before);
  const fetchFn = opts.fetcher ?? fetch;
  // One retry on transient failures (429 with Retry-After, Discord
  // 5xx): a walled or hiccuping read gets a second chance instead of
  // failing the whole run. Auth/permission errors (401/403/404) never
  // retry — they need a human fix, and hammering them helps nobody.
  let response: Response | null = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      response = await fetchFn(`${DISCORD_API}/channels/${channelId}/messages?${params.toString()}`, {
        headers: { authorization: `Bot ${token}`, accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      response = null;
      break;
    }
    if (response.ok) break;
    const delay = retryDelayMs(response, attempt);
    if (attempt === 2 || delay === null) break;
    await sleep(delay);
    response = null;
  }
  if (!response) {
    return { configured: true, ok: false, error: "Discord did not answer in time.", messages: [], contentEmpty: false };
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    return { configured: true, ok: false, error: fetchError(response.status, discordErrorDetail(payload)), messages: [], contentEmpty: false };
  }
  const payload = (await response.json().catch(() => null)) as unknown;
  const messages = (Array.isArray(payload) ? payload : []).filter(isMessageRecord);
  const contentEmpty =
    messages.length > 0 &&
    messages.every((message) => message.content.trim() === "" && picturesOfMessage(message).length === 0);
  return { configured: true, ok: true, messages, contentEmpty };
}

export type SingleMessageFetchResult = {
  configured: boolean;
  ok: boolean;
  error?: string;
  message?: DiscordMessage;
};

/**
 * Read ONE message by id. The gateway's MESSAGE_CREATE event carries
 * no content without the Message Content intent, so the gateway fetches
 * the message back over REST — REST message objects always include
 * content — and imports that. Never throws; a failure is a result.
 */
export async function fetchChannelMessage(
  channelId: string,
  messageId: string,
  opts: { fetcher?: typeof fetch } = {},
): Promise<SingleMessageFetchResult> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) return { configured: false, ok: false, error: "Discord bot is not configured." };
  if (!isSnowflake(channelId) || !isSnowflake(messageId)) {
    return { configured: true, ok: false, error: "That is not a Discord channel or message id." };
  }
  const fetchFn = opts.fetcher ?? fetch;
  let response: Response;
  try {
    response = await fetchFn(`${DISCORD_API}/channels/${channelId}/messages/${messageId}`, {
      headers: { authorization: `Bot ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { configured: true, ok: false, error: "Discord did not answer in time." };
  }
  if (!response.ok) return { configured: true, ok: false, error: fetchError(response.status) };
  const payload = (await response.json().catch(() => null)) as unknown;
  if (!isMessageRecord(payload)) return { configured: true, ok: false, error: "Discord did not return that message." };
  return { configured: true, ok: true, message: payload };
}

/** Discord attachment / embed hosts — the only places message pictures come from. */
const DISCORD_CDN = /^(?:cdn\.discordapp\.com|media\.discordapp\.net)$/i;
const IMAGE_PATH = /\.(?:png|jpe?g|gif|webp|avif)(?:[?#]|$)/i;

/** Pictures on a message: image attachments first, then embed images/thumbnails. Discord CDN only, capped at 6 like Reddit. */
export function picturesOfMessage(message: DiscordMessage): string[] {
  const found: string[] = [];
  const add = (href: string | undefined) => {
    if (!href) return;
    let host = "";
    try {
      host = new URL(href).hostname;
    } catch {
      return;
    }
    if (DISCORD_CDN.test(host) && !found.includes(href)) found.push(href);
  };
  for (const attachment of message.attachments ?? []) {
    const isImage = (attachment.content_type ?? "").startsWith("image/") || IMAGE_PATH.test(attachment.url);
    if (isImage) add(attachment.url);
  }
  for (const embed of message.embeds ?? []) {
    add(embed.image?.url);
    add(embed.thumbnail?.url);
  }
  return found.slice(0, 6);
}

/** A user's avatar as a Discord CDN URL, or null when they have none set. */
export function discordAvatarUrl(author: DiscordMessageAuthor): string | null {
  if (!author.avatar) return null;
  return `https://cdn.discordapp.com/avatars/${author.id}/${author.avatar}.png`;
}

/** Display name for a message author: their server-wide name when set, else their username. */
export function discordDisplayName(author: DiscordMessageAuthor): string {
  const name = author.global_name?.trim() ? author.global_name.trim() : author.username;
  return name.slice(0, 40);
}

/** Trade shorthand Discord posts open with ("WTS", "FS", "FT", "LF", "ISO", "selling", "trading"). Strip a leading run of them so the card resolver reads the card, not the shorthand. */
const TRADE_SHORTHAND = /^(?:wts|wtb|wtt|fs|ft|lf|iso|selling|trading|for sale|for trade|looking for)\b[:\-–—\s]*/i;

export function cleanDiscordTitle(content: string): string {
  let title = content.trim();
  for (;;) {
    const stripped = title.replace(TRADE_SHORTHAND, "").trim();
    if (stripped === title) break;
    title = stripped;
  }
  return title;
}

export type NormalizedDiscordPost = {
  post: TradePost;
  authorId: string;
  authorName: string;
  authorAvatar: string | null;
  messageUrl: string;
  isBot: boolean;
};

/**
 * Normalize one Discord message to a TradePost plus its author, the way
 * the Reddit import normalizes a post. The title is the message text
 * (trade shorthand stripped, 300 chars) for matching; the full text
 * stays in selftext (2000 chars — a multi-card list is long, and the
 * import parser reads prices and cards from the whole post) for the
 * price read. The raw text is stored separately in discord_imports
 * for the review UI.
 */
export function messageToTradePost(message: DiscordMessage, guildId: string, channelId: string): NormalizedDiscordPost {
  const content = message.content ?? "";
  const created = Number.isFinite(Date.parse(message.timestamp)) ? Math.floor(Date.parse(message.timestamp) / 1000) : 0;
  return {
    post: {
      id: message.id,
      title: cleanDiscordTitle(content).slice(0, 300),
      author: discordDisplayName(message.author),
      permalink: `https://discord.com/channels/${guildId}/${channelId}/${message.id}`,
      created,
      pictures: picturesOfMessage(message),
      selftext: content.slice(0, 2000),
    },
    authorId: message.author.id,
    authorName: discordDisplayName(message.author),
    authorAvatar: discordAvatarUrl(message.author),
    messageUrl: `https://discord.com/channels/${guildId}/${channelId}/${message.id}`,
    isBot: message.author.bot === true,
  };
}

/** Pure dedupe: the messages in a pull that are not already recorded. */
export function filterNewMessages(messages: DiscordMessage[], seenIds: ReadonlySet<string>): DiscordMessage[] {
  return messages.filter((message) => !seenIds.has(message.id));
}

/** Snowflake ordering: ids grow with time, so the newest id is the largest. BigInt keeps the comparison right across digit lengths. */
export function newestMessageId(ids: string[]): string | null {
  let newest: bigint | null = null;
  let newestRaw: string | null = null;
  for (const id of ids) {
    if (!isSnowflake(id)) continue;
    const value = BigInt(id);
    if (newest === null || value > newest) {
      newest = value;
      newestRaw = id;
    }
  }
  return newestRaw;
}
