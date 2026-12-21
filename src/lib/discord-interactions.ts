import { CHARSI_GOLD, type DiscordEmbed } from "./discord";
import type { BotCardResult, BotListingsResult, CardSummary } from "./discord-commands";
import { money } from "./format";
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
];

export function parseInteractionOptions(data: DiscordInteraction["data"]): { card: string; grade: string | undefined; sort: string | undefined } {
  const options = data?.options ?? [];
  const get = (name: string): unknown => options.find((option) => option.name === name)?.value;
  const card = get("card");
  const grade = get("grade");
  const sort = get("sort");
  return {
    card: typeof card === "string" ? card : "",
    grade: typeof grade === "string" ? grade : undefined,
    sort: typeof sort === "string" ? sort : undefined,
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

/** One embed for a catalog card: details, image when there is one, links to the Charsi page and an eBay search. */
export function buildCardEmbed(card: CardSummary, origin: string): DiscordEmbed {
  return {
    title: card.name,
    url: `${origin}${card.url}`,
    description: `${card.setName} · #${card.number}${card.rarity ? ` · ${card.rarity}` : ""}`,
    color: CHARSI_GOLD,
    image: card.image ? { url: card.image } : undefined,
    fields: [{ name: "eBay", value: `[Search eBay](${card.ebayUrl})` }],
  };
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
  if (command === "card") return `c:${cardId}`;
  const gradePart = !grade ? "-" : grade === "raw" ? "raw" : `${grade.company}${grade.grade}`;
  const finishPart = finish === "holo" ? "h" : finish === "reverse" ? "r" : "-";
  return `l:${cardId}:${gradePart}:${sort === "ending-soonest" ? "e" : "n"}:${finishPart}`;
}

export function decodeDisambiguationId(
  customId: string,
): { command: "listings" | "card"; cardId: string; grade: GradeAsk | "raw" | null; sort: BotSort; finish: "normal" | "holo" | "reverse" | null } | null {
  if (!customId || customId.length > 100) return null;
  const parts = customId.split(":");
  if (parts[0] === "c" && parts.length === 2 && parts[1]) {
    return { command: "card", cardId: parts[1], grade: null, sort: "newest", finish: null };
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
  return null;
}

export type NoMatchBody = {
  content: string;
  components?: { type: number; components: { type: number; style: number; label: string; custom_id: string }[] }[];
};

/** The reply for an ambiguous or unmatched card query, with disambiguation buttons when the resolver found candidates. */
export function buildNoMatchBody(
  query: string,
  result: Extract<BotListingsResult, { ok: false }> | Extract<BotCardResult, { ok: false }>,
  command: "listings" | "card",
  grade: GradeAsk | "raw" | null = null,
  sort: BotSort = "newest",
  finish: "normal" | "holo" | "reverse" | null = null,
): NoMatchBody {
  const quoted = `“${query}”`;
  if (result.alternatives.length === 0) {
    return { content: `I couldn't find a card matching ${quoted}. Try the full card name, e.g. “Karen's Umbreon”.` };
  }
  const content =
    result.reason === "ambiguous"
      ? `I found a few cards matching ${quoted} — which one did you mean?`
      : `I couldn't find a card matching ${quoted} — did you mean one of these?`;
  return {
    content,
    components: [
      {
        type: 1,
        components: result.alternatives.slice(0, 3).map((card) => ({
          type: 2,
          style: 1,
          label: truncate(card.name, 75),
          custom_id: encodeDisambiguationId(command, card.id, grade, sort, finish),
        })),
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
