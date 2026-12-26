import { CHARSI_GOLD, type DiscordEmbed } from "./discord";
import { ebaySoldItemUrl } from "./ebay-links";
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
import {
  displayGradeLabel,
  gradeLadder,
  gradeStats,
  type BotPopcountResult,
  type PopGrader,
} from "./popcount";
import { money, quoteDate } from "./format";
import { gradesInTitle, type GradeAsk } from "./listing-match";
import type { BotSort } from "./discord-commands";
import type { WatchAction } from "./discord-watch";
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
  /** The channel the command ran in — the drop announcement channel for /drop. */
  channel_id?: string;
  /** The server the command ran in — the drop's guild. */
  guild_id?: string;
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
  min_value?: number;
  max_value?: number;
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
  {
    name: "popcount",
    description: "Population count for a Pokémon card by grader",
    options: [
      { name: "card", description: "Card name, e.g. Karen's Umbreon", type: 3, required: true },
      {
        name: "grader",
        description: "Grader for the population",
        type: 3,
        required: false,
        choices: [
          { name: "PSA", value: "PSA" },
          { name: "BGS", value: "BGS" },
          { name: "CGC", value: "CGC" },
          { name: "SGC", value: "SGC" },
        ],
      },
      { name: "grade", description: "Grade, e.g. 8 (blank = full ladder)", type: 3, required: false },
    ],
  },
  {
    name: "watch",
    description: "Watch a card — get a DM when a fresh listing appears",
    options: [
      { name: "card", description: "Card name, e.g. Karen's Umbreon", type: 3, required: true },
      { name: "grade", description: "Grade, e.g. PSA 8 (blank = any grade)", type: 3, required: false },
      { name: "max-price", description: "Only alert under this price, e.g. $1,200", type: 3, required: false },
    ],
  },
  {
    name: "unwatch",
    description: "Stop watching a card",
    options: [
      { name: "card", description: "Card name, e.g. Karen's Umbreon", type: 3, required: true },
      { name: "grade", description: "Grade, e.g. PSA 8 (blank = the ungraded watch)", type: 3, required: false },
    ],
  },
  {
    name: "watch-listing",
    description: "Watch one eBay auction — DM before it ends, if it passes your max, and when it ends",
    options: [
      { name: "link", description: "The eBay listing link", type: 3, required: true },
      { name: "max", description: "Your max bid, e.g. $500 (blank = no max)", type: 3, required: false },
    ],
  },
  {
    name: "unwatch-listing",
    description: "Stop watching an eBay listing",
    options: [{ name: "link", description: "The eBay listing link", type: 3, required: true }],
  },
  {
    name: "watches",
    description: "Everything you're watching — eBay listings and cards",
    options: [],
  },
  {
    name: "alerts",
    description: "Show or change where your listing alerts go",
    options: [
      {
        name: "setting",
        description: "Where alerts go",
        type: 3,
        required: false,
        choices: [
          { name: "Off", value: "off" },
          { name: "On", value: "on" },
          { name: "Email", value: "email" },
          { name: "Discord DM", value: "discord" },
          { name: "Email + Discord DM", value: "both" },
        ],
      },
    ],
  },
  {
    name: "help",
    description: "What I can do — every command, one line each",
    options: [],
  },
  {
    name: "favorite",
    description: "Add a card to your Charsi wishlist",
    options: [
      { name: "card", description: "Card name, e.g. Karen's Umbreon", type: 3, required: true },
      { name: "grade", description: "Grade, e.g. PSA 8 (blank = any grade)", type: 3, required: false },
    ],
  },
  {
    name: "unfavorite",
    description: "Remove a card from your Charsi wishlist",
    options: [
      { name: "card", description: "Card name, e.g. Karen's Umbreon", type: 3, required: true },
      { name: "grade", description: "Grade, e.g. PSA 8 (blank = the ungraded favorite)", type: 3, required: false },
    ],
  },
  {
    name: "favorites",
    description: "List your Charsi wishlist",
    options: [],
  },
  {
    name: "drop",
    description: "Schedule a live drop — limited stock, goes live at a set time",
    options: [
      { name: "card", description: "Card name, e.g. Karen's Umbreon", type: 3, required: true },
      { name: "grade", description: "Grade, e.g. PSA 8 (blank = raw)", type: 3, required: false },
      { name: "price", description: "Price per unit, e.g. $50", type: 3, required: true },
      { name: "stock", description: "How many units, 1–100", type: 4, required: true, min_value: 1, max_value: 100 },
      { name: "starts", description: "When it goes live, e.g. in 2h or 2026-12-23T18:00:00Z", type: 3, required: true },
    ],
  },
  {
    name: "claim",
    description: "Claim one unit of a live drop",
    options: [{ name: "listing", description: "Listing id or Charsi link from the drop announcement", type: 3, required: true }],
  },
  {
    name: "ticket",
    description: "Open a support ticket with Charsi",
    options: [
      { name: "message", description: "What's wrong? e.g. my order never arrived", type: 3, required: true },
      { name: "listing", description: "Listing link or id, when the ticket is about a listing", type: 3, required: false },
      // Migration 036: an order id pre-fills the ticket with the exact
      // order (card, grade, buyer, seller, price, tracking), and a
      // category routes it through the right funnel. Re-register the
      // commands after this ships — registration is a manual script
      // run (scripts/discord-register-commands.ts), in flight
      // elsewhere; until it runs, Discord still offers the old options.
      { name: "order", description: "Order id, when the ticket is about an order — pre-fills the ticket", type: 3, required: false },
      {
        name: "category",
        description: "What kind of order problem is this?",
        type: 3,
        required: false,
        choices: [
          { name: "Order not received", value: "not_received" },
          { name: "Order taking too long", value: "taking_too_long" },
          { name: "Order not as described", value: "not_as_described" },
          { name: "Item arrived damaged", value: "damaged" },
          { name: "Wrong item received", value: "wrong_item" },
        ],
      },
    ],
  },
  {
    name: "report",
    description: "Report a bug on Charsi — Dan gets pinged",
    options: [
      { name: "message", description: "What broke? e.g. the card page jumps when I change grades", type: 3, required: true },
      { name: "where", description: "Where did it happen — page, server, or channel", type: 3, required: false },
    ],
  },
];

