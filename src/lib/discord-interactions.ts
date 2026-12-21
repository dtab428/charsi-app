import { CHARSI_GOLD, type DiscordEmbed } from "./discord";
import type {
  BotAskResult,
  BotCardDetail,
  BotCardResult,
  BotGrader,
  BotLastsoldResult,
  BotListingsResult,
  BotPriceResult,
  CardMarketSummary,
  CardSoldSummary,
  CardSummary,
  PsaQuestionKind,
} from "./discord-commands";
import { money, quoteDate } from "./format";
import { gradesInTitle, type GradeAsk } from "./listing-match";
import type { BotSort } from "./discord-commands";
import type { Listing } from "./types";

/**
 * Discord interaction layer (slice 2: /listings + /card). This file
 * knows Discord's shapes — interaction payloads, slash command
 * definitions, embeds, buttons, follow-ups — and nothing about where
 * card data comes from. The command logic lives in discord-commands.ts;
 * the route in /api/discord/interactions does the verify + dispatch.
 */

const DISCORD_API = "https://discord.com/api/v10";

export type DiscordInteraction = {
  type: number;
  id?: string;
  token?: string;
  application_id?: string;
  data?: {
    name?: string;
    custom_id?: string;
    options?: { name: string; type?: number; value?: unknown }[];
  };
  member?: { user?: { id?: string; username?: string } };
  user?: { id?: string; username?: string };
};

export type SlashCommandOption = {
  name: string;
  description: string;
  type: number;
  required?: boolean;
  choices?: { name: string; value: string }[];
};

export type SlashCommandDefinition = {
  name: string;
  description: string;
  options: SlashCommandOption[];
};

/**
 * The slash commands this bot offers, in Discord's registration shape.
 * The register script (scripts/discord-register-commands.ts) sends this
 * array to Discord. Option type 3 is a string. Keep names and
 * descriptions short — Discord caps descriptions at 100 characters.
 */
export const SLASH_COMMANDS: SlashCommandDefinition[] = [
  {
    name: "listings",
    description: "Live eBay listings for a Pokémon card",
    options: [
      { name: "card", description: "Card name, e.g. Karen's Umbreon", type: 3, required: true },
      { name: "grade", description: "Grade, e.g. PSA 8 (blank for any grade)", type: 3, required: false },
      {
        name: "sort",
        description: "How to order the listings",
        type: 3,
        required: false,
        choices: [
          { name: "Newest first", value: "newest" },
          { name: "Ending soonest", value: "ending-soonest" },
        ],
      },
    ],
  },
  {
    name: "card",
    description: "Card details from the Charsi catalog",
    options: [{ name: "card", description: "Card name, e.g. Rayquaza ex 039", type: 3, required: true }],
  },
  {
    name: "ask",
    description: "Ask Charsi's AI about a card",
    options: [{ name: "question", description: "Your question, e.g. what's Karen's Umbreon worth?", type: 3, required: true }],
  },
  {
    name: "lastsold",
    description: "Latest real sold prices for a Pokémon card",
    options: [
      { name: "card", description: "Card name, e.g. Karen's Umbreon", type: 3, required: true },
      { name: "grade", description: "Grade, e.g. PSA 8 (blank = raw sales)", type: 3, required: false },
      {
        name: "grader",
        description: "Grader for the sales",
        type: 3,
        required: false,
        choices: [
          { name: "PSA", value: "PSA" },
          { name: "BGS", value: "BGS" },
          { name: "CGC", value: "CGC" },
        ],
      },
    ],
  },
  {
    name: "price",
    description: "Price estimate from recent sales and live listings",
    options: [
      { name: "card", description: "Card name, e.g. Karen's Umbreon", type: 3, required: true },
      { name: "grade", description: "Grade, e.g. PSA 8 (blank = raw sales)", type: 3, required: false },
    ],
  },
];

export function parseInteractionOptions(data: DiscordInteraction["data"]): {
  card: string;
  grade: string | undefined;
  sort: string | undefined;
  question: string;
  grader: string | undefined;
} {
  const options = data?.options ?? [];
  const get = (name: string): unknown => options.find((option) => option.name === name)?.value;
  const card = get("card");
  const grade = get("grade");
  const sort = get("sort");
  const question = get("question");
  const grader = get("grader");
  return {
    card: typeof card === "string" ? card : "",
    grade: typeof grade === "string" ? grade : undefined,
    sort: typeof sort === "string" ? sort : undefined,
    question: typeof question === "string" ? question : "",
    grader: typeof grader === "string" ? grader : undefined,
  };
}

