import { getCatalog } from "./catalog";
import { fetchDiscordUsername } from "./discord";
import { listDiscordServers } from "./discord-scrape-store";
import { generateAnswer, type GeminiResult } from "./gemini";
import { printLabel } from "./prints";
import {
  getLatestDigest,
  hasEarlierListing,
  listGuildListingsInWindow,
  listRecentImports,
  replaceDigest,
  saveDigest,
  type DigestHighlight,
  type DigestListing,
  type DigestMessage,
  type DigestNote,
  type DigestPeriod,
  type DigestStats,
  type ServerDigest,
} from "./server-digest-store";

// Re-exported so the refresh route and button can type the period.
export type { DigestPeriod };

/**
 * Server digests — generation (spec §27, slice 24).
 *
 * A digest is built from the messages the pull already ingested
 * (discord_imports) plus this server's listings, summarized by Gemini
 * (free tier, batched, cheap). Cadence is daily / weekly / monthly
 * only. Digests cover the whole server, not just buy/sell — a
 * "did you see this video?" thread is digest material too.
 *
 * Honesty rules (§27), enforced in code, not just in the prompt:
 * - every highlight and note cites a message id from the window; the
 *   parser drops any citation that is not in the window;
 * - the summary never invents: when Gemini fails, is rate-limited, or
 *   returns unusable JSON, the digest falls back to a rule-based
 *   summary built only from counts and listing rows;
 * - "needs verification" notes are flags, never verdicts.
 *
 * The prompt contains only Charsi's own data (Discord posts the pull
 * ingested + Charsi listings). PSA Data is never passed to Gemini.
 */

export type DigestWindow = {
  start: Date;
  end: Date;
  /** YYYY-MM-DD of the window start — the unique key for the period. */
  periodStart: string;
  /** YYYY-MM-DD of the window end (exclusive). */
  periodEnd: string;
};

function utcMidnight(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function toISODate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * The last complete window for a period, in UTC. Daily is yesterday;
 * weekly is last Monday–Sunday; monthly is last calendar month. A
 * digest is always for a finished window, never a partial one.
 */
export function periodWindow(period: DigestPeriod, now = new Date()): DigestWindow {
  const today = utcMidnight(now);
  if (period === "daily") {
    const start = new Date(today.getTime() - 24 * 60 * 60 * 1000);
    return { start, end: today, periodStart: toISODate(start), periodEnd: toISODate(today) };
  }
  if (period === "weekly") {
    // Last Monday 00:00 UTC. getUTCDay: Sunday 0 … Saturday 6; Monday is 1.
    const daysSinceMonday = (today.getUTCDay() + 6) % 7;
    const thisMonday = new Date(today.getTime() - daysSinceMonday * 24 * 60 * 60 * 1000);
    const lastMonday = new Date(thisMonday.getTime() - 7 * 24 * 60 * 60 * 1000);
    return { start: lastMonday, end: thisMonday, periodStart: toISODate(lastMonday), periodEnd: toISODate(thisMonday) };
  }
  const firstThisMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const firstLastMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
  return { start: firstLastMonth, end: firstThisMonth, periodStart: toISODate(firstLastMonth), periodEnd: toISODate(firstThisMonth) };
}

/** "Dec 17 – Dec 23, 2026" for a window. */
export function formatPeriodRange(periodStart: string, periodEnd: string): string {
  const start = new Date(`${periodStart}T00:00:00Z`);
  // periodEnd is exclusive: display the last included day.
  const end = new Date(new Date(`${periodEnd}T00:00:00Z`).getTime() - 24 * 60 * 60 * 1000);
  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  const fmt = (date: Date, withYear: boolean): string =>
    date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      ...(withYear ? { year: "numeric" as const } : {}),
      timeZone: "UTC",
    });
  return sameYear
    ? `${fmt(start, false)} – ${fmt(end, true)}`
    : `${fmt(start, true)} – ${fmt(end, true)}`;
}