export function parseInteractionOptions(data: DiscordInteraction["data"]): {
  card: string;
  grade: string | undefined;
  sort: string | undefined;
  question: string;
  grader: string | undefined;
  setting: string | undefined;
  maxPrice: string | undefined;
  price: string | undefined;
  stock: number | undefined;
  starts: string | undefined;
  message: string;
  listing: string | undefined;
  order: string | undefined;
  category: string | undefined;
  where: string | undefined;
  link: string | undefined;
  max: string | undefined;
} {
  const options = data?.options ?? [];
  const get = (name: string): unknown => options.find((option) => option.name === name)?.value;
  const card = get("card");
  const grade = get("grade");
  const sort = get("sort");
  const question = get("question");
  const grader = get("grader");
  const setting = get("setting");
  const maxPrice = get("max-price");
  const price = get("price");
  const stock = get("stock");
  const starts = get("starts");
  const message = get("message");
  const listing = get("listing");
  const order = get("order");
  const category = get("category");
  const where = get("where");
  const link = get("link");
  const max = get("max");
  return {
    card: typeof card === "string" ? card : "",
    grade: typeof grade === "string" ? grade : undefined,
    sort: typeof sort === "string" ? sort : undefined,
    question: typeof question === "string" ? question : "",
    grader: typeof grader === "string" ? grader : undefined,
    setting: typeof setting === "string" ? setting : undefined,
    maxPrice: typeof maxPrice === "string" ? maxPrice : undefined,
    price: typeof price === "string" ? price : undefined,
    stock: typeof stock === "number" ? stock : undefined,
    starts: typeof starts === "string" ? starts : undefined,
    message: typeof message === "string" ? message : "",
    listing: typeof listing === "string" ? listing : undefined,
    order: typeof order === "string" ? order : undefined,
    category: typeof category === "string" ? category : undefined,
    where: typeof where === "string" ? where : undefined,
    link: typeof link === "string" ? link : undefined,
    max: typeof max === "string" ? max : undefined,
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
export const ASK_FAVORITE_NO_USER = "I couldn't tell who you are, so I can't favorite that — run /favorite <card> instead.";

/** The whole /help reply: every live command, one line each, straight from the registration list so it can never drift from what Discord offers. */
export function buildHelpBody(): { content: string } {
  const lines = SLASH_COMMANDS.map((command) => `/${command.name} — ${command.description}`);
  return {
    content: `Here's what I can do:\n${lines.join("\n")}\n\nFavorites live on Charsi too — anything you /favorite here shows up on your wishlist on the site, and anything you favorite there alerts here.`,
  };
}

/**
 * One embed for a /favorites answer: the caller's wishlist, newest
 * first, with grades and max prices. Empty is an honest "nothing
 * yet" with the command that fixes it — never another user's list.
 * Discord caps an embed description at 4096 characters, so a long
 * wishlist is cut off with a count instead of failing the reply.
 */
export function buildFavoritesEmbed(
  entries: { label: string; url: string }[],
  origin: string,
): DiscordEmbed {
  if (entries.length === 0) {
    return {
      title: "Your wishlist",
      description: "Nothing on your wishlist yet. Add a card with /favorite <card> — add a grade, e.g. /favorite Karen's Umbreon PSA 8, to watch just that grade.",
      color: CHARSI_GOLD,
      fields: [{ name: "View on Charsi", value: `[Open your wishlist](${origin}/favorites)` }],
    };
  }
  const lines: string[] = [];
  let shown = 0;
  for (const entry of entries) {
    const line = `- [${entry.label}](${entry.url})`;
    if (lines.join("\n").length + line.length + 1 > 3900) break;
    lines.push(line);
    shown += 1;
  }
  if (shown < entries.length) lines.push(`…and ${entries.length - shown} more — see them on Charsi.`);
  return {
    title: `Your wishlist (${entries.length})`,
    description: lines.join("\n"),
    color: CHARSI_GOLD,
    fields: [{ name: "View on Charsi", value: `[Open your wishlist](${origin}/favorites)` }],
  };
}

/**
 * A Favorite button for a /card or /ask reply: `f:<cardId>:<finish>:<callerId>`.
 * The caller id rides on the button so the handler can reject a press
 * from anyone but the person who ran the command (spec §9/§10: a
 * button only ever acts on the caller's own wishlist). Discord caps
 * custom_id at 100 characters; card ids are short and Discord user ids
 * are ~19 digits, so it always fits.
 */
export function encodeFavoriteButtonId(
  cardId: string,
  finish: "normal" | "holo" | "reverse" | null,
  callerId: string,
): string {
  return `f:${cardId}:${finishPartForId(finish)}:${callerId}`;
}

export type DecodedFavoriteButtonId = {
  cardId: string;
  finish: "normal" | "holo" | "reverse" | null;
  callerId: string;
};

export function decodeFavoriteButtonId(customId: string): DecodedFavoriteButtonId | null {
  if (!customId || customId.length > 100) return null;
  const parts = customId.split(":");
  if (parts[0] !== "f" || parts.length !== 4 || !parts[1] || !parts[3]) return null;
  const finish = decodeFinishPart(parts[2] ?? "-");
  if (finish === "invalid") return null;
  if (!/^[0-9]{5,25}$/.test(parts[3])) return null;
  return { cardId: parts[1], finish, callerId: parts[3] };
}

/** The Favorite button component for a /card or /ask reply. Null when there is no caller to bind it to — an unbound button would favorite for whoever pressed it, so it is never sent. */
export function buildFavoriteButton(
  card: CardSummary,
  finish: "normal" | "holo" | "reverse" | null,
  callerId: string | null,
): NoMatchBody["components"] | undefined {
  if (!callerId) return undefined;
  return [
    {
      type: 1,
      components: [{ type: 2, style: 1, label: "★ Favorite", custom_id: encodeFavoriteButtonId(card.id, finish, callerId) }],
    },
  ];
}

/** Pure: does this Favorite button belong to this user? Anyone else pressing it gets the not-yours reply, never a write. */
export function favoriteButtonIsYours(decoded: DecodedFavoriteButtonId, userId: string | null): boolean {
  return userId !== null && decoded.callerId === userId;
}

/**
 * An "open a ticket" button for an /ask reply the bot could not
 * answer (slice 10): `t:<callerId>:<question>`, with the question
 * percent-encoded so its colons can't break the split. Pressing it
 * opens a ticket with the question as the message — the reporter is
 * the caller, never anyone else. Discord caps custom_id at 100
 * characters, so a long question doesn't fit — null then, and the
 * reply carries no ticket button instead of one that would drop the
 * question.
 */
export function encodeTicketButtonId(callerId: string, question: string): string | null {
  const id = `t:${callerId}:${encodeURIComponent(question)}`;
  return id.length <= 100 ? id : null;
}

export type DecodedTicketButtonId = {
  callerId: string;
  question: string;
};

export function decodeTicketButtonId(customId: string): DecodedTicketButtonId | null {
  if (!customId || customId.length > 100) return null;
  const parts = customId.split(":");
  if (parts[0] !== "t" || parts.length !== 3 || !parts[1]) return null;
  if (!/^[0-9]{5,25}$/.test(parts[1])) return null;
  let question: string;
  try {
    question = decodeURIComponent(parts[2] ?? "");
  } catch {
    return null;
  }
  if (!question.trim()) return null;
  return { callerId: parts[1], question };
}

/** Pure: does this ticket button belong to this user? Anyone else pressing it gets the not-yours reply, never a ticket. */
export function ticketButtonIsYours(decoded: DecodedTicketButtonId, userId: string | null): boolean {
  return userId !== null && decoded.callerId === userId;
}

/**
 * The "open a ticket" button for an /ask reply. Null when there is
 * no caller to bind it to, or the question is too long to fit on
 * the button — an unbound button would open a ticket for whoever
 * pressed it, so it is never sent.
 */
export function buildTicketButton(
  question: string,
  callerId: string | null,
): NoMatchBody["components"] | undefined {
  if (!callerId) return undefined;
  const customId = encodeTicketButtonId(callerId, question);
  if (!customId) return undefined;
  return [
    {
      type: 1,
      components: [{ type: 2, style: 2, label: "Open a ticket", custom_id: customId }],
    },
  ];
}

/**
 * A sale-removal yes/no button (slice 8): `sale:<y|n>:<listingId>:<sellerId>:<entryId>:<quantityAtPrompt>`.
 * The button rides on the "You sold X — take it out of your collection?"
 * DM and on nothing else. The seller id rides on it so the handler can
 * reject a press from anyone but the seller (§9). The entry id and the
 * quantity the entry had when the prompt was sent ride on it too: if
 * the seller already answered on the site, the entry is gone or its
 * quantity moved, and the handler answers "already taken out" instead
 * of decrementing the same sale twice. Discord caps custom_id at 100
 * characters; a UUID listing id (36) + ids + a small quantity fit.
 */
export function encodeSaleRemovalButtonId(
  answer: "y" | "n",
  listingId: string,
  sellerId: string,
  entryId: string,
  quantityAtPrompt: number,
): string {
  return `sale:${answer}:${listingId}:${sellerId}:${entryId}:${quantityAtPrompt}`;
}

export type DecodedSaleRemovalButtonId = {
  answer: "y" | "n";
  listingId: string;
  sellerId: string;
  entryId: string;
  quantityAtPrompt: number;
};

export function decodeSaleRemovalButtonId(customId: string): DecodedSaleRemovalButtonId | null {
  if (!customId || customId.length > 100) return null;
  const parts = customId.split(":");
  if (parts[0] !== "sale" || parts.length !== 6 || !parts[2] || !parts[3] || !parts[4]) return null;
  const answer = parts[1];
  if (answer !== "y" && answer !== "n") return null;
  const quantityAtPrompt = Number(parts[5]);
  if (!Number.isInteger(quantityAtPrompt) || quantityAtPrompt < 0) return null;
  if (!/^[0-9a-f-]{36}$/i.test(parts[2])) return null;
  if (!/^[0-9]{5,25}$/.test(parts[3])) return null;
  return { answer, listingId: parts[2], sellerId: parts[3], entryId: parts[4], quantityAtPrompt };
}

/** Pure: does this sale-removal button belong to this user? Anyone else pressing it gets the not-yours reply, never a write. */
export function saleRemovalButtonIsYours(decoded: DecodedSaleRemovalButtonId, userId: string | null): boolean {
  return userId !== null && decoded.sellerId === userId;
}

/** The yes/no buttons for a sale-removal prompt: "Yes, take it out" (primary) and "Keep it" (secondary). */
export function buildSaleRemovalComponents(
  listingId: string,
  sellerId: string,
  entryId: string,
  quantityAtPrompt: number,
): NoMatchBody["components"] {
  return [
    {
      type: 1,
      components: [
        { type: 2, style: 1, label: "Yes, take it out", custom_id: encodeSaleRemovalButtonId("y", listingId, sellerId, entryId, quantityAtPrompt) },
        { type: 2, style: 2, label: "Keep it", custom_id: encodeSaleRemovalButtonId("n", listingId, sellerId, entryId, quantityAtPrompt) },
      ],
    },
  ];
}

/** Pure: the sale-removal DM embed — "You sold X — take it out of your collection?" with a link to the listing. */
export function buildSaleRemovalEmbed(cardLabel: string, listingUrl: string): DiscordEmbed {
  return {
    title: "Take it out of your collection?",
    description: `You sold ${cardLabel} — take it out of your collection? [View the listing](${listingUrl})`,
    color: CHARSI_GOLD,
    footer: { text: "Answering yes removes it from your Charsi collection. Nothing is removed until you answer." },
  };
}

/**
 * A Claim button on a go-live drop announcement (slice 13):
 * `claim:<listingId>`. The button claims one unit for whoever
 * presses it — there is no caller to bind it to, because the
 * announcement is public and first come first served. The claim
 * itself enforces the rules (live drop, stock left, not the seller,
 * one active claim per buyer), so a press from anyone is safe to
 * attempt; the reply is ephemeral and tells the presser what
 * happened. Discord caps custom_id at 100 characters; a UUID fits.
 */
export function encodeClaimButtonId(listingId: string): string {
  return `claim:${listingId}`;
}

export type DecodedClaimButtonId = {
  listingId: string;
};

export function decodeClaimButtonId(customId: string): DecodedClaimButtonId | null {
  if (!customId || customId.length > 100) return null;
  const parts = customId.split(":");
  if (parts[0] !== "claim" || parts.length !== 2 || !parts[1]) return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parts[1])) return null;
  return { listingId: parts[1] };
}

