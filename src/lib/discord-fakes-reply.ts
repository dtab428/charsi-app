import type { IndexedCatalog } from "./catalog";
import { toPublic } from "./catalog";
import { planDiscordImport } from "./discord-import";
import { fetchGuildChannels } from "./discord-guild";
import { sendChannelMessage } from "./discord";
import { fetchChannelMessage, picturesOfMessage, type DiscordMessage } from "./discord-scrape";
import { formatPriceCents, parseFakesChannelMessage } from "./fake-watch";
import { createFakeWatchEntry } from "./fake-watch-store";

/**
 * #fakes-channel replies (Dan, Dec 25 ~11:40pm) — the bot talks
 * about each thing posted in the #fakes channel, so Dan can see the
 * code working end to end. This is NOT the fake detector (spec §19 /
 * slice 19, PR #41, flagged OFF): no auto-detection lives here and
 * no reply ever says whether a card is fake or real. The reply only
 * states what was identified and that it was logged to Fake Watch
 * (/fake-watch).
 *
 * This module is pure event handling — no socket. The worker entry
 * (`worker/discord-gateway.ts`) owns the WebSocket and calls this
 * per MESSAGE_CREATE, after the import and natural-language steps.
 * It is independent of the import opt-in: a #fakes channel the
 * server never opted in still gets its reply, because the channel
 * itself is the intake, not a storefront feed.
 *
 * There is no configured #fakes channel id anywhere: the channel is
 * found by NAME ("fakes") through the guild channel list, so it
 * works in any server with a channel named exactly that — Dan's
 * test server included. The guild channel list is cached in
 * memory for 10 minutes per guild so a busy channel does not cost
 * a REST call per message.
 *
 * Identification reuses the import's own planner
 * (`planDiscordImport` — the same split-by-price, clean-chunk,
 * resolveText ladder the listing import uses), so the bot reads a
 * post the same way the import does. A "matched" read (or
 * confidence ≥ 0.72, the import's own bar) identifies the card; an
 * ambiguous read names its alternatives as possibilities, never as
 * a pick; anything else is reported as unidentified, plainly.
 */

/** The channel name that marks the fake-watch intake. */
export const FAKES_CHANNEL_NAME = "fakes";

/** The MESSAGE_CREATE dispatch data, as far as this handler reads it. */
export type FakesReplyEvent = {
  id: string;
  channel_id: string;
  guild_id?: string | null;
  author?: { id: string; username?: string; bot?: boolean };
  /** Present only when the Message Content intent is on. */
  content?: string;
};

export type FakesReplyOutcome =
  | "replied"
  | "ignored-not-fakes"
  | "ignored-bot"
  | "ignored-no-guild"
  | "fetch-failed"
  | "log-failed"
  | "reply-failed";

export type FakesReplyDeps = {
  listChannelsFn: typeof fetchGuildChannels;
  fetchMessageFn: typeof fetchChannelMessage;
  sendFn: typeof sendChannelMessage;
  logEntryFn: typeof createFakeWatchEntry;
};

export const defaultFakesReplyDeps: FakesReplyDeps = {
  listChannelsFn: fetchGuildChannels,
  fetchMessageFn: fetchChannelMessage,
  sendFn: sendChannelMessage,
  logEntryFn: createFakeWatchEntry,
};

const FAKES_CHANNEL_TTL_MS = 10 * 60 * 1000;
const fakesChannelCache = new Map<string, { ids: Set<string>; at: number }>();

/** Tests only: drop the cached guild channel lists. */
export function resetFakesChannelCache(): void {
  fakesChannelCache.clear();
}

async function isFakesChannel(
  guildId: string,
  channelId: string,
  listChannelsFn: FakesReplyDeps["listChannelsFn"],
): Promise<boolean> {
  const now = Date.now();
  const cached = fakesChannelCache.get(guildId);
  if (cached && now - cached.at < FAKES_CHANNEL_TTL_MS) return cached.ids.has(channelId);
  const channels = await listChannelsFn(guildId).catch(() => []);
  const ids = new Set(channels.filter((channel) => channel.name === FAKES_CHANNEL_NAME).map((channel) => channel.id));
  fakesChannelCache.set(guildId, { ids, at: now });
  return ids.has(channelId);
}