export function periodLabel(period: DigestPeriod): string {
  return period === "daily" ? "Daily" : period === "weekly" ? "Weekly" : "Monthly";
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function cardNameOf(cardId: string): string {
  try {
    return getCatalog().cards.find((card) => card.id === cardId)?.name ?? cardId;
  } catch {
    return cardId;
  }
}

function gradeLabel(listing: DigestListing): string {
  if (listing.kind === "graded") return `${listing.company ?? "Graded"} ${listing.grade ?? ""}`.trim();
  return "Raw";
}

/** One listing as a readable line, for the prompt and the fallback summary. */
export function describeListing(
  listing: DigestListing,
  cardName: (cardId: string) => string = cardNameOf,
): string {
  const print = printLabel(listing.printSlug);
  const name = cardName(listing.cardId);
  return `${name}${print ? ` · ${print}` : ""} — ${gradeLabel(listing)} — ${dollars(listing.priceCents)}`;
}

/** Rule-based fallback summary: counts + top rows only, nothing invented. */
export function buildFallbackSummary(
  stats: DigestStats,
  topListings: DigestListing[],
  topSales: DigestListing[],
  cardName: (cardId: string) => string = cardNameOf,
): string {
  const parts = [
    `${stats.messages} message${stats.messages === 1 ? "" : "s"} across ${stats.channels} channel${stats.channels === 1 ? "" : "s"}, ` +
      `${stats.newListings} new listing${stats.newListings === 1 ? "" : "s"}, ` +
      `${stats.soldListings} sold.`,
  ];
  if (topListings.length > 0) {
    parts.push(`Top new listing: ${describeListing(topListings[0]!, cardName)}.`);
  }
  if (topSales.length > 0) {
    parts.push(`Top sale: ${describeListing(topSales[0]!, cardName)}.`);
  }
  return parts.join(" ");
}

type DigestPromptInput = {
  serverName: string;
  period: DigestPeriod;
  window: DigestWindow;
  messages: DigestMessage[];
  authorNames: Map<string, string>;
  newListings: DigestListing[];
  soldListings: DigestListing[];
  cardName: (cardId: string) => string;
};

/** The Gemini prompt: window data only, JSON-only answer, citations required. */
export function buildDigestPrompt(input: DigestPromptInput): string {
  const { serverName, period, window, messages, authorNames, newListings, soldListings } = input;
  const messageLines = messages.slice(0, 40).map((message) => {
    const author = authorNames.get(message.authorId) ?? message.authorName ?? "Discord user";
    const text = message.messageText.replace(/\s+/g, " ").trim().slice(0, 200);
    return `- [${message.messageId}] ${author}: ${text}`;
  });
  const listingLines = newListings.slice(0, 20).map((listing) => {
    const source = listing.sourceMessageId ? ` (message ${listing.sourceMessageId})` : "";
    return `- ${describeListing(listing, input.cardName)}${source}`;
  });
  const soldLines = soldListings.slice(0, 10).map((listing) => `- ${describeListing(listing, input.cardName)}`);
  return [
    `You are writing the ${period} digest for the Discord server "${serverName}" on Charsi.`,
    `Window: ${window.periodStart} to ${window.periodEnd} (UTC).`,
    "",
    "MESSAGES (message id | author | text):",
    ...(messageLines.length > 0 ? messageLines : ["(no messages in this window)"]),
    "",
    "NEW LISTINGS (card | grade | price):",
    ...(listingLines.length > 0 ? listingLines : ["(none)"]),
    "",
    "SOLD (card | grade | price):",
    ...(soldLines.length > 0 ? soldLines : ["(none)"]),
    "",
    "Reply with JSON only, exactly this shape:",
    `{"summary": "...", "highlights": [{"title": "...", "detail": "...", "messageId": "..."}], "notes": [{"text": "...", "messageId": "..."}]}`,
    "",
    "Rules:",
    "- summary: 3-6 short sentences, readable, 'the happenings' tone. Only use the messages and listings above. Never invent a name, price, card, or event that is not in the input.",
    "- highlights: at most 5, the most remarkable moments — a notable card, a big sale, a first. Each highlight MUST cite a messageId from the MESSAGES list above; omit any highlight you cannot tie to one.",
    "- notes: claims in the messages that look wrong or unverifiable (a price that contradicts its listing, a card that does not exist, an event with no source). Each note MUST cite a messageId. These are 'needs verification' flags, never verdicts. Empty array when nothing is doubtful.",
    "- If there is nothing notable, highlights may be empty. Never pad.",
  ].join("\n");
}

export type ParsedDigest = {
  summary: string;
  highlights: { title: string; detail: string; messageId: string }[];
  notes: { text: string; messageId: string }[];
};

/**
 * Validate Gemini's JSON: shape, lengths, and — the load-bearing part —
 * every cited messageId must be in the window. A citation to a message
 * that was not in the input is dropped, never shown. Returns null when
 * the response is unusable at all (caller falls back to the rule-based
 * summary).
 */
export function parseDigestResponse(text: string, messageIds: Set<string>): ParsedDigest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.summary !== "string" || record.summary.trim() === "") return null;
  const summary = record.summary.trim().slice(0, 2000);
  const highlights: ParsedDigest["highlights"] = [];
  if (Array.isArray(record.highlights)) {
    for (const item of record.highlights.slice(0, 5)) {
      if (typeof item !== "object" || item === null) continue;
      const entry = item as Record<string, unknown>;
      if (typeof entry.title !== "string" || typeof entry.detail !== "string") continue;
      if (typeof entry.messageId !== "string" || !messageIds.has(entry.messageId)) continue;
      highlights.push({
        title: entry.title.trim().slice(0, 200),
        detail: entry.detail.trim().slice(0, 500),
        messageId: entry.messageId,
      });
    }
  }
  const notes: ParsedDigest["notes"] = [];
  if (Array.isArray(record.notes)) {
    for (const item of record.notes.slice(0, 5)) {
      if (typeof item !== "object" || item === null) continue;
      const entry = item as Record<string, unknown>;
      if (typeof entry.text !== "string") continue;
      if (typeof entry.messageId !== "string" || !messageIds.has(entry.messageId)) continue;
      notes.push({ text: entry.text.trim().slice(0, 500), messageId: entry.messageId });
    }
  }
  return { summary, highlights, notes };
}

