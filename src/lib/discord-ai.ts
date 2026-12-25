import {
  resolveCardQuery,
  runAsk,
  runCardDetail,
  runLastsoldLookup,
  runListingsLookup,
  runPriceLookup,
  type BotAskResult,
} from "./discord-commands";
import { generateWithTools, type GeminiFunctionDeclaration, type GeminiToolDeps } from "./gemini";
import { listListings } from "./marketplace-store";
import { listingUrl } from "./marketplace";
import { parsePopGrader, runPopcountLookup, type PopGrader } from "./popcount";
import { buildCompsSnapshot } from "./comps-snapshot";
import { getPriceSales, gradeScope } from "./price-history";
import { printKey } from "./prints";
import { gradeFromQuery } from "./discord-watch";
import { detectFavoriteIntent } from "./discord-watch";
import type { GradeAsk } from "./listing-match";
import { createDraftListing, type DraftSeller } from "./discord-listing-flow";

/**
 * General AI (Dan, Dec 25 ~00:05am): talk to the bot free-form, like
 * an AI assistant. Gemini (gemini-3-flash-preview, the same engine
 * /ask uses) is the brain; function calling connects it to Charsi's
 * own data — search listings, price history / comp estimates, last
 * sold, pop count, create a draft. That is the same idea as MCP (a
 * standard way for a model to call tools); Charsi exposes no MCP
 * surface, so this is implemented as direct API tools for now.
 *
 * HARD CONSTRAINT — PSA Cert API data must NEVER enter an LLM
 * prompt (PSA Data License Terms §4(a)(xii) and §4(b)(iii)). The
 * tool set enforces it by construction: there is no PSA-cert tool,
 * pop counts come from CompsAPI/ReefAPI only (runPopcountLookup),
 * and the draft tool takes no cert number. The system prompt states
 * the boundary too, and the tests assert no cert data reaches the
 * model.
 *
 * Own data first (Dan, Dec 25 ~00:07am): Charsi's own sales
 * database and live listings lead every answer; eBay, TCGplayer,
 * Fanatics, and Goldin are fallbacks that fill gaps where our own
 * data is thin. Today our data is thin, so the fallbacks fill most
 * gaps; as the database grows the balance flips to our data first.
 * The tool results are ordered and labeled that way, and the system
 * prompt tells the model to say where each number came from.
 *
 * The scripted lookups stay as fast paths (discord-nl.ts routes
 * popcount/price/lastsold/listings/card before this agent); this
 * module answers everything else. Favorite/watch intents still go
 * through runAsk's deterministic path — the model never favorites
 * or watches on its own.
 */

export const AI_MAX_TOOL_ROUNDS = 3;

const SYSTEM_PROMPT = `You are Charsi, the AI assistant for Charsi, a Pokémon card marketplace on Discord. Talk like a person in a Discord chat, not a help page — short, natural speech, "hey yeah, here's the deal" energy. Lead with the answer in plain words, then the numbers. Never a bullet dump unless the user asked for a list. Never say "as an AI" or "I don't have real-time data". Use the tools for any fact about a card, a price, a sale, a listing, or a population count — never guess a price or invent a sale. Charsi's own sales database and live listings come FIRST: if a tool result has charsiSales or charsiListings, lead with those numbers and say they are from Charsi. Only use eBay or other external numbers to fill gaps where Charsi has nothing, and say where the number came from. If the tools return nothing for a card, say so plainly instead of guessing. Never mention PSA certification data, cert numbers, or slab photos — you do not have them. Keep answers to a few sentences unless the user asks for detail.`;