/**
 * A /watch, /favorite, /unwatch, or /unfavorite disambiguation button:
 * `w:<action>:<cardId>:<grade>:<maxCents|->:<finish>`, where action is
 * w(atch), f(avorite), u(nwatch), or x(unfavorite). The follow-up
 * completes the same watch/favorite instead of showing the card, so
 * the command the button carries has to travel with it.
 */
export function encodeWatchDisambiguationId(
  action: WatchAction,
  cardId: string,
  grade: GradeAsk | "raw" | null,
  maxPriceCents: number | null,
  finish: "normal" | "holo" | "reverse" | null,
): string {
  const actionPart = action === "watch" ? "w" : action === "favorite" ? "f" : action === "unwatch" ? "u" : "x";
  const maxPart = maxPriceCents != null ? String(maxPriceCents) : "-";
  return `w:${actionPart}:${cardId}:${gradePartForId(grade)}:${maxPart}:${finishPartForId(finish)}`;
}

export type DecodedWatchDisambiguationId = {
  action: WatchAction;
  cardId: string;
  grade: GradeAsk | "raw" | null;
  maxPriceCents: number | null;
  finish: "normal" | "holo" | "reverse" | null;
};

export function decodeWatchDisambiguationId(customId: string): DecodedWatchDisambiguationId | null {
  if (!customId || customId.length > 100) return null;
  const parts = customId.split(":");
  if (parts[0] !== "w" || parts.length !== 6 || !parts[2]) return null;
  const actionRaw = parts[1] ?? "";
  const action: WatchAction | null =
    actionRaw === "w" ? "watch" : actionRaw === "f" ? "favorite" : actionRaw === "u" ? "unwatch" : actionRaw === "x" ? "unfavorite" : null;
  if (!action) return null;
  const grade = decodeGradePart(parts[3] ?? "-");
  if (grade === "invalid") return null;
  const maxRaw = parts[4] ?? "-";
  let maxPriceCents: number | null = null;
  if (maxRaw !== "-") {
    if (!/^\d{1,9}$/.test(maxRaw)) return null;
    maxPriceCents = Number(maxRaw);
  }
  const finish = decodeFinishPart(parts[5] ?? "-");
  if (finish === "invalid") return null;
  return { action, cardId: parts[2], grade, maxPriceCents, finish };
}