/** What the import planner made of the post, in the words the reply uses. */
export type FakesIdentification =
  | {
      kind: "card";
      name: string;
      setName: string;
      number: string;
      /** "PSA 10", or null when the post names no grade. */
      grade: string | null;
      /** "reverse holo" / "holo" / "1st edition", or null. */
      finish: string | null;
      priceCents: number | null;
    }
  | { kind: "lot"; names: string[]; priceCents: number | null }
  | { kind: "ambiguous"; alternatives: { name: string; setName: string; number: string }[] }
  | { kind: "none" };

function finishLabel(printSlug: string): string | null {
  if (printSlug === "reverse-holo") return "reverse holo";
  if (printSlug === "holo") return "holo";
  if (printSlug === "1st-edition-holo") return "1st edition holo";
  if (printSlug === "1st-edition") return "1st edition";
  return null;
}

/**
 * Identify the post through the import planner — the first card
 * candidate wins; a lot reports its cards; an ambiguous read
 * reports its alternatives as possibilities. Anything else is
 * "none": never guessed into a card.
 */
export function identifyFakesPost(
  catalog: IndexedCatalog,
  content: string,
  pictures: string[],
): FakesIdentification {
  let plan;
  try {
    plan = planDiscordImport(catalog, {
      id: "",
      title: "",
      author: "",
      permalink: "",
      created: 0,
      pictures,
      selftext: content,
    });
  } catch {
    return { kind: "none" };
  }
  const card = plan.candidates.find((candidate) => candidate.kind === "card" && candidate.cardId);
  if (card?.cardId) {
    const found = catalog.cards.find((entry) => entry.id === card.cardId);
    if (found) {
      const pub = toPublic(catalog, found);
      return {
        kind: "card",
        name: pub.name,
        setName: pub.setName,
        number: pub.number,
        grade: card.company && card.grade ? `${card.company} ${card.grade}` : null,
        finish: finishLabel(card.printSlug),
        priceCents: card.priceCents,
      };
    }
  }
  const lot = plan.candidates.find((candidate) => candidate.kind === "lot" && candidate.lotItems);
  if (lot?.lotItems) {
    return { kind: "lot", names: lot.lotItems.map((item) => item.name), priceCents: lot.priceCents };
  }
  const unmatched = plan.candidates.find(
    (candidate) => candidate.kind === "unmatched" && candidate.alternatives.length > 0,
  );
  if (unmatched) {
    const seen = new Set<string>();
    const alternatives = unmatched.alternatives
      .map((alt) => ({ name: alt.name, setName: alt.setName, number: alt.number }))
      .filter((alt) => {
        const key = `${alt.name}|${alt.setName}|${alt.number}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 3);
    return { kind: "ambiguous", alternatives };
  }
  return { kind: "none" };
}

function cardLabel(identified: Extract<FakesIdentification, { kind: "card" }>): string {
  return [
    `${identified.name} (${identified.setName} #${identified.number})`,
    identified.grade,
    identified.finish,
  ]
    .filter((part): part is string => part !== null)
    .join(", ");
}

export function buildFakesReply(input: {
  identified: FakesIdentification;
  /** Price from the post when the planner attached none. */
  fallbackPriceCents: number | null;
  ebayItemId: string | null;
  origin: string;
  /** False when the Fake Watch save failed — the reply says so instead of claiming the log. */
  logged: boolean;
}): string {
  const logUrl = `${input.origin.replace(/\/$/, "")}/fake-watch`;
  const noVerdict =
    "I can't tell whether a card is fake or real — there's no checker for that yet — this is just the record of what was posted here.";
  const identified = input.identified;
  const priceCents =
    identified.kind === "card" || identified.kind === "lot" ? identified.priceCents : input.fallbackPriceCents;
  const price = formatPriceCents(priceCents);
  if (identified.kind === "card") {
    const details = [cardLabel(identified), price ? `listed at ${price}` : null, input.ebayItemId ? `eBay item ${input.ebayItemId}` : null]
      .filter((part): part is string => part !== null)
      .join(", ");
    if (!input.logged) {
      return `That's ${details} — but I couldn't save it to Fake Watch right now, so it's not in the log yet. ${noVerdict}`;
    }
    return `Logged to Fake Watch — that's ${details}. See it on the log: ${logUrl}. ${noVerdict}`;
  }
  if (identified.kind === "lot") {
    const shown = identified.names.slice(0, 3).join(", ");
    const more = identified.names.length > 3 ? ` and ${identified.names.length - 3} more` : "";
    const details = [`a lot of ${identified.names.length} cards: ${shown}${more}`, price ? `listed at ${price}` : null]
      .filter((part): part is string => part !== null)
      .join(", ");
    if (!input.logged) {
      return `That's ${details} — but I couldn't save it to Fake Watch right now, so it's not in the log yet. ${noVerdict}`;
    }
    return `Logged to Fake Watch — that's ${details}. See it on the log: ${logUrl}. ${noVerdict}`;
  }
  if (identified.kind === "ambiguous") {
    const options = identified.alternatives
      .map((alt) => `${alt.name} (${alt.setName} #${alt.number})`)
      .join(" or ");
    if (!input.logged) {
      return `This looks like it could be ${options}, but I couldn't pin the exact printing from the post — and I couldn't save it to Fake Watch right now either, so it's not in the log yet. ${noVerdict}`;
    }
    return `Logged to Fake Watch — this looks like it could be ${options}, but I couldn't pin the exact printing from the post. See it on the log: ${logUrl}. ${noVerdict}`;
  }
  if (!input.logged) {
    return `I couldn't work out which card this is from the post, and I couldn't save it to Fake Watch right now either, so it's not in the log yet. ${noVerdict}`;
  }
  return `Logged to Fake Watch, but I couldn't work out which card this is from the post — it's saved with the post text so it can be named later. See it on the log: ${logUrl}. ${noVerdict}`;
}

export async function handleFakesChannelMessage(
  input: { catalog: IndexedCatalog; event: FakesReplyEvent; botUserId: string | null; origin: string },
  depsInput: Partial<FakesReplyDeps> = {},
): Promise<{ outcome: FakesReplyOutcome; reply?: string; error?: string }> {
  const deps = { ...defaultFakesReplyDeps, ...depsInput };
  const event = input.event;
  const authorId = event.author?.id ?? "";
  // The bot's own messages (and other bots') never get a reply —
  // the reply itself lands in #fakes and must not answer itself.
  if (!authorId || event.author?.bot === true || (input.botUserId && authorId === input.botUserId)) {
    return { outcome: "ignored-bot" };
  }
  const guildId = event.guild_id ?? null;
  if (!guildId) return { outcome: "ignored-no-guild" };
  const channelId = event.channel_id;
  if (!(await isFakesChannel(guildId, channelId, deps.listChannelsFn))) {
    return { outcome: "ignored-not-fakes" };
  }
  // Content: prefer the dispatch, fetch over REST when it is empty
  // (the gateway runs without the Message Content intent).
  let content = typeof event.content === "string" ? event.content : "";
  let message: DiscordMessage | null = null;
  if (!content.trim()) {
    const fetched = await deps.fetchMessageFn(channelId, event.id);
    if (!fetched.ok || !fetched.message) {
      return { outcome: "fetch-failed", error: fetched.error ?? "Discord did not return that message." };
    }
    message = fetched.message;
    content = message.content ?? "";
  }
  const pictures = message ? picturesOfMessage(message) : [];
  // Log first, then reply: the reply says "logged", so it must be
  // true when said. The parse is the same one the #fakes seed used —
  // item id, price, and the full post text in notes, verbatim — with
  // the card name, set, and grade replaced by the planner's match
  // when it pinned one down. Signals are never inferred from the
  // text: an empty signal list is for Dan to fill in later.
  const parsed = parseFakesChannelMessage(
    {
      id: event.id,
      timestamp: message?.timestamp ?? new Date().toISOString(),
      author: event.author?.username ?? null,
      content,
      pictures,
    },
    guildId,
    channelId,
  );
  const identified = identifyFakesPost(input.catalog, content, pictures);
  if (identified.kind === "card") {
    parsed.entry.cardName = identified.name;
    parsed.entry.setName = identified.setName;
    parsed.entry.claimedGrade = identified.grade;
  } else if (identified.kind === "lot") {
    parsed.entry.cardName = `Lot of ${identified.names.length}: ${identified.names.slice(0, 3).join(", ")}`.slice(0, 160);
  }
  let logged = false;
  try {
    const saved = await deps.logEntryFn(parsed.entry);
    logged = saved !== null;
  } catch {
    logged = false;
  }
  const reply = buildFakesReply({
    identified,
    fallbackPriceCents: parsed.entry.priceCents,
    ebayItemId: parsed.entry.ebayItemId,
    origin: input.origin,
    logged,
  });
  const sent = await deps.sendFn(channelId, [], undefined, reply);
  if (!sent.ok) return { outcome: "reply-failed", error: sent.error ?? "Discord did not send the reply." };
  return { outcome: logged ? "replied" : "log-failed", reply };
}