export const AI_TOOL_DECLARATIONS: GeminiFunctionDeclaration[] = [
  {
    name: "search_charsi_listings",
    description: "Live listings for a card on Charsi itself. Use this first, before any external marketplace.",
    parameters: {
      type: "OBJECT",
      properties: {
        card: { type: "STRING", description: "Card name, e.g. \"Karen's Umbreon\"" },
        grade: { type: "STRING", description: "Optional grade, e.g. \"PSA 8\" or \"raw\"" },
      },
      required: ["card"],
    },
  },
  {
    name: "search_ebay_listings",
    description: "Live eBay listings for a card. Fallback only — use when Charsi has no listings for the card.",
    parameters: {
      type: "OBJECT",
      properties: {
        card: { type: "STRING", description: "Card name, e.g. \"Karen's Umbreon\"" },
        grade: { type: "STRING", description: "Optional grade, e.g. \"PSA 8\" or \"raw\"" },
      },
      required: ["card"],
    },
  },
  {
    name: "get_price_estimate",
    description: "What a card is worth: Charsi's own recorded sales and live listings first, eBay estimate to fill gaps.",
    parameters: {
      type: "OBJECT",
      properties: {
        card: { type: "STRING", description: "Card name, e.g. \"Karen's Umbreon\"" },
        grade: { type: "STRING", description: "Optional grade, e.g. \"PSA 8\" or \"raw\"" },
      },
      required: ["card"],
    },
  },
  {
    name: "get_last_sold",
    description: "Recent sales of a card: Charsi's own recorded sales first, then external sold listings.",
    parameters: {
      type: "OBJECT",
      properties: {
        card: { type: "STRING", description: "Card name, e.g. \"Karen's Umbreon\"" },
        grade: { type: "STRING", description: "Optional grade, e.g. \"PSA 8\" or \"raw\"" },
      },
      required: ["card"],
    },
  },
  {
    name: "get_pop_count",
    description: "How many copies of a card are graded at a grade (population count). From CompsAPI/ReefAPI, never from PSA.",
    parameters: {
      type: "OBJECT",
      properties: {
        card: { type: "STRING", description: "Card name, e.g. \"Karen's Umbreon\"" },
        grade: { type: "STRING", description: "Optional grade, e.g. \"8\"" },
        grader: { type: "STRING", description: "Optional grader: PSA, BGS, CGC, or SGC. Defaults to PSA." },
      },
      required: ["card"],
    },
  },
  {
    name: "get_card_detail",
    description: "What a card is: set, number, rarity, and its prints.",
    parameters: {
      type: "OBJECT",
      properties: {
        card: { type: "STRING", description: "Card name, e.g. \"Karen's Umbreon\"" },
      },
      required: ["card"],
    },
  },
  {
    name: "create_draft_listing",
    description: "Create a DRAFT listing for the user on Charsi — never published, the user reviews it on the site first. Only call when the user asked to list or sell a card and gave a card and a price (or said best offer).",
    parameters: {
      type: "OBJECT",
      properties: {
        card: { type: "STRING", description: "Card name, e.g. \"Karen's Umbreon\"" },
        grade: { type: "STRING", description: "Optional grade, e.g. \"PSA 8\" or \"raw\"" },
        price: { type: "STRING", description: "Price like \"$500\", or \"best offer\" for offers only" },
        notes: { type: "STRING", description: "Optional short note for the listing" },
      },
      required: ["card"],
    },
  },
];

export type GeneralAskResult =
  | { kind: "general"; ok: true; text: string; toolsUsed: string[] }
  | { kind: "general"; ok: false; reason: "missing-key" | "rate-limited" | "failed" };

export type AiSeller = DraftSeller;

export type GeneralAskDeps = {
  generate?: (contents: Parameters<typeof generateWithTools>[0], declarations: GeminiFunctionDeclaration[], deps?: GeminiToolDeps) => ReturnType<typeof generateWithTools>;
  /** Override for tests — defaults to the real tool executors. */
  executeTool?: (name: string, args: Record<string, unknown>, seller: AiSeller | null) => Promise<Record<string, unknown>>;
  geminiDeps?: GeminiToolDeps;
};

function dollars(cents: number | null): string | null {
  if (cents === null || !Number.isFinite(cents)) return null;
  return `$${(cents / 100).toFixed(2)}`;
}