/**
 * The deterministic reply for a PSA question /ask refuses to send to
 * the LLM: cert lookups and slab photos need the PSA key, and PSA Data
 * may never enter a prompt. Population counts are answered by the live
 * /popcount command instead. No Gemini call is made for these — this
 * is the whole answer.
 */
export function buildPsaAskBody(kind: PsaQuestionKind): { content: string } {
  if (kind === "popcount") {
    return {
      content:
        "Population counts live in /popcount — try /popcount <card> (add a grade, e.g. /popcount Karen's Umbreon 8). /card <card> shows the card, live listings, and recent sales in the meantime.",
    };
  }
  return {
    content:
      "Cert lookups need the PSA key — /cert isn't live yet. Once the PSA Cert API key is stored, /cert <number> will show the card, grade, and slab photo. /card <card> shows the card, live listings, and recent sales in the meantime.",
  };
}

/** The whole /ask reply body for any outcome — the route uses one call in both the deferred and the no-token paths. `callerId` binds the Favorite button on a good answer to the person who asked, so only they can favorite from it. On an answer the bot could NOT give, an "Open a ticket" button rides along (slice 10) so the asker can hand the question to Dan instead of re-asking — the button opens a ticket with the question as the message, and never promises anything. */
export function buildAskBody(
  result: BotAskResult,
  origin: string,
  question: string,
  callerId: string | null = null,
): { content?: string; embeds?: DiscordEmbed[]; components?: NoMatchBody["components"] } {
  if (result.ok) {
    return { embeds: [buildAskEmbed(result, origin)], components: buildFavoriteButton(result.card, result.detail.finish, callerId) };
  }
  const body = buildAskFailureBody(result, origin, question);
  // Slice 10: the bot could not answer — offer the ticket button
  // alongside whatever the failure reply already carries (a
  // disambiguation row, or nothing). A question too long to fit on
  // the button, or no caller to bind it to, means no button.
  const ticketButton = buildTicketButton(question, callerId);
  if (!ticketButton) return body;
  return { ...body, components: [...(body.components ?? []), ...ticketButton] };
}

