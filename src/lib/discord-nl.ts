import {
  cardQueryFromQuestion,
  detectPsaQuestion,
  parseBotGrader,
  runCardDetail,
  runLastsoldLookup,
  runListingsLookup,
  runPriceLookup,
  type BotAskResult,
  type BotCardDetail,
  type BotGrader,
  type BotLastsoldResult,
  type BotListingsResult,
  type BotPriceResult,
} from "./discord-commands";
import type { GradeAsk } from "./listing-match";
import {
  buildAskBody,
  buildCardEmbed,
  buildFavoriteButton,
  buildLastsoldEmbeds,
  buildListingsEmbeds,
  buildNoMatchBody,
  buildPopcountEmbeds,
  buildPriceEmbed,
  buildPsaAskBody,
} from "./discord-interactions";
import { parsePopGrader, runPopcountLookup, type BotPopcountResult, type PopGrader } from "./popcount";
import { runGeneralAsk, type GeneralAskDeps, type GeneralAskResult } from "./discord-ai";
import {
  advanceListingFlow,
  detectSellIntent,
  startListingFlow,
  type DraftSeller,
  type ListingFlowStore,
} from "./discord-listing-flow";
import { gradeFromQuery } from "./discord-watch";
import type { DiscordComponent, DiscordEmbed } from "./discord";
import {
  createListingWatch,
  detectListingWatchIntent,
  listingWatchReplyText,
  type CreateListingWatchResult,
} from "./ebay-listing-watch";
import { defaultListingWatchStore } from "./ebay-listing-watch-store";

/**
 * Natural-language bot (Dan, Dec 24 ~11:52pm): talk to the bot like
 * a human instead of a slash command — "@Charsi what's the pop count
 * on Karen's Umbreon PSA 8?" or just "pop count Karen's Umbreon PSA
 * 8" — and it understands, looks it up, and answers right there in
 * the chat where it was pinged, DM or public channel.
 *
 * This module is the brain; the gateway worker
 * (worker/discord-gateway.ts) is the ears. It reuses the exact lookups the slash commands run
 * (runPopcountLookup, runPriceLookup, runLastsoldLookup,
 * runListingsLookup, runCardDetail, runAsk) and the exact embed
 * builders the interactions route uses, so a natural-language answer
 * and a slash-command answer are the same answer.
 *
 * Guardrails: the bot answers when it is mentioned or clearly
 * addressed (stripBotAddressing) — and, since Dan's Dec 25 ~01:47am
 * acceptance test, a plain-typed lookup question with no mention at
 * all ("what's the pop count PSA 8 Karen's Umbreon"). General
 * chatter with no lookup in it stays silent, so the bot never
 * replies to every message in a channel; answers stay short;
 * nothing private is ever revealed — the lookups only ever touch
 * public card/market data.
 */

export type NaturalIntent = "popcount" | "cert" | "price" | "lastsold" | "listings" | "card" | "sell" | "ask" | "watch-listing";

export type NaturalParse = {
  intent: NaturalIntent;
  /** The card query with question/intent words stripped, for the resolver. */
  cardQuery: string;
  grade: GradeAsk | "raw" | null;
  grader: BotGrader | PopGrader | null;
  /** True when the user asked HOW to sell (answer + link + walkthrough), not just to start one. */
  howTo?: boolean;
  /** The eBay listing to watch, when the intent is watch-listing. */
  listingWatch?: { link: string; itemId: string; maxBidCents: number | null; maxError: string | null };
};

/** What the worker knows about the message beyond its text. */
export type NaturalContext = {
  /** Who is talking — needed for drafts and the listing walkthrough. Null when unknown. */
  seller?: DraftSeller | null;
  /** Photo URLs attached to this message (Discord CDN). */
  attachments?: string[];
  /** Walkthrough state, held by the worker. */
  flowStore?: ListingFlowStore;
  /** Site origin, for the create-listing link. Defaults to https://charsi-app.vercel.app. */
  origin?: string;
};

/**
 * Pure: was this message addressed to the bot, and what is left of
 * it once the addressing is stripped? A bot mention (<@id> or
 * <@!id>) anywhere in the message counts, as does a leading "charsi"
 * (with an optional : or ,). In a DM every message is addressed —
 * the caller passes isDM. Anything else is not addressed, and the
 * caller must not answer it.
 */
export function stripBotAddressing(
  content: string,
  botUserId: string | null,
  isDM: boolean,
): { addressed: boolean; text: string } {
  let text = content.trim();
  let addressed = isDM;
  if (botUserId && new RegExp(`<@!?${botUserId}>`).test(text)) {
    addressed = true;
    text = text.replace(new RegExp(`<@!?${botUserId}>`, "g"), " ").trim();
  }
  const charsiLead = /^charsi\s*[:,]?\s*/i.exec(text);
  if (charsiLead) {
    addressed = true;
    text = text.slice(charsiLead[0].length).trim();
  }
  return { addressed, text };
}