export type DigestDeps = {
  now?: Date;
  listImports?: typeof listRecentImports;
  listListings?: typeof listGuildListingsInWindow;
  listServers?: () => Promise<{ guildId: string; name: string }[]>;
  hasEarlier?: typeof hasEarlierListing;
  save?: typeof saveDigest;
  getLatest?: typeof getLatestDigest;
  summarize?: (prompt: string) => Promise<GeminiResult>;
  resolveUsernames?: (ids: string[]) => Promise<Map<string, string>>;
  cardName?: (cardId: string) => string;
  /** Refresh only: minimum gap between two regenerations for one server + period. */
  cooldownMs?: number;
};

async function defaultResolveUsernames(ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const id of ids) {
    const name = await fetchDiscordUsername(id);
    if (name) names.set(id, name);
  }
  return names;
}

/**
 * Generate one digest for one server + period. Returns null when the
 * window is quiet (no messages, no listings) — nothing is stored for
 * a quiet window, and the page says so instead of showing an empty
 * digest. When the migration is not applied yet, the digest is built
 * and returned but not persisted (id 0); the page still renders it.
 */
export async function generateDigest(
  guildId: string,
  period: DigestPeriod,
  serverName: string,
  deps: DigestDeps = {},
): Promise<ServerDigest | null> {
  const now = deps.now ?? new Date();
  const window = periodWindow(period, now);
  const listImports = deps.listImports ?? listRecentImports;
  const listListings = deps.listListings ?? listGuildListingsInWindow;
  const hasEarlier = deps.hasEarlier ?? hasEarlierListing;
  const save = deps.save ?? saveDigest;
  const summarize = deps.summarize ?? ((prompt: string) => generateAnswer(prompt, { maxOutputTokens: 1024 }));
  const resolveUsernames = deps.resolveUsernames ?? defaultResolveUsernames;
  const cardName = deps.cardName ?? cardNameOf;

  const [imports, listings] = await Promise.all([
    listImports(guildId, window.start, window.end),
    listListings(guildId, window.start, window.end),
  ]);
  if (imports.length === 0 && listings.length === 0) return null;

  const newListings = listings.filter((listing) => listing.status !== "sold");
  const soldListings = listings.filter((listing) => listing.status === "sold");
  const stats: DigestStats = {
    messages: imports.length,
    channels: new Set(imports.map((message) => message.channelId)).size,
    newListings: newListings.length,
    soldListings: soldListings.length,
  };

  // First-ever detection (§27): a card+grade posted in this server for
  // the first time. Judged against this server's own history, never
  // the whole internet. One highlight per card, most expensive first.
  const seenKeys = new Set<string>();
  const firstEvers: DigestHighlight[] = [];
  const candidates = [...newListings].sort((a, b) => b.priceCents - a.priceCents);
  for (const listing of candidates) {
    const key = [listing.cardId, listing.kind, listing.company ?? "", listing.grade ?? ""].join("|");
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    if (firstEvers.length >= 5) break;
    const earlier = await hasEarlier(guildId, listing.cardId, listing.kind, listing.company, listing.grade, window.start);
    if (earlier) continue;
    const message = listing.sourceMessageId
      ? imports.find((item) => item.messageId === listing.sourceMessageId)
      : undefined;
    firstEvers.push({
      kind: "first-ever",
      title: `First ${cardName(listing.cardId)} ${gradeLabel(listing)} posted here`,
      detail: `${describeListing(listing, cardName)} — the first time this card in this grade has been posted in ${serverName}.`,
      messageId: listing.sourceMessageId,
      channelId: message?.channelId ?? null,
      authorId: message?.authorId ?? null,
      authorName: message?.authorName ?? null,
      listingId: listing.id,
    });
  }

  // Author names for the prompt: stored names first, Discord lookup
  // for the rest (best-effort; an id falls back to "Discord user").
  const authorNames = new Map<string, string>();
  for (const message of imports) {
    if (message.authorName) authorNames.set(message.authorId, message.authorName);
  }
  const missing = [...new Set(imports.map((message) => message.authorId))].filter((id) => !authorNames.has(id));
  if (missing.length > 0) {
    const resolved = await resolveUsernames(missing);
    for (const [id, name] of resolved) authorNames.set(id, name);
  }

  // Top listings / sales for the fallback summary and the merge below.
  const topListings = [...newListings].sort((a, b) => b.priceCents - a.priceCents).slice(0, 3);
  const topSales = [...soldListings].sort((a, b) => b.priceCents - a.priceCents).slice(0, 3);

  const messageIds = new Set(imports.map((message) => message.messageId));
  const prompt = buildDigestPrompt({
    serverName,
    period,
    window,
    messages: imports,
    authorNames,
    newListings,
    soldListings,
    cardName,
  });
  const result = await summarize(prompt);
  let summary: string;
  let geminiHighlights: DigestHighlight[] = [];
  let notes: DigestNote[] = [];
  if (result.ok) {
    const parsed = parseDigestResponse(result.text, messageIds);
    if (parsed) {
      summary = parsed.summary;
      geminiHighlights = parsed.highlights.map((highlight) => {
        const message = imports.find((item) => item.messageId === highlight.messageId);
        return {
          kind: "most-discussed" as const,
          title: highlight.title,
          detail: highlight.detail,
          messageId: highlight.messageId,
          channelId: message?.channelId ?? null,
          authorId: message?.authorId ?? null,
          authorName: message ? (authorNames.get(message.authorId) ?? message.authorName) : null,
          listingId: message?.listingId ?? null,
        };
      });
      notes = parsed.notes.map((note) => {
        const message = imports.find((item) => item.messageId === note.messageId);
        return { text: note.text, messageId: note.messageId, channelId: message?.channelId ?? null };
      });
    } else {
      summary = buildFallbackSummary(stats, topListings, topSales, cardName);
    }
  } else {
    summary = buildFallbackSummary(stats, topListings, topSales, cardName);
  }

  // Merge: data-derived first-evers first, then Gemini's moments,
  // deduped by message — one highlight per message, at most 8 total.
  const usedMessages = new Set(firstEvers.map((highlight) => highlight.messageId));
  const highlights = [...firstEvers];
  for (const highlight of geminiHighlights) {
    if (highlights.length >= 8) break;
    if (highlight.messageId && usedMessages.has(highlight.messageId)) continue;
    if (highlight.messageId) usedMessages.add(highlight.messageId);
    highlights.push(highlight);
  }

  const built: ServerDigest = {
    id: 0,
    guildId,
    period,
    periodStart: window.periodStart,
    periodEnd: window.periodEnd,
    summary,
    highlights,
    notes,
    stats,
    generatedAt: now.toISOString(),
  };
  const saved = await save({
    guildId,
    period,
    periodStart: window.periodStart,
    periodEnd: window.periodEnd,
    summary,
    highlights,
    notes,
    stats,
  });
  return saved ?? built;
}