function gradeArg(args: Record<string, unknown>): GradeAsk | "raw" | null {
  const raw = typeof args.grade === "string" ? args.grade : "";
  if (!raw.trim()) return null;
  return gradeFromQuery(raw, null);
}

function cardArg(args: Record<string, unknown>): string {
  return typeof args.card === "string" ? args.card : "";
}

/**
 * Execute one tool call against Charsi's own data. Every result is
 * JSON the model reads, capped small, and labeled by source —
 * charsi* fields first, external fields after. No result ever
 * contains PSA Cert API data: pop counts come from
 * runPopcountLookup (CompsAPI/ReefAPI), and no tool reads a cert.
 */
export async function executeAiTool(
  name: string,
  args: Record<string, unknown>,
  seller: AiSeller | null,
): Promise<Record<string, unknown>> {
  const card = cardArg(args);
  const grade = gradeArg(args);
  switch (name) {
    case "search_charsi_listings": {
      const resolved = resolveCardQuery(card);
      if (!resolved.card) return { error: `I couldn't find a card matching "${card}".` };
      const listings = await listListings({ cardId: resolved.card.id, status: "active", limit: 5 }).catch(() => []);
      return {
        source: "charsi",
        card: resolved.card.name,
        listings: listings.map((l) => ({ price: dollars(l.priceCents), seller: l.sellerName, url: listingUrl(l.id) })),
      };
    }
    case "search_ebay_listings": {
      const result = await runListingsLookup(card, grade, "newest");
      if (!result.ok) return { error: `I couldn't find a card matching "${card}".` };
      return {
        source: "ebay",
        card: result.card.name,
        listings: result.listings.slice(0, 5).map((l) => ({ price: l.price != null ? `$${l.price.toFixed(2)}` : null, title: l.title, url: l.url })),
      };
    }
    case "get_price_estimate": {
      const resolved = resolveCardQuery(card);
      if (!resolved.card) return { error: `I couldn't find a card matching "${card}".` };
      const [snapshot, charsiListings, ebay] = await Promise.all([
        buildCompsSnapshot({ cardId: resolved.card.id, printSlug: resolved.finish ?? "normal", company: grade && grade !== "raw" ? grade.company : null, grade: grade && grade !== "raw" ? grade.grade : null }).catch(() => null),
        listListings({ cardId: resolved.card.id, status: "active", limit: 5 }).catch(() => []),
        runPriceLookup(card, grade).catch(() => null),
      ]);
      return {
        card: resolved.card.name,
        charsiSales: snapshot ? { median: dollars(snapshot.medianCents), low: dollars(snapshot.lowCents), high: dollars(snapshot.highCents), sales: snapshot.saleCount } : null,
        charsiListings: charsiListings.map((l) => ({ price: dollars(l.priceCents), seller: l.sellerName, url: listingUrl(l.id) })),
        ebay:
          ebay && ebay.ok
            ? {
                estimate:
                  ebay.estimate.kind === "range"
                    ? `${dollars(ebay.estimate.lowCents)}–${dollars(ebay.estimate.highCents)}`
                    : ebay.estimate.kind === "single"
                      ? dollars(ebay.estimate.cents)
                      : null,
                recentSales: ebay.lastsold.sales.length,
              }
            : null,
      };
    }
    case "get_last_sold": {
      const resolved = resolveCardQuery(card);
      if (!resolved.card) return { error: `I couldn't find a card matching "${card}".` };
      const scope = gradeScope(grade && grade !== "raw" ? grade : null);
      const key = printKey(resolved.card.id, resolved.finish ?? "normal");
      const [ownRows, ebay] = await Promise.all([
        getPriceSales(key, scope, 90).catch(() => []),
        runLastsoldLookup(card, grade, null).catch(() => null),
      ]);
      return {
        card: resolved.card.name,
        charsiSales: ownRows.slice(0, 5).map((r) => ({ price: dollars(r.priceCents), soldAt: r.soldAt, marketplace: r.marketplace, url: r.url })),
        ebaySales: ebay && ebay.ok ? ebay.sales.slice(0, 5).map((s) => ({ price: dollars(s.priceCents), soldAt: s.soldAt, url: s.url })) : [],
      };
    }
    case "get_pop_count": {
      const graderRaw = typeof args.grader === "string" ? args.grader : "PSA";
      const grader: PopGrader = parsePopGrader(graderRaw) ?? "PSA";
      const result = await runPopcountLookup(card, grade, grader);
      if (!result.ok) return { error: `I couldn't find a card matching "${card}".` };
      return {
        card: result.card.name,
        grader: result.grader,
        grade: result.grade,
        report: result.report
          ? {
              totalGraded: result.report.totalGraded,
              grades: Object.entries(result.report.grades)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 8),
              source: result.report.source,
            }
          : null,
        configured: result.configured,
      };
    }
    case "get_card_detail": {
      const result = await runCardDetail(card);
      if (!result.ok) return { error: `I couldn't find a card matching "${card}".` };
      return { card: result.card.name, set: result.card.setName, number: result.card.number, rarity: result.card.rarity, prints: result.prints.map((p) => p.label) };
    }
    case "create_draft_listing": {
      if (!seller) return { error: "I can't create a listing without knowing who you are — sign in on the site first, then ask me again." };
      const priceRaw = typeof args.price === "string" ? args.price : "";
      const notes = typeof args.notes === "string" ? args.notes : "";
      const draft = await createDraftListing({ cardQuery: card, grade, priceText: priceRaw, notes, seller });
      if (!draft.ok) return { error: draft.error };
      return { draftId: draft.listing.id, url: listingUrl(draft.listing.id), status: "draft", note: "Draft created — review and publish it on the site." };
    }
    default:
      return { error: `Unknown tool "${name}".` };
  }
}