export function interactionUserId(interaction: DiscordInteraction): string | null {
  const id = interaction.member?.user?.id ?? interaction.user?.id;
  return typeof id === "string" ? id : null;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function relativeParts(ms: number): string {
  const minutes = Math.floor(Math.abs(ms) / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** Pure: "ends in 2d 4h" / "listed 5h ago" for a listing row, or "" when it carries no usable date. */
export function describeListingTiming(listing: Listing, now: Date): string {
  const nowMs = now.getTime();
  if (listing.endsAt) {
    const endMs = Date.parse(listing.endsAt);
    if (Number.isFinite(endMs)) return endMs >= nowMs ? `ends in ${relativeParts(endMs - nowMs)}` : "ended";
  }
  if (listing.listedAt) {
    const listedMs = Date.parse(listing.listedAt);
    if (Number.isFinite(listedMs)) return listedMs <= nowMs ? `listed ${relativeParts(nowMs - listedMs)} ago` : "just listed";
  }
  return "";
}

function gradeLabel(grade: GradeAsk | "raw" | null): string {
  if (!grade) return "";
  if (grade === "raw") return " · raw";
  return ` · ${grade.company} ${grade.grade}`;
}

function finishLabel(finish: "normal" | "holo" | "reverse" | null): string {
  if (finish === "reverse") return "Reverse Holo";
  if (finish === "holo") return "Holo";
  if (finish === "normal") return "Normal";
  return "";
}

/**
 * One embed for a catalog card, leading with the card itself: large
 * image, set, number, rarity, and the prints the feed reports. The
 * market line is a structured summary — live eBay count + price range,
 * cached sold median when there is one — never a single listing. The
 * requested finish (when the query named one) is shown on the card
 * and marks its print in the list.
 */
/** The "Live eBay" field: a count + price range, never a single listing. Shared by the /card and /ask embeds. */
function marketField(market: CardMarketSummary): { name: string; value: string } {
  if (!market.configured) {
    return { name: "Live eBay", value: "eBay isn't connected right now, so I can't check live listings." };
  }
  if (market.count === 0) {
    return { name: "Live eBay", value: "No live listings right now." };
  }
  if (market.min != null && market.max != null) {
    const range = market.min === market.max ? money(market.min, "USD") : `${money(market.min, "USD")} – ${money(market.max, "USD")}`;
    return { name: "Live eBay", value: `${market.count} live listing${market.count === 1 ? "" : "s"} · ${range}` };
  }
  return { name: "Live eBay", value: `${market.count} live listing${market.count === 1 ? "" : "s"} · prices not shown` };
}

/** The "Recent sales" field: the cached sold median, or the honest empty state. Shared by the /card and /ask embeds. */
function soldField(sold: CardSoldSummary | null): { name: string; value: string } {
  if (sold) {
    return {
      name: "Recent sales",
      value: `Median ${money(sold.medianCents / 100, "USD")} · ${sold.saleCount} sale${sold.saleCount === 1 ? "" : "s"} · as of ${quoteDate(sold.day) ?? sold.day}`,
    };
  }
  return { name: "Recent sales", value: "No recent sold data on file — favorite this print on Charsi to start tracking it." };
}

export function buildCardEmbed(detail: Extract<BotCardDetail, { ok: true }>, origin: string): DiscordEmbed {
  const { card, finish, prints, requestedPrint, market, sold } = detail;
  const finishText = finishLabel(finish);
  const description = `${card.setName} · #${card.number}${card.rarity ? ` · ${card.rarity}` : ""}${finishText ? ` · ${finishText}` : ""}`;
  const fields: { name: string; value: string }[] = [];
  if (prints.length > 0) {
    const shown = prints.slice(0, 8);
    const labels = shown.map((print) => (requestedPrint && print.slug === requestedPrint.slug ? `**${print.label}**` : print.label));
    const more = prints.length > shown.length ? ` +${prints.length - shown.length} more` : "";
    fields.push({ name: "Prints", value: `${labels.join(", ")}${more}` });
  }
  fields.push(marketField(market));
  fields.push(soldField(sold));
  fields.push({
    name: "More",
    value: `[View on Charsi](${origin}${card.url}) · [Search eBay](${card.ebayUrl})`,
  });
  return {
    title: card.name,
    url: `${origin}${card.url}`,
    description,
    color: CHARSI_GOLD,
    image: card.image ? { url: card.image } : undefined,
    fields,
    footer: sold ? { text: "Sold data by SoldComps.io — past sales, not a guaranteed price." } : undefined,
  };
}

/**
 * One embed for a /ask answer: the AI's short answer leads, then the
 * same structured market + sold fields /card shows, so the numbers the
 * answer is grounded in are visible next to it. The card image and
 * the Charsi link stay, like /card.
 */
export function buildAskEmbed(result: Extract<BotAskResult, { ok: true }>, origin: string): DiscordEmbed {
  const { card, detail, answer } = result;
  const { market, sold } = detail;
  const footer = result.degraded
    ? "The AI took too long — here's the data instead. Sold data by SoldComps.io — not a price guarantee."
    : sold
      ? "AI answer from Charsi's catalog, live listings, and recent sales. Sold data by SoldComps.io — not a price guarantee."
      : "AI answer from Charsi's catalog, live listings, and recent sales — not a price guarantee.";
  return {
    title: card.name,
    url: `${origin}${card.url}`,
    description: answer,
    color: CHARSI_GOLD,
    image: card.image ? { url: card.image } : undefined,
    fields: [
      marketField(market),
      soldField(sold),
      { name: "More", value: `[View on Charsi](${origin}${card.url}) · [Search eBay](${card.ebayUrl})` },
    ],
    footer: { text: footer },
  };
}

/** Plain replies for /ask failures that never reach the model. */
export const ASK_MISSING_KEY = "I can't answer AI questions yet — the Gemini key isn't set. Once GEMINI_API_KEY is set in Vercel, /ask will work.";
export const ASK_RATE_LIMITED = "I'm getting a lot of questions right now — give it a minute and ask again.";
export const ASK_FAILED = "Something went wrong answering that. Try again in a moment.";

/**
 * The deterministic reply for a PSA question /ask refuses to send to
 * the LLM: population counts, cert lookups, and slab photos all need
 * the PSA key, and PSA Data may never enter a prompt. No Gemini call
 * is made for these — this is the whole answer.
 */
export function buildPsaAskBody(kind: PsaQuestionKind): { content: string } {
  if (kind === "popcount") {
    return {
      content:
        "Population counts need the PSA key — /popcount isn't live yet. Once the PSA Cert API key is stored, /popcount <card> will answer that. /card <card> shows the card, live listings, and recent sales in the meantime.",
    };
  }
  return {
    content:
      "Cert lookups need the PSA key — /cert isn't live yet. Once the PSA Cert API key is stored, /cert <number> will show the card, grade, and slab photo. /card <card> shows the card, live listings, and recent sales in the meantime.",
  };
}

/** The whole /ask reply body for any outcome — the route uses one call in both the deferred and the no-token paths. */
export function buildAskBody(
  result: BotAskResult,
  origin: string,
  question: string,
): { content?: string; embeds?: DiscordEmbed[]; components?: NoMatchBody["components"] } {
  if (result.ok) return { embeds: [buildAskEmbed(result, origin)] };
  if (result.reason === "ambiguous" || result.reason === "unmatched") {
    return buildNoMatchBody(question, result, "ask", null, "newest", result.finish, origin, question);
  }
  if (result.reason === "psa") return buildPsaAskBody(result.psaKind);
  if (result.reason === "missing-key") return { content: ASK_MISSING_KEY };
  if (result.reason === "rate-limited") return { content: ASK_RATE_LIMITED };
  return { content: ASK_FAILED };
}

/** Embeds for a /listings answer: up to 5 listings, prices in USD, links to each listing and back to the Charsi card page. */
export function buildListingsEmbeds(result: Extract<BotListingsResult, { ok: true }>, origin: string): DiscordEmbed[] {
  const { card } = result;
  if (!result.configured) {
    return [
      {
        title: `${card.name} — live eBay listings`,
        description: "eBay isn't connected right now, so I can't check live listings.",
        color: CHARSI_GOLD,
      },
    ];
  }
  if (result.listings.length === 0) {
    return [
      {
        title: `${card.name} — live eBay listings`,
        url: result.searchUrl || undefined,
        description: `No live listings found for ${card.name}${gradeLabel(result.grade)} right now.`,
        color: CHARSI_GOLD,
        fields: [{ name: "View on Charsi", value: `[Open card page](${origin}${card.url})` }],
      },
    ];
  }
  const now = new Date();
  const fields = result.listings.map((listing) => {
    const price = listing.price != null ? money(listing.price, listing.currency) : "Price not shown";
    const timing = describeListingTiming(listing, now);
    const bids = listing.bids != null && listing.bids > 0 ? ` · ${listing.bids} bid${listing.bids === 1 ? "" : "s"}` : "";
    return {
      name: truncate(`${price}${timing ? ` · ${timing}` : ""}${bids}`, 256),
      value: `[${truncate(listing.title, 200)}](${listing.url})`,
    };
  });
  fields.push({ name: "View on Charsi", value: `[Open card page](${origin}${card.url})` });
  return [
    {
      title: `${card.name} — live eBay listings`,
      url: result.searchUrl || undefined,
      description: `Sorted ${result.sort === "newest" ? "newest first" : "ending soonest"}${gradeLabel(result.grade)} · prices in USD`,
      color: CHARSI_GOLD,
      fields,
    },
  ];
}

/** The filter a lastsold/price answer was scoped to, in words — never implied. No grade and no grader means the raw query, so it says raw. */
function soldFilterLabel(grade: GradeAsk | "raw" | null, grader: BotGrader | null): string {
  if (grade === "raw") return "raw sales";
  if (grade) return `${grade.company} ${grade.grade}`;
  if (grader) return `${grader} sales (any grade)`;
  return "raw sales";
}

/**
 * Embeds for a /lastsold answer: the newest real sales, most recent
 * first — price, date, marketplace, link — plus the stats median
 * across every matching sale. Empty is an honest "no recent sales",
 * never a fabricated price.
 */
export function buildLastsoldEmbeds(result: Extract<BotLastsoldResult, { ok: true }>, origin: string): DiscordEmbed[] {
  const { card } = result;
  const filter = soldFilterLabel(result.grade, result.grader);
  if (!result.configured) {
    return [
      {
        title: `${card.name} — recent sales`,
        description: "SoldComps isn't connected right now, so I can't check recent sales.",
        color: CHARSI_GOLD,
      },
    ];
  }
  if (result.sales.length === 0) {
    return [
      {
        title: `${card.name} — recent sales`,
        description: `No recent sales found for ${card.name} (${filter}) on eBay.`,
        color: CHARSI_GOLD,
        fields: [{ name: "View on Charsi", value: `[Open card page](${origin}${card.url})` }],
      },
    ];
  }
  const medianLine =
    result.medianCents != null
      ? `Median ${money(result.medianCents / 100, "USD")} across ${result.saleCount} sale${result.saleCount === 1 ? "" : "s"} · ${filter}`
      : `Latest eBay sales · ${filter}`;
  const fields = result.sales.map((sale) => {
    const date = sale.soldAt ? quoteDate(sale.soldAt) : null;
    const name = truncate(`${money(sale.priceCents / 100, "USD")}${date ? ` · ${date}` : ""} · ${sale.source}`, 256);
    const value = sale.url ? `[${truncate(sale.title, 200)}](${sale.url})` : truncate(sale.title, 200) || "Sale";
    return { name, value };
  });
  fields.push({ name: "View on Charsi", value: `[Open card page](${origin}${card.url})` });
  return [
    {
      title: `${card.name} — recent sales`,
      description: medianLine,
      color: CHARSI_GOLD,
      image: card.image ? { url: card.image } : undefined,
      fields,
      footer: { text: "Sold data by SoldComps.io — past sales, not a guaranteed price." },
    },
  ];
}

/**
 * One embed for a /price answer: the derived estimate leads, then the
 * two inputs it came from — the sold median and the live listing
 * range — so the basis is visible next to the number. Labelled an
 * estimate throughout, never a price guarantee.
 */
export function buildPriceEmbed(result: Extract<BotPriceResult, { ok: true }>, origin: string): DiscordEmbed {
  const { card, estimate, lastsold, market } = result;
  const filter = soldFilterLabel(result.grade, null);
  const estimateText =
    estimate.kind === "range"
      ? `${money(estimate.lowCents / 100, "USD")} – ${money(estimate.highCents / 100, "USD")}`
      : estimate.kind === "single"
        ? money(estimate.cents / 100, "USD")
        : "No estimate — no recent sales or live listings on file.";
  const salesValue = !lastsold.configured
    ? "SoldComps isn't connected right now, so no recent sales in this estimate."
    : lastsold.medianCents != null
      ? `Median ${money(lastsold.medianCents / 100, "USD")} · ${lastsold.saleCount} sale${lastsold.saleCount === 1 ? "" : "s"} · ${filter}`
      : `No recent sales found on eBay (${filter}).`;
  return {
    title: `${card.name} — price estimate`,
    url: `${origin}${card.url}`,
    description: `Estimated value: ${estimateText} — an estimate, not a price guarantee.`,
    color: CHARSI_GOLD,
    image: card.image ? { url: card.image } : undefined,
    fields: [
      { name: "Recent sales", value: salesValue },
      marketField(market),
      { name: "More", value: `[View on Charsi](${origin}${card.url}) · [Search eBay](${card.ebayUrl})` },
    ],
    footer: { text: "Estimate from recent eBay sales (SoldComps.io) and live listings — not a price guarantee." },
  };
}

/**
 * Disambiguation buttons for an ambiguous or unmatched query: up to 3
 * candidates, each a button whose custom_id carries everything the
 * follow-up needs (command, card id, grade, sort, finish). Discord caps
 * custom_id at 100 characters and button labels at 80.
 */
export function encodeDisambiguationId(
  command: "listings" | "card",
  cardId: string,
  grade: GradeAsk | "raw" | null,
  sort: BotSort,
  finish: "normal" | "holo" | "reverse" | null = null,
): string {
  const finishPart = finish === "holo" ? "h" : finish === "reverse" ? "r" : "-";
  if (command === "card") return `c:${cardId}:${finishPart}`;
  const gradePart = !grade ? "-" : grade === "raw" ? "raw" : `${grade.company}${grade.grade}`;
  return `l:${cardId}:${gradePart}:${sort === "ending-soonest" ? "e" : "n"}:${finishPart}`;
}

export type DecodedDisambiguationId = {
  command: "listings" | "card" | "ask" | "lastsold" | "price";
  cardId: string;
  grade: GradeAsk | "raw" | null;
  sort: BotSort;
  finish: "normal" | "holo" | "reverse" | null;
  /** The original /ask question, carried on ask buttons only. */
  question?: string;
  /** The grader filter, carried on lastsold buttons only. */
  grader?: BotGrader | null;
};

function gradePartForId(grade: GradeAsk | "raw" | null): string {
  return !grade ? "-" : grade === "raw" ? "raw" : `${grade.company}${grade.grade}`;
}

function graderPartForId(grader: BotGrader | null): string {
  return !grader ? "-" : grader === "PSA" ? "P" : grader === "BGS" ? "B" : "C";
}

function finishPartForId(finish: "normal" | "holo" | "reverse" | null): string {
  return finish === "holo" ? "h" : finish === "reverse" ? "r" : "-";
}

/**
 * A /lastsold disambiguation button: `s:<cardId>:<grade>:<grader>:<finish>`.
 * Discord caps custom_id at 100 characters; card ids are short, so it
 * always fits.
 */
export function encodeLastsoldDisambiguationId(
  cardId: string,
  grade: GradeAsk | "raw" | null,
  grader: BotGrader | null,
  finish: "normal" | "holo" | "reverse" | null,
): string {
  return `s:${cardId}:${gradePartForId(grade)}:${graderPartForId(grader)}:${finishPartForId(finish)}`;
}

/** A /price disambiguation button: `p:<cardId>:<grade>:<finish>`. */
export function encodePriceDisambiguationId(
  cardId: string,
  grade: GradeAsk | "raw" | null,
  finish: "normal" | "holo" | "reverse" | null,
): string {
  return `p:${cardId}:${gradePartForId(grade)}:${finishPartForId(finish)}`;
}

function decodeGradePart(gradePart: string): GradeAsk | "raw" | null | "invalid" {
  if (gradePart === "raw") return "raw";
  if (gradePart === "-") return null;
  const found = gradesInTitle(gradePart);
  if (found.length !== 1) return "invalid";
  return found[0] as GradeAsk;
}

function decodeGraderPart(graderPart: string): BotGrader | null | "invalid" {
  if (graderPart === "P") return "PSA";
  if (graderPart === "B") return "BGS";
  if (graderPart === "C") return "CGC";
  if (graderPart === "-") return null;
  return "invalid";
}

function decodeFinishPart(finishPart: string): "normal" | "holo" | "reverse" | null | "invalid" {
  if (finishPart === "h") return "holo";
  if (finishPart === "r") return "reverse";
  if (finishPart === "-") return null;
  return "invalid";
}

export function decodeDisambiguationId(customId: string): DecodedDisambiguationId | null {
  if (!customId || customId.length > 100) return null;
  const parts = customId.split(":");
  if (parts[0] === "a" && parts.length === 4 && parts[1]) {
    const finishPart = parts[2] ?? "-";
    const finish = finishPart === "h" ? "holo" : finishPart === "r" ? "reverse" : finishPart === "-" ? null : "invalid";
    if (finish === "invalid") return null;
    let question: string;
    try {
      question = decodeURIComponent(parts[3] ?? "");
    } catch {
      return null;
    }
    if (!question.trim()) return null;
    return { command: "ask", cardId: parts[1], grade: null, sort: "newest", finish, question };
  }
  if (parts[0] === "c" && (parts.length === 2 || parts.length === 3) && parts[1]) {
    const finishPart = parts[2] ?? "-";
    const finish = finishPart === "h" ? "holo" : finishPart === "r" ? "reverse" : finishPart === "-" ? null : "invalid";
    if (finish === "invalid") return null;
    return { command: "card", cardId: parts[1], grade: null, sort: "newest", finish };
  }
  if (parts[0] === "l" && parts.length === 5 && parts[1]) {
    const gradePart = parts[2] ?? "-";
    let grade: GradeAsk | "raw" | null = null;
    if (gradePart === "raw") grade = "raw";
    else if (gradePart !== "-") {
      const found = gradesInTitle(gradePart);
      if (found.length !== 1) return null;
      grade = found[0] as GradeAsk;
    }
    const sort = parts[3] === "e" ? "ending-soonest" : parts[3] === "n" ? "newest" : null;
    if (!sort) return null;
    const finishPart = parts[4] ?? "-";
    const finish = finishPart === "h" ? "holo" : finishPart === "r" ? "reverse" : finishPart === "-" ? null : "invalid";
    if (finish === "invalid") return null;
    return { command: "listings", cardId: parts[1], grade, sort, finish };
  }
  if (parts[0] === "s" && parts.length === 5 && parts[1]) {
    const grade = decodeGradePart(parts[2] ?? "-");
    if (grade === "invalid") return null;
    const grader = decodeGraderPart(parts[3] ?? "-");
    if (grader === "invalid") return null;
    const finish = decodeFinishPart(parts[4] ?? "-");
    if (finish === "invalid") return null;
    return { command: "lastsold", cardId: parts[1], grade, sort: "newest", finish, grader };
  }
  if (parts[0] === "p" && parts.length === 4 && parts[1]) {
    const grade = decodeGradePart(parts[2] ?? "-");
    if (grade === "invalid") return null;
    const finish = decodeFinishPart(parts[3] ?? "-");
    if (finish === "invalid") return null;
    return { command: "price", cardId: parts[1], grade, sort: "newest", finish, grader: null };
  }
  return null;
}

/**
 * An /ask disambiguation button: `a:<cardId>:<finish>:<question>`,
 * with the question percent-encoded so its colons can't break the
 * split. Discord caps custom_id at 100 characters, so a long question
 * doesn't fit — null then, and the caller falls back to a text-only
 * candidate list instead of a button that would drop the question.
 */
export function encodeAskDisambiguationId(
  cardId: string,
  finish: "normal" | "holo" | "reverse" | null,
  question: string,
): string | null {
  const finishPart = finish === "holo" ? "h" : finish === "reverse" ? "r" : "-";
  const id = `a:${cardId}:${finishPart}:${encodeURIComponent(question)}`;
  return id.length <= 100 ? id : null;
}

/**
 * Pure: a disambiguation button label a human can tell apart — name,
 * set, and number, plus rarity when it fits, plus the requested finish
 * when it adds information (a reverse-holo ask; a holo ask is already
 * in most holo rarities). Discord caps labels at 80 characters.
 */
export function buildDisambiguationLabel(card: CardSummary, finish: "normal" | "holo" | "reverse" | null = null): string {
  const rarityPart = card.rarity ? ` · ${card.rarity}` : "";
  const finishPart = finish === "reverse" && !/reverse/i.test(card.rarity) ? " · Reverse Holo" : "";
  const tail = ` #${card.number}${rarityPart}${finishPart}`;
  let label = `${card.name} · ${card.setName}${tail}`;
  if (label.length > 80) {
    // Shorten the set name first — the number is the distinguishing
    // part, so it must survive even when the set name is very long.
    const budget = 80 - card.name.length - 3 - tail.length;
    const setName = budget > 3 ? `${card.setName.slice(0, budget - 1)}…` : card.setName;
    label = `${card.name} · ${setName}${tail}`;
  }
  return truncate(label, 80);
}

/** One embed per disambiguation candidate: card image, set + number, rarity and the requested finish. Buttons stay the picker. */
export function buildDisambiguationEmbeds(
  alternatives: CardSummary[],
  finish: "normal" | "holo" | "reverse" | null,
  origin: string,
): DiscordEmbed[] {
  const finishText = finishLabel(finish);
  return alternatives.slice(0, 3).map((card) => ({
    title: `${card.name} · ${card.setName} #${card.number}`,
    url: origin ? `${origin}${card.url}` : undefined,
    description: `${card.rarity}${finishText ? ` · ${finishText}` : ""}`,
    color: CHARSI_GOLD,
    image: card.image ? { url: card.image } : undefined,
  }));
}

export type NoMatchBody = {
  content: string;
  embeds?: DiscordEmbed[];
  components?: { type: number; components: { type: number; style: number; label: string; custom_id: string }[] }[];
};

/** The reply for an ambiguous or unmatched card query: per-candidate preview embeds plus disambiguation buttons when the resolver found candidates. */
export function buildNoMatchBody(
  query: string,
  result:
    | Extract<BotListingsResult, { ok: false }>
    | Extract<BotCardResult, { ok: false }>
    | Extract<BotCardDetail, { ok: false }>
    | Extract<BotAskResult, { ok: false; reason: "ambiguous" | "unmatched" }>
    | Extract<BotLastsoldResult, { ok: false }>
    | Extract<BotPriceResult, { ok: false }>,
  command: "listings" | "card" | "ask" | "lastsold" | "price",
  grade: GradeAsk | "raw" | null = null,
  sort: BotSort = "newest",
  finish: "normal" | "holo" | "reverse" | null = null,
  origin = "",
  question = "",
  grader: BotGrader | null = null,
): NoMatchBody {
  const quoted = `“${query}”`;
  if (result.alternatives.length === 0) {
    return { content: `I couldn't find a card matching ${quoted}. Try the full card name, e.g. “Karen's Umbreon”.` };
  }
  const finishText = finishLabel(finish);
  const content =
    result.reason === "ambiguous"
      ? `I found a few cards matching ${quoted}${finishText ? ` (${finishText})` : ""} — which one did you mean?`
      : `I couldn't find a card matching ${quoted} — did you mean one of these?`;
  if (command === "ask") {
    // Ask buttons carry the original question, and a long question
    // doesn't fit in Discord's 100-character custom_id — those
    // candidates get no button, and when none fit the reply falls
    // back to the preview embeds plus a prompt to ask again with the
    // exact card name.
    const buttons = result.alternatives
      .slice(0, 3)
      .map((card) => {
        const customId = encodeAskDisambiguationId(card.id, finish, question);
        return customId ? { type: 2, style: 1, label: buildDisambiguationLabel(card, finish), custom_id: customId } : null;
      })
      .filter((button): button is { type: number; style: number; label: string; custom_id: string } => button !== null);
    if (buttons.length === 0) {
      return {
        content: `${content} Ask again with the exact card name — the question was too long to fit on the buttons.`,
        embeds: buildDisambiguationEmbeds(result.alternatives, finish, origin),
      };
    }
    return {
      content,
      embeds: buildDisambiguationEmbeds(result.alternatives, finish, origin),
      components: [{ type: 1, components: buttons }],
    };
  }
  return {
    content,
    embeds: buildDisambiguationEmbeds(result.alternatives, finish, origin),
    components: [
      {
        type: 1,
        components: result.alternatives.slice(0, 3).map((card) => {
          const customId =
            command === "lastsold"
              ? encodeLastsoldDisambiguationId(card.id, grade, grader, finish)
              : command === "price"
                ? encodePriceDisambiguationId(card.id, grade, finish)
                : encodeDisambiguationId(command, card.id, grade, sort, finish);
          return {
            type: 2,
            style: 1,
            label: buildDisambiguationLabel(card, finish),
            custom_id: customId,
          };
        }),
      },
    ],
  };
}

/**
 * Send a follow-up message to a deferred interaction (POST
 * /webhooks/{appId}/{token}). No bot token needed — the interaction
 * token is the auth. Returns false when Discord is unreachable.
 */
export async function sendFollowup(appId: string, token: string, body: Record<string, unknown>): Promise<boolean> {
  if (!appId || !token) return false;
  try {
    const response = await fetch(`${DISCORD_API}/webhooks/${appId}/${token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Edit the original response of a deferred interaction (PATCH .../messages/@original). Same auth story as sendFollowup. */
export async function editOriginal(appId: string, token: string, body: Record<string, unknown>): Promise<boolean> {
  if (!appId || !token) return false;
  try {
    const response = await fetch(`${DISCORD_API}/webhooks/${appId}/${token}/messages/@original`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Best-effort follow-up: try sendFollowup twice (a transient Discord
 * 5xx or network blip must not leave the user on "Thinking"), log
 * when both attempts fail, and never throw — the caller is usually
 * inside after(), where a throw would silently swallow the reply.
 * Returns true when Discord accepted the message.
 */
export async function sendFollowupBestEffort(appId: string, token: string, body: Record<string, unknown>): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      if (await sendFollowup(appId, token, body)) return true;
    } catch (error) {
      console.error("[discord] follow-up attempt failed", { attempt, error });
    }
    console.error("[discord] follow-up attempt rejected", { attempt });
  }
  console.error("[discord] follow-up failed twice; user left on Thinking");
  return false;
}

/** Best-effort editOriginal: same twice-and-log contract as sendFollowupBestEffort. */
export async function editOriginalBestEffort(appId: string, token: string, body: Record<string, unknown>): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      if (await editOriginal(appId, token, body)) return true;
    } catch (error) {
      console.error("[discord] edit-original attempt failed", { attempt, error });
    }
    console.error("[discord] edit-original attempt rejected", { attempt });
  }
  console.error("[discord] edit-original failed twice; user left on Thinking");
  return false;
}

/**
 * Hard deadline for a deferred interaction's work. `work` receives a
 * one-shot `send`: the first delivery wins, so a late answer can
 * never double-post after the timeout message, and the timeout
 * message can never double-post after a real answer. If `work`
 * hasn't delivered within `timeoutMs`, the timeout body goes
 * instead; if `work` throws, the fallback body goes. Never throws.
 *
 * This is the backstop for the 2026-12-21 /ask hang: stage
 * deadlines inside the lookup functions bound the known slow calls,
 * and this bounds everything else — the user always gets a reply
 * within `timeoutMs`, never an endless "Thinking".
 */
export async function runWithDeadline(
  work: (send: (body: Record<string, unknown>) => Promise<boolean>) => Promise<void>,
  deliver: (body: Record<string, unknown>) => Promise<boolean>,
  timeoutBody: Record<string, unknown>,
  fallbackBody: Record<string, unknown>,
  timeoutMs = 12_000,
): Promise<void> {
  let sent = false;
  const send = async (body: Record<string, unknown>): Promise<boolean> => {
    if (sent) return false;
    sent = true;
    return deliver(body);
  };
  let finished = false;
  const timer = setTimeout(() => {
    if (finished) return;
    finished = true;
    void send(timeoutBody);
  }, timeoutMs);
  try {
    await work(send);
  } catch (error) {
    console.error("[discord] deferred work threw", error);
    if (!finished) {
      finished = true;
      await send(fallbackBody);
    }
  } finally {
    finished = true;
    clearTimeout(timer);
  }
}