/** Latest stored digest for the due window, else generate it. Quiet windows stay null. */
export async function getOrGenerateDigest(
  guildId: string,
  period: DigestPeriod,
  serverName: string,
  deps: DigestDeps = {},
): Promise<ServerDigest | null> {
  const now = deps.now ?? new Date();
  const window = periodWindow(period, now);
  const getLatest = deps.getLatest ?? getLatestDigest;
  const latest = await getLatest(guildId, period);
  if (latest && latest.periodStart === window.periodStart) return latest;
  return generateDigest(guildId, period, serverName, deps);
}

export type RefreshStatus = "regenerated" | "nothing-new" | "quiet" | "checked-recently";

export type RefreshDigestResult = {
  status: RefreshStatus;
  /** The digest to show: the fresh one after a regeneration, the stored one otherwise. Null when the window is quiet. */
  digest: ServerDigest | null;
  /** New since the stored digest was generated (0 when there was no stored digest). */
  newMessages: number;
  newListings: number;
  /** True when a stored digest for this window already existed. */
  hadDigest: boolean;
};

/** Five minutes between two regenerations for one server + period — a manual button must not hammer the Gemini free tier. */
export const DIGEST_REFRESH_COOLDOWN_MS = 5 * 60 * 1000;

function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

/** Plain-language result for the refresh button — what happened, in one sentence, never a spinner with no answer. */
export function refreshStatusMessage(result: RefreshDigestResult): string {
  if (result.status === "regenerated") {
    if (!result.hadDigest) {
      return `Digest generated — ${plural(result.newMessages, "message")} and ${plural(result.newListings, "new listing")} in this window.`;
    }
    return `Digest updated — ${plural(result.newMessages, "new message")} and ${plural(result.newListings, "new listing")} since the last digest.`;
  }
  if (result.status === "nothing-new") {
    return "Nothing new since your last digest — no new posts or listings in this window.";
  }
  if (result.status === "checked-recently") {
    if (result.newMessages > 0 || result.newListings > 0) {
      return `Checked just now — ${plural(result.newMessages, "new message")} and ${plural(result.newListings, "new listing")} since then. Try again in a few minutes.`;
    }
    return "Checked just now — try again in a few minutes.";
  }
  return "Still quiet — no posts or listings in this window yet.";
}