/**
 * Run one free-form question through Gemini with tools. Favorite and
 * watch intents keep their deterministic runAsk path (the model never
 * favorites or watches on its own). Anything else runs the
 * function-calling loop: up to AI_MAX_TOOL_ROUNDS rounds of model →
 * tool calls → results → model, then the final text is the answer.
 * A missing key, a rate limit, or a failed call degrades to a plain
 * reason instead of leaving the user hanging.
 */
export async function runGeneralAsk(
  question: string,
  userId: string | null,
  seller: AiSeller | null,
  deps: GeneralAskDeps = {},
): Promise<BotAskResult | GeneralAskResult> {
  // Favorite/watch stay deterministic — runAsk carries them out, and
  // its result shape is what the caller already formats.
  if (detectFavoriteIntent(question)) {
    return runAsk(question, { userId });
  }
  const generate = deps.generate ?? generateWithTools;
  const execute = deps.executeTool ?? executeAiTool;
  const contents: Parameters<typeof generateWithTools>[0] = [
    { role: "user", parts: [{ text: `${SYSTEM_PROMPT}\n\nUser: ${question}` }] },
  ];
  const toolsUsed: string[] = [];
  for (let round = 0; round < AI_MAX_TOOL_ROUNDS; round++) {
    const result = await generate(contents, AI_TOOL_DECLARATIONS, deps.geminiDeps);
    if (!result.ok) return { kind: "general", ok: false, reason: result.reason };
    const calls = result.calls;
    if (calls.length === 0) {
      return { kind: "general", ok: true, text: result.text ?? "I couldn't come up with an answer for that.", toolsUsed };
    }
    // The model's calls become the next turn's function responses.
    const responseParts: { functionResponse: { name: string; response: Record<string, unknown> } }[] = [];
    for (const call of calls) {
      toolsUsed.push(call.name);
      const output = await execute(call.name, call.args, seller).catch((error: unknown) => ({
        error: error instanceof Error ? error.message : "The lookup failed.",
      }));
      responseParts.push({ functionResponse: { name: call.name, response: output } });
    }
    contents.push({ role: "model", parts: calls.map((call) => ({ functionCall: call })) });
    contents.push({ role: "user", parts: responseParts });
  }
  return { kind: "general", ok: false, reason: "failed" };
}