function graderFromText(text: string): PopGrader | null {
  const found = /\b(psa|bgs|cgc|sgc)\b/i.exec(text);
  return found ? parsePopGrader(found[1]) : null;
}

/**
 * Pure: which lookup does this text want? Popcount and cert go
 * through the same detector /ask uses (a bare "pop" alone is not a
 * population question). Price beats listings ("what's it selling
 * for" is a price question, not a listings one); last-sold beats
 * price ("what did it last sell for" is a sale, not a price). A
 * question with no lookup in it falls through to /ask, which
 * answers from Charsi's own data — including favorite/watch
 * intents, which runAsk carries out deterministically.
 */
export function detectNaturalIntent(text: string): NaturalParse {
  // A watch-this-listing message carries an eBay link — that is the
  // strongest signal in the text, so it wins before any price or
  // card question the same message might also contain.
  const listingWatch = detectListingWatchIntent(text);
  if (listingWatch) {
    return { intent: "watch-listing", cardQuery: "", grade: null, grader: null, listingWatch };
  }
  const psaKind = detectPsaQuestion(text);
  if (psaKind === "popcount") {
    return { intent: "popcount", cardQuery: cardQueryFromQuestion(text), grade: gradeFromQuery(text, null), grader: graderFromText(text) ?? "PSA" };
  }
  if (psaKind === "cert") {
    return { intent: "cert", cardQuery: cardQueryFromQuestion(text), grade: null, grader: null };
  }
  const sell = detectSellIntent(text);
  if (sell.sell) {
    return { intent: "sell", cardQuery: cardQueryFromQuestion(text), grade: null, grader: null, howTo: sell.howTo };
  }
  const lower = text.toLowerCase();
  if (/\b(last sold|sold for|recent sales|sales history|what did .+ sell for)\b/.test(lower)) {
    return { intent: "lastsold", cardQuery: cardQueryFromQuestion(text), grade: gradeFromQuery(text, null), grader: parseBotGrader(graderFromText(text)) };
  }
  if (/\b(price|worth|value|how much|going for|what(?:'s| is) (?:it|this|that) (?:going for|selling for))\b/.test(lower)) {
    return { intent: "price", cardQuery: cardQueryFromQuestion(text), grade: gradeFromQuery(text, null), grader: null };
  }
  if (/\b(listings?|for sale|who(?:'s| is) selling)\b/.test(lower)) {
    return { intent: "listings", cardQuery: cardQueryFromQuestion(text), grade: gradeFromQuery(text, null), grader: null };
  }
  if (/\b(show (?:me )?(?:the )?card|card (?:info|details?)|what(?:'s| is) (?:this|that|the) card)\b/.test(lower)) {
    return { intent: "card", cardQuery: cardQueryFromQuestion(text), grade: null, grader: null };
  }
  return { intent: "ask", cardQuery: cardQueryFromQuestion(text), grade: null, grader: null };
}

export type NaturalDeps = {
  popcount?: (query: string, grade: GradeAsk | "raw" | null, grader: PopGrader) => Promise<BotPopcountResult>;
  price?: (query: string, grade: GradeAsk | "raw" | null) => Promise<BotPriceResult>;
  lastsold?: (query: string, grade: GradeAsk | "raw" | null, grader: BotGrader | null) => Promise<BotLastsoldResult>;
  listings?: (query: string, grade: GradeAsk | "raw" | null) => Promise<BotListingsResult>;
  card?: (query: string) => Promise<BotCardDetail>;
  /** Watch one eBay listing. Defaults to the real createListingWatch against the default store. */
  watchListing?: (userId: string, input: { link: string; maxBidCents: number | null }) => Promise<CreateListingWatchResult>;
  /** The general-AI agent (Gemini + tools). Defaults to runGeneralAsk; the old runAsk path is kept for tests. */
  ask?: (question: string, userId: string | null, seller: DraftSeller | null, aiDeps?: GeneralAskDeps) => Promise<BotAskResult | GeneralAskResult>;
  ai?: GeneralAskDeps;
};

export type NaturalResult =
  | { intent: "popcount"; cardQuery: string; result: BotPopcountResult }
  | { intent: "price"; cardQuery: string; result: BotPriceResult }
  | { intent: "lastsold"; cardQuery: string; result: BotLastsoldResult }
  | { intent: "listings"; cardQuery: string; result: BotListingsResult }
  | { intent: "card"; cardQuery: string; result: BotCardDetail }
  | { intent: "ask"; cardQuery: string; question: string; result: BotAskResult | GeneralAskResult }
  | { intent: "cert"; cardQuery: string }
  | { intent: "watch-listing"; link: string; maxBidCents: number | null; result: CreateListingWatchResult }
  | { intent: "flow"; reply: string };

/**
 * Run one addressed message through the same lookups the slash
 * commands use. Deps are injectable so tests never call a live API.
 * Throws RangeError for multi-line input over the resolver's line
 * cap, exactly like the slash commands — the caller turns that into
 * "keep it to one question".
 *
 * Order matters: an in-progress listing walkthrough eats the
 * message first (the user is answering the bot's question); a sell
 * request starts one; the scripted lookups are fast paths; anything
 * else goes to the general-AI agent.
 */
export async function runNaturalLanguage(
  text: string,
  userId: string | null,
  deps: NaturalDeps = {},
  context: NaturalContext = {},
): Promise<NaturalResult> {
  const seller = context.seller ?? null;
  const attachments = context.attachments ?? [];
  const origin = context.origin ?? "https://charsi-app.vercel.app";

  // 1. Listing walkthrough in progress — the message answers the bot.
  if (userId && context.flowStore) {
    const flow = context.flowStore.get(userId);
    if (flow) {
      const outcome = await advanceListingFlow(flow, text, attachments);
      if (outcome.state) context.flowStore.set(userId, outcome.state);
      else context.flowStore.delete(userId);
      return { intent: "flow", reply: outcome.reply };
    }
  }

  const parsed = detectNaturalIntent(text);
  switch (parsed.intent) {
    case "watch-listing": {
      const detected = parsed.listingWatch!;
      if (detected.maxError) {
        return { intent: "flow", reply: detected.maxError };
      }
      if (!userId) {
        return { intent: "flow", reply: "I can't tell who you are from here — sign in on the site and watch it from your wishlist, or run /watch-listing." };
      }
      const run =
        deps.watchListing ??
        ((id: string, input: { link: string; maxBidCents: number | null }) =>
          createListingWatch(id, input, { store: defaultListingWatchStore }));
      return {
        intent: "watch-listing",
        link: detected.link,
        maxBidCents: detected.maxBidCents,
        result: await run(userId, { link: detected.link, maxBidCents: detected.maxBidCents }),
      };
    }
    case "popcount": {
      const run = deps.popcount ?? ((query, grade, grader) => runPopcountLookup(query, grade, grader));
      return { intent: "popcount", cardQuery: parsed.cardQuery, result: await run(parsed.cardQuery, parsed.grade, parsed.grader ?? "PSA") };
    }
    case "cert":
      return { intent: "cert", cardQuery: parsed.cardQuery };
    case "sell": {
      // "How do I sell" gets the link and still starts the
      // walkthrough; a plain sell request just starts it. Without a
      // known seller the bot cannot create the draft later, so it
      // answers with the link instead of starting a dead walkthrough.
      if (!seller) {
        return { intent: "flow", reply: `List it from your collection here: ${origin}/listings/new — sign in on the site, pick the card, and publish. Or talk to me here once you're signed in and I'll walk you through it.` };
      }
      const howToUrl = parsed.howTo ? `${origin}/listings/new` : null;
      const started = startListingFlow(seller, howToUrl);
      if (context.flowStore && userId) context.flowStore.set(userId, started.state);
      return { intent: "flow", reply: started.reply };
    }
    case "price": {
      const run = deps.price ?? ((query, grade) => runPriceLookup(query, grade));
      return { intent: "price", cardQuery: parsed.cardQuery, result: await run(parsed.cardQuery, parsed.grade) };
    }
    case "lastsold": {
      const run = deps.lastsold ?? ((query, grade, grader) => runLastsoldLookup(query, grade, grader));
      // Popcount graders include SGC; last-sold only knows PSA/BGS/CGC.
      const grader = parsed.grader === "SGC" ? null : parsed.grader;
      return { intent: "lastsold", cardQuery: parsed.cardQuery, result: await run(parsed.cardQuery, parsed.grade, grader) };
    }
    case "listings": {
      const run = deps.listings ?? ((query, grade) => runListingsLookup(query, grade, "newest"));
      return { intent: "listings", cardQuery: parsed.cardQuery, result: await run(parsed.cardQuery, parsed.grade) };
    }
    case "card": {
      const run = deps.card ?? ((query) => runCardDetail(query));
      return { intent: "card", cardQuery: parsed.cardQuery, result: await run(parsed.cardQuery) };
    }
    case "ask": {
      const run = deps.ask ?? ((question, id, s, aiDeps) => runGeneralAsk(question, id, s, aiDeps));
      return { intent: "ask", cardQuery: parsed.cardQuery, question: text, result: await run(text, userId, seller, deps.ai) };
    }
  }
}

export type NaturalReply = {
  content?: string;
  embeds?: DiscordEmbed[];
  components?: DiscordComponent[];
};

/** Type guard: the general-AI result carries kind "general"; the /ask result does not. */
function isGeneralAskResult(result: BotAskResult | GeneralAskResult): result is GeneralAskResult {
  return "kind" in result && result.kind === "general";
}

/**
 * Pure: format a lookup result the way the interactions route does —
 * same builders, same wording. The worker sends the result back to
 * the channel the question came from. `callerId` binds the Favorite
 * button on a card answer to the person who asked, as in /card.
 */
/**
 * Human voice (Dan, Dec 25 ~01:30am): the bot talks like a person,
 * not a help page — "hey yeah, here's the this, this, this". A
 * scripted lookup answer is a short human sentence up top, with the
 * facts (embeds) underneath — the same shape as an alert DM, which
 * reads like a person telling you and puts the details below. The
 * general-AI answers get their voice from the system prompt instead.
 */
export function naturalLeadLine(
  intent: "popcount" | "price" | "lastsold" | "listings" | "card",
  cardName: string,
  gradeText = "",
): string {
  const graded = gradeText ? ` ${gradeText}` : "";
  switch (intent) {
    case "popcount":
      return `hey yeah — here's the pop count for ${cardName}${graded}:`;
    case "price":
      return `hey yeah — here's what ${cardName}${graded} is going for:`;
    case "lastsold":
      return `yeah, here's what ${cardName}${graded} has been selling for:`;
    case "listings":
      return `yeah, here's what's listed for ${cardName}${graded} right now:`;
    case "card":
      return `here's ${cardName}${graded}:`;
  }
}

/** "PSA 8", "raw", or "" — the grade words for a lead line. */
export function gradeText(grade: GradeAsk | "raw" | null): string {
  if (!grade) return "";
  if (grade === "raw") return "raw";
  return `${grade.company} ${grade.grade}`;
}

export function formatNaturalReply(nl: NaturalResult, origin: string, callerId: string | null = null): NaturalReply {
  switch (nl.intent) {
    case "popcount":
      return nl.result.ok
        ? { content: naturalLeadLine("popcount", nl.result.card.name, gradeText(nl.result.grade)), embeds: buildPopcountEmbeds(nl.result, origin) }
        : buildNoMatchBody(nl.cardQuery, nl.result, "popcount", null, "newest", nl.result.finish, origin);
    case "price":
      return nl.result.ok
        ? { content: naturalLeadLine("price", nl.result.card.name, gradeText(nl.result.grade)), embeds: [buildPriceEmbed(nl.result, origin)] }
        : buildNoMatchBody(nl.cardQuery, nl.result, "price", null, "newest", nl.result.finish, origin);
    case "lastsold":
      return nl.result.ok
        ? { content: naturalLeadLine("lastsold", nl.result.card.name, gradeText(nl.result.grade)), embeds: buildLastsoldEmbeds(nl.result, origin) }
        : buildNoMatchBody(nl.cardQuery, nl.result, "lastsold", null, "newest", nl.result.finish, origin);
    case "listings":
      return nl.result.ok
        ? { content: naturalLeadLine("listings", nl.result.card.name, gradeText(nl.result.grade)), embeds: buildListingsEmbeds(nl.result, origin) }
        : buildNoMatchBody(nl.cardQuery, nl.result, "listings", null, "newest", nl.result.finish, origin);
    case "card":
      return nl.result.ok
        ? { content: naturalLeadLine("card", nl.result.card.name), embeds: [buildCardEmbed(nl.result, origin)], components: buildFavoriteButton(nl.result.card, nl.result.finish, callerId) }
        : buildNoMatchBody(nl.cardQuery, nl.result, "card", null, "newest", nl.result.finish, origin);
    case "ask": {
      // The general-AI agent answers in plain text; the old /ask
      // result still formats through its embed builder.
      if (isGeneralAskResult(nl.result)) {
        if (nl.result.ok) return { content: nl.result.text };
        if (nl.result.reason === "missing-key") return { content: "I can't answer AI questions yet — the Gemini key isn't set. Once GEMINI_API_KEY is set, I'll be able to chat properly." };
        if (nl.result.reason === "rate-limited") return { content: "I'm being rate-limited right now — give me a minute and ask again." };
        return { content: "Something went wrong looking that up — try again, or try /popcount or /ask." };
      }
      return buildAskBody(nl.result, origin, nl.question, callerId);
    }
    case "cert":
      return buildPsaAskBody("cert");
    case "watch-listing":
      return { content: listingWatchReplyText(nl.result, nl.maxBidCents) };
    case "flow":
      // A listing-walkthrough turn (or its start): plain text, one
      // question at a time. The worker posts it as an ordinary
      // channel message, so it reads like any other message.
      return { content: nl.reply };
  }
}