/**
 * The manual "Check again" refresh for one server + period.
 *
 * Re-checks the current (last complete) window against the stored
 * digest: when nothing arrived since the stored digest was generated,
 * it answers "nothing-new" and spends no Gemini call; when new posts
 * or listings arrived, it regenerates through the same generateDigest
 * path the cron uses — but saving with replaceDigest, so the fresh
 * digest overwrites the stale stored one (saveDigest would no-op on
 * the UNIQUE and return the old row). A quiet window stores nothing
 * and reports "quiet", same as the page. A refresh within the
 * cooldown of the last generation answers "checked-recently" without
 * regenerating, so the button cannot hammer the summarizer.
 */
export async function refreshDigest(
  guildId: string,
  period: DigestPeriod,
  serverName: string,
  deps: DigestDeps = {},
): Promise<RefreshDigestResult> {
  const now = deps.now ?? new Date();
  const window = periodWindow(period, now);
  const cooldownMs = deps.cooldownMs ?? DIGEST_REFRESH_COOLDOWN_MS;
  const listImports = deps.listImports ?? listRecentImports;
  const listListings = deps.listListings ?? listGuildListingsInWindow;
  const getLatest = deps.getLatest ?? getLatestDigest;

  const [imports, listings] = await Promise.all([
    listImports(guildId, window.start, window.end),
    listListings(guildId, window.start, window.end),
  ]);
  const latest = await getLatest(guildId, period);
  const current = latest !== null && latest.periodStart === window.periodStart;

  if (imports.length === 0 && listings.length === 0) {
    return { status: "quiet", digest: current ? latest : null, newMessages: 0, newListings: 0, hadDigest: current };
  }

  if (!current) {
    const fresh = await generateDigest(guildId, period, serverName, { ...deps, now });
    return {
      status: fresh ? "regenerated" : "quiet",
      digest: fresh,
      newMessages: imports.length,
      newListings: listings.length,
      hadDigest: false,
    };
  }

  const generatedAt = new Date(latest.generatedAt).getTime();
  const newMessages = imports.filter((message) => new Date(message.createdAt).getTime() > generatedAt).length;
  const newListings = listings.filter(
    (listing) => Math.max(new Date(listing.createdAt).getTime(), new Date(listing.updatedAt).getTime()) > generatedAt,
  ).length;

  if (now.getTime() - generatedAt < cooldownMs) {
    return { status: "checked-recently", digest: latest, newMessages, newListings, hadDigest: true };
  }
  if (newMessages === 0 && newListings === 0) {
    return { status: "nothing-new", digest: latest, newMessages: 0, newListings: 0, hadDigest: true };
  }

  const fresh = await generateDigest(guildId, period, serverName, {
    ...deps,
    now,
    save: deps.save ?? replaceDigest,
  });
  return { status: "regenerated", digest: fresh ?? latest, newMessages, newListings, hadDigest: true };
}