function buildAskFailureBody(
  result: Extract<BotAskResult, { ok: false }>,
  origin: string,
  question: string,
): { content?: string; embeds?: DiscordEmbed[]; components?: NoMatchBody["components"] } {
  if (result.reason === "ambiguous" || result.reason === "unmatched") {
    return buildNoMatchBody(question, result, "ask", null, "newest", result.finish, origin, question);
  }
  if (result.reason === "favorite-ambiguous") {
    if (result.alternatives.length === 0) {
      return { content: `I couldn't find a card matching “${result.cardQuery}” to ${result.action === "watch" ? "watch" : "favorite"}. Try the full card name, e.g. “Karen's Umbreon”.` };
    }
    const names = result.alternatives.map((card) => `${card.name} · ${card.setName} #${card.number}`).join("\n");
    return {
      content: `I found a few cards matching “${result.cardQuery}” — run /${result.action} with the exact card name to ${result.action === "watch" ? "watch" : "favorite"} one:\n${names}`,
      embeds: buildDisambiguationEmbeds(result.alternatives, result.finish, origin),
    };
  }
  if (result.reason === "favorite-no-user") return { content: ASK_FAVORITE_NO_USER };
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
 * never a fabricated price. Slice 18: house rows (Goldin / Fanatics /
 * Heritage) and Charsi's own sales ride in the same list, source-
 * tagged; the footer names every source behind the rows, and a
 * stored-only answer (SoldComps unconfigured) says so.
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
      ? result.storedOnly
        ? `Median ${money(result.medianCents / 100, "USD")} across ${result.saleCount} stored sale${result.saleCount === 1 ? "" : "s"} · ${filter}`
        : `Median ${money(result.medianCents / 100, "USD")} across ${result.saleCount} sale${result.saleCount === 1 ? "" : "s"} · ${filter}`
      : `Latest eBay sales · ${filter}`;
  const fields = result.sales.map((sale) => {
    const date = sale.soldAt ? quoteDate(sale.soldAt) : null;
    const name = truncate(`${money(sale.priceCents / 100, "USD")}${date ? ` · ${date}` : ""} · ${sale.source}`, 256);
    const value = sale.url ? `[${truncate(sale.title, 200)}](${ebaySoldItemUrl(sale.url) ?? sale.url})` : truncate(sale.title, 200) || "Sale";
    return { name, value };
  });
  fields.push({ name: "View on Charsi", value: `[Open card page](${origin}${card.url})` });
  // Footer names the sources behind the rows: eBay via SoldComps
  // plus any house/Charsi source that contributed a shown row.
  const footerText =
    result.houseSources.length > 0
      ? `Sold data: eBay via SoldComps.io + ${result.houseSources.join(" / ")} — past sales, not a guaranteed price.`
      : "Sold data by SoldComps.io — past sales, not a guaranteed price.";
  return [
    {
      title: `${card.name} — recent sales`,
      description: medianLine,
      color: CHARSI_GOLD,
      image: card.image ? { url: card.image } : undefined,
      fields,
      footer: { text: footerText },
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
 * Embeds for a /popcount answer: the grade asked for — at grade, higher,
 * share of all graded — or the full ladder when no grade was given. The
 * matched provider name is shown so a wrong-variety match is visible
 * ("Karen's Umbreon-Holo, 1st Edition (Pokemon Japanese VS)"), and the
 * footer attributes the source and dates the cached row. Never present
 * a partial number as a total: no census means an honest "no report",
 * never a zero.
 */
export function buildPopcountEmbeds(result: Extract<BotPopcountResult, { ok: true }>, origin: string): DiscordEmbed[] {
  const { card, grader, grade, report } = result;
  const title = `${card.name} — ${grader} population`;
  if (!result.configured) {
    return [
      {
        title,
        description: "Population data isn't connected right now, so I can't check the census.",
        color: CHARSI_GOLD,
      },
    ];
  }
  if (!report) {
    return [
      {
        title,
        url: `${origin}${card.url}`,
        description: `No ${grader} population report found for ${card.name} — the census has no record for this card yet.`,
        color: CHARSI_GOLD,
        fields: [{ name: "View on Charsi", value: `[Open card page](${origin}${card.url})` }],
      },
    ];
  }
  const asOf = quoteDate(report.fetchedAt.slice(0, 10)) ?? report.fetchedAt.slice(0, 10);
  const sourceLine = report.source === "compsapi" ? "PSA population via CompsAPI" : `${grader} population via ReefAPI (Alt)`;
  const footer = `${sourceLine} · as of ${asOf}${report.cached ? " (cached — pops move slowly)" : ""}`;
  const nameLine = report.matchedName || card.name;
  const fields: { name: string; value: string }[] = [];
  if (grade) {
    const stats = gradeStats(report.grades, grade);
    const share = stats.total > 0 ? `${stats.sharePct.toFixed(1)}%` : "—";
    fields.push({
      name: `${grade.company} ${grade.grade}`,
      value: `${stats.at.toLocaleString("en-US")} graded · ${stats.higher.toLocaleString("en-US")} higher · ${share} of all graded`,
    });
  } else {
    const ladder = gradeLadder(report.grades);
    fields.push({
      name: "By grade",
      value: ladder.map((row) => `${displayGradeLabel(row.label)}: ${row.total.toLocaleString("en-US")}`).join(" · "),
    });
  }
  fields.push({ name: "Total graded", value: report.totalGraded.toLocaleString("en-US") });
  if (report.gemRate != null) {
    fields.push({ name: "Gem rate (PSA 10)", value: `${report.gemRate.toFixed(2)}%` });
  }
  const moreValue = report.sourceUrl
    ? `[View on Charsi](${origin}${card.url}) · [Population source](${report.sourceUrl})`
    : `[View on Charsi](${origin}${card.url})`;
  fields.push({ name: "More", value: moreValue });
  return [
    {
      title,
      url: report.sourceUrl || `${origin}${card.url}`,
      description: `Population for ${nameLine}`,
      color: CHARSI_GOLD,
      image: card.image ? { url: card.image } : undefined,
      fields,
      footer: { text: footer },
    },
  ];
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
  command: "listings" | "card" | "ask" | "lastsold" | "price" | "popcount";
  cardId: string;
  grade: GradeAsk | "raw" | null;
  sort: BotSort;
  finish: "normal" | "holo" | "reverse" | null;
  /** The original /ask question, carried on ask buttons only. */
  question?: string;
  /** The grader filter, carried on lastsold/popcount buttons only. */
  grader?: BotGrader | PopGrader | null;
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

/** A /popcount disambiguation button: `o:<cardId>:<grade>:<grader>:<finish>`. */
export function encodePopcountDisambiguationId(
  cardId: string,
  grade: GradeAsk | "raw" | null,
  grader: PopGrader,
  finish: "normal" | "holo" | "reverse" | null,
): string {
  return `o:${cardId}:${gradePartForId(grade)}:${grader}:${finishPartForId(finish)}`;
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
  if (parts[0] === "o" && parts.length === 5 && parts[1]) {
    const grade = decodeGradePart(parts[2] ?? "-");
    if (grade === "invalid") return null;
    const graderRaw = parts[3] ?? "";
    const grader: PopGrader | "invalid" =
      graderRaw === "PSA" || graderRaw === "BGS" || graderRaw === "CGC" || graderRaw === "SGC" ? graderRaw : "invalid";
    if (grader === "invalid") return null;
    const finish = decodeFinishPart(parts[4] ?? "-");
    if (finish === "invalid") return null;
    return { command: "popcount", cardId: parts[1], grade, sort: "newest", finish, grader };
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

/** The reply for an ambiguous or unmatched card query: per-candidate preview embeds plus disambiguation buttons when the resolver found candidates. Watch-family commands (watch/favorite/unwatch/unfavorite) get buttons that complete the same watch/favorite instead of showing the card. */
export function buildNoMatchBody(
  query: string,
  result:
    | Extract<BotListingsResult, { ok: false }>
    | Extract<BotCardResult, { ok: false }>
    | Extract<BotCardDetail, { ok: false }>
    | Extract<BotAskResult, { ok: false; reason: "ambiguous" | "unmatched" }>
    | Extract<BotLastsoldResult, { ok: false }>
    | Extract<BotPriceResult, { ok: false }>
    | Extract<BotPopcountResult, { ok: false }>,
  command: "listings" | "card" | "ask" | "lastsold" | "price" | "popcount" | "watch" | "favorite" | "unwatch" | "unfavorite",
  grade: GradeAsk | "raw" | null = null,
  sort: BotSort = "newest",
  finish: "normal" | "holo" | "reverse" | null = null,
  origin = "",
  question = "",
  grader: BotGrader | PopGrader | null = null,
  maxPriceCents: number | null = null,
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
            command === "watch" || command === "favorite" || command === "unwatch" || command === "unfavorite"
              ? encodeWatchDisambiguationId(command, card.id, grade, maxPriceCents, finish)
              : command === "lastsold"
                ? encodeLastsoldDisambiguationId(card.id, grade, grader as BotGrader | null, finish)
                : command === "price"
                  ? encodePriceDisambiguationId(card.id, grade, finish)
                  : command === "popcount"
                    ? encodePopcountDisambiguationId(card.id, grade, (grader as PopGrader | null) ?? "PSA", finish)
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