export type DueDigestResult = {
  generated: number;
  quiet: number;
  failed: number;
  errors: string[];
};

/**
 * The daily cron driver: every enabled server gets yesterday's daily
 * digest; on Mondays the weekly digest for last week; on the 1st the
 * monthly digest for last month. One bad server never fails the run.
 */
export async function generateDueDigests(now = new Date(), deps: DigestDeps = {}): Promise<DueDigestResult> {
  const result: DueDigestResult = { generated: 0, quiet: 0, failed: 0, errors: [] };
  let servers: { guildId: string; name: string }[];
  try {
    servers = await (deps.listServers ?? listDiscordServers)();
  } catch {
    return { generated: 0, quiet: 0, failed: 1, errors: ["Could not list servers."] };
  }
  const periods: DigestPeriod[] = ["daily"];
  if (now.getUTCDay() === 1) periods.push("weekly");
  if (now.getUTCDate() === 1) periods.push("monthly");
  for (const server of servers) {
    for (const period of periods) {
      try {
        const digest = await generateDigest(server.guildId, period, server.name, { ...deps, now });
        if (digest) result.generated += 1;
        else result.quiet += 1;
      } catch (error) {
        result.failed += 1;
        result.errors.push(`${server.name} (${period}): ${error instanceof Error ? error.message : "failed"}`);
      }
    }
  }
  return result;
}
