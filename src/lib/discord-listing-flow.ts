import { resolveCardQuery } from "./discord-commands";
import { gradesInTitle, type GradeAsk } from "./listing-match";
import { buildCompsSnapshot } from "./comps-snapshot";
import { createListing } from "./marketplace-store";
import { listingUrl, type PublicListing } from "./marketplace";
import type { PublicCard } from "./types";

/**
 * Conversational listing creation (Dan, Dec 25 ~00:07am): a user
 * says "I want to make a listing" / "I want to sell this" and the
 * bot walks them through it ONE question at a time — card, graded
 * or raw, price, photos — then creates the listing via the same
 * createListing the website and the Discord pull use, as a DRAFT
 * (status "draft", never published straight from chat). The seller
 * reviews and publishes it on the site. "How do I sell this?" gets
 * the direct link plus the offer to walk through it in-chat.
 *
 * State lives in a ListingFlowStore — in-memory in the gateway
 * worker (createMemoryListingFlowStore), one flow per Discord user,
 * 30 minutes of inactivity and it times out. A durable Neon store
 * is a follow-up; a restart today drops an in-progress walkthrough
 * and the user just starts over.
 */

export type DraftSeller = {
  /** Discord user id — the seller id, the same id the pull uses. */
  userId: string;
  sellerName: string;
  sellerAvatar: string | null;
  channelId: string;
  guildId: string | null;
  messageId: string | null;
};

export type ListingFlowStep = "card" | "condition" | "grade" | "wear" | "price" | "photos" | "confirm";

export type ListingFlowState = {
  userId: string;
  step: ListingFlowStep;
  cardId: string | null;
  cardName: string | null;
  printSlug: string | null;
  finish: "normal" | "holo" | "reverse" | null;
  kind: "graded" | "raw" | null;
  company: string | null;
  grade: string | null;
  wear: string | null;
  /** Null = Best Offer (no price). Needs migration 031 applied for the NULL price column. */
  priceCents: number | null;
  photos: string[];
  notes: string;
  /** Waiting on a disambiguation pick (1/2/3) at the card step. */
  alternatives: PublicCard[];
  seller: DraftSeller;
  startedAt: number;
  updatedAt: number;
};

export type ListingFlowStore = {
  get(userId: string): ListingFlowState | undefined;
  set(userId: string, state: ListingFlowState): void;
  delete(userId: string): void;
};

export function createMemoryListingFlowStore(): ListingFlowStore {
  const states = new Map<string, ListingFlowState>();
  return {
    get: (userId) => states.get(userId),
    set: (userId, state) => {
      states.set(userId, state);
    },
    delete: (userId) => {
      states.delete(userId);
    },
  };
}

/** A walkthrough idle for longer than this is dropped. */
export const LISTING_FLOW_TTL_MS = 30 * 60 * 1000;

export type FlowOutcome = {
  /** Null when the flow ended (created, cancelled, timed out). */
  state: ListingFlowState | null;
  reply: string;
  /** True when the flow ended — the caller sends the reply and moves on. */
  done: boolean;
};

function messageUrl(seller: DraftSeller): string | null {
  if (!seller.messageId) return null;
  const guild = seller.guildId ?? "@me";
  return `https://discord.com/channels/${guild}/${seller.channelId}/${seller.messageId}`;
}

/**
 * Pure: does this text want to sell something? "I want to make a
 * listing", "I want to sell this", "list this", "how do I sell".
 * A bare "sell" alone is not enough — it is too easy to trip over
 * in normal chat ("that sold fast").
 */
export function detectSellIntent(text: string): { sell: boolean; howTo: boolean } {
  const lower = text.toLowerCase();
  const howTo = /\bhow (?:do i|can i|to)\b.{0,20}\b(sell|list)\b/.test(lower);
  const sell =
    howTo ||
    /\bi want to (?:make|create|post|start) a listing\b/.test(lower) ||
    /\bi want to sell\b/.test(lower) ||
    /\b(?:list|sell) this\b/.test(lower) ||
    /\bcreate a listing\b/.test(lower) ||
    /\bmake a listing\b/.test(lower);
  return { sell, howTo };
}

/** Pure: a price like "$500", "500", "500 dollars" → cents; "best offer" / "obo" → Best Offer; anything else → null. */
export function parseListingPrice(text: string): { cents: number } | { bestOffer: true } | null {
  const lower = text.toLowerCase().trim();
  if (/\b(best offer|obo|offers|offer only|no price)\b/.test(lower)) return { bestOffer: true };
  const match = /\$?\s*([0-9][0-9,]*)(?:\.([0-9]{1,2}))?/.exec(lower);
  if (!match) return null;
  const dollars = Number(match[1]?.replace(/,/g, "") ?? "");
  const centsPart = Number(match[2] ?? "0");
  if (!Number.isFinite(dollars) || dollars < 0) return null;
  const cents = Math.round(dollars * 100 + centsPart * (match[2]?.length === 1 ? 10 : 1));
  if (cents < 50 || cents > 100_000 * 100) return null;
  return { cents };
}

/** Pure: "PSA 8" / "BGS 9.5" / "8" in the text → the grade; "raw" → raw. */
export function parseGradeReply(text: string): GradeAsk | "raw" | null {
  if (/^\s*raw\s*$/i.test(text)) return "raw";
  const found = gradesInTitle(text);
  if (found.length === 1) return found[0] as GradeAsk;
  return null;
}

/** Pure: near mint / lightly played / moderately played / heavily played / damaged → the wear code. */
export function parseWearReply(text: string): string | null {
  const lower = text.toLowerCase();
  if (/\b(near mint|n\/?m|mint)\b/.test(lower)) return "NM";
  if (/\b(lightly played|\blp\b)\b/.test(lower)) return "LP";
  if (/\b(moderately played|\bmp\b)\b/.test(lower)) return "MP";
  if (/\bheavily played|\bhp\b/.test(lower)) return "HP";
  if (/\b(damaged|dmg)\b/.test(lower)) return "DMG";
  return null;
}

function summaryLine(state: ListingFlowState): string {
  const gradePart = state.kind === "graded" ? `${state.company ?? ""} ${state.grade ?? ""}`.trim() : `Raw${state.wear ? ` · ${state.wear}` : ""}`;
  const pricePart = state.priceCents === null ? "Best Offer" : `$${(state.priceCents / 100).toFixed(2)}`;
  return `${state.cardName ?? "A card"} · ${gradePart} · ${pricePart}${state.photos.length > 0 ? ` · ${state.photos.length} photo${state.photos.length === 1 ? "" : "s"}` : " · no photos yet"}`;
}

function touch(state: ListingFlowState, now: number): ListingFlowState {
  return { ...state, updatedAt: now };
}

/**
 * Start a walkthrough. `howToUrl` is the site's create-listing
 * page — given for "how do I sell", the reply leads with the link
 * and still starts the walkthrough in-chat.
 */
export function startListingFlow(seller: DraftSeller, howToUrl: string | null, now: number = Date.now()): { state: ListingFlowState; reply: string; done: false } {
  const state: ListingFlowState = {
    userId: seller.userId,
    step: "card",
    cardId: null,
    cardName: null,
    printSlug: null,
    finish: null,
    kind: null,
    company: null,
    grade: null,
    wear: null,
    priceCents: null,
    photos: [],
    notes: "",
    alternatives: [],
    seller,
    startedAt: now,
    updatedAt: now,
  };
  const lead = howToUrl ? `You can list from your collection here: ${howToUrl} — or I'll walk you through it right here. ` : "";
  return { state, reply: `${lead}Let's list it. Which card are you selling? Give me the full name — e.g. Karen's Umbreon.`, done: false };
}

export type CreateDraftDeps = {
  create?: typeof createListing;
  snapshot?: typeof buildCompsSnapshot;
};

/**
 * Create a DRAFT listing from a finished walkthrough state — the
 * same createListing the website route and the Discord pull use,
 * same validation, status "draft" so nothing goes live from chat.
 * The seller reviews and publishes it on the site.
 */
export async function createDraftFromState(
  state: ListingFlowState,
  deps: CreateDraftDeps = {},
): Promise<{ ok: true; listing: PublicListing } | { ok: false; error: string }> {
  if (!state.cardId || !state.cardName) return { ok: false, error: "I lost track of which card this is — let's start over." };
  if (!state.kind) return { ok: false, error: "I lost track of whether it's graded or raw — let's start over." };
  const create = deps.create ?? createListing;
  const snapshot = deps.snapshot ?? buildCompsSnapshot;
  const compsSnapshot = await snapshot({
    cardId: state.cardId,
    printSlug: state.printSlug ?? "normal",
    company: state.company,
    grade: state.grade,
  }).catch(() => null);
  try {
    const listing = await create({
      sellerId: state.seller.userId,
      sellerName: state.seller.sellerName,
      sellerAvatar: state.seller.sellerAvatar,
      cardId: state.cardId,
      printSlug: state.printSlug ?? "normal",
      kind: state.kind,
      company: state.company,
      grade: state.grade,
      wear: state.wear,
      quantity: 1,
      priceCents: state.priceCents,
      notes: `Draft started in Discord — review before publishing.${messageUrl(state.seller) ? ` ${messageUrl(state.seller)}` : ""}`.slice(0, 500),
      photos: state.photos.slice(0, 6),
      certNumber: null,
      status: "draft",
      source: "discord",
      originRef: messageUrl(state.seller),
      sourceGuildId: state.seller.guildId,
      sourceMessageId: state.seller.messageId,
      origin: "manual",
      compsSnapshot,
    });
    return { ok: true, listing };
  } catch (error) {
    // A NULL price needs migration 031 applied; anything else is a
    // real failure — say so plainly instead of pretending it worked.
    const message = error instanceof Error ? error.message : "The listing couldn't be saved.";
    if (state.priceCents === null) {
      return { ok: false, error: `I couldn't save a Best Offer draft without a price yet — give me a price and I'll save it. (${message})` };
    }
    return { ok: false, error: message };
  }
}

/**
 * The Gemini create_draft_listing tool's path: everything at once
 * (card + grade + price) instead of the step-by-step walkthrough.
 * Same draft rules — status "draft", never published from chat, no
 * cert number taken from the model.
 */
export async function createDraftListing(
  input: {
    cardQuery: string;
    grade: GradeAsk | "raw" | null;
    priceText: string;
    notes: string;
    seller: DraftSeller;
  },
  deps: CreateDraftDeps = {},
): Promise<{ ok: true; listing: PublicListing } | { ok: false; error: string }> {
  const resolved = resolveCardQuery(input.cardQuery);
  if (!resolved.card) return { ok: false, error: `I couldn't find a card matching "${input.cardQuery}".` };
  if (resolved.status === "ambiguous") {
    const names = resolved.alternatives.map((card) => `${card.name} · ${card.setName} #${card.number}`).join(", ");
    return { ok: false, error: `That matches a few cards — which one? ${names}` };
  }
  const price = parseListingPrice(input.priceText);
  if (!price) return { ok: false, error: "I need a price like $500, or 'best offer' for offers only." };
  const grade = input.grade;
  const state: ListingFlowState = {
    userId: input.seller.userId,
    step: "confirm",
    cardId: resolved.card.id,
    cardName: resolved.card.name,
    printSlug: resolved.finish ?? "normal",
    finish: resolved.finish,
    kind: grade === "raw" ? "raw" : grade ? "graded" : "raw",
    company: grade && grade !== "raw" ? grade.company : null,
    grade: grade && grade !== "raw" ? grade.grade : null,
    wear: null,
    priceCents: "cents" in price ? price.cents : null,
    photos: [],
    notes: input.notes,
    alternatives: [],
    seller: input.seller,
    startedAt: Date.now(),
    updatedAt: Date.now(),
  };
  return createDraftFromState(state, deps);
}

function isCancel(text: string): boolean {
  return /^\s*(cancel|stop|never ?mind|forget it)\s*$/i.test(text);
}

/**
 * Advance one walkthrough by one user message. One question at a
 * time — each reply asks exactly the next thing, never a dumped
 * form. `attachments` are the message's photo URLs (Discord CDN);
 * the photos step collects them.
 */
export async function advanceListingFlow(
  state: ListingFlowState,
  messageText: string,
  attachments: string[],
  now: number = Date.now(),
  deps: CreateDraftDeps = {},
): Promise<FlowOutcome> {
  if (now - state.updatedAt > LISTING_FLOW_TTL_MS) {
    return { state: null, reply: "That listing walkthrough timed out — say 'I want to make a listing' to start over.", done: true };
  }
  const text = messageText.trim();
  if (isCancel(text)) {
    return { state: null, reply: "Dropped it — nothing was listed.", done: true };
  }
  switch (state.step) {
    case "card": {
      if (state.alternatives.length > 0) {
        const pick = /^([1-3])\s*$/.exec(text);
        if (pick) {
          const chosen = state.alternatives[Number(pick[1]) - 1];
          if (chosen) {
            const next = touch({ ...state, cardId: chosen.id, cardName: chosen.name, printSlug: "normal", finish: null, alternatives: [], step: "condition" }, now);
            return { state: next, reply: `Got it — ${chosen.name}. Is it graded or raw?`, done: false };
          }
        }
        return { state: touch(state, now), reply: "Reply with the number of the card — 1, 2, or 3 — or type the full card name again.", done: false };
      }
      if (!text) return { state: touch(state, now), reply: "Which card are you selling? Give me the full name — e.g. Karen's Umbreon.", done: false };
      let resolved: ReturnType<typeof resolveCardQuery>;
      try {
        resolved = resolveCardQuery(text);
      } catch {
        return { state: touch(state, now), reply: "Keep it to one card — tell me the card name on its own.", done: false };
      }
      if (resolved.status === "ambiguous" && resolved.alternatives.length > 0) {
        const names = resolved.alternatives.map((card, i) => `${i + 1}. ${card.name} · ${card.setName} #${card.number}`).join("\n");
        const next = touch({ ...state, alternatives: resolved.alternatives }, now);
        return { state: next, reply: `I found a few cards matching that — reply with the number:\n${names}`, done: false };
      }
      if (!resolved.card) {
        return { state: touch(state, now), reply: `I couldn't find a card matching "${text}". Try the full card name, e.g. "Karen's Umbreon".`, done: false };
      }
      const next = touch(
        { ...state, cardId: resolved.card.id, cardName: resolved.card.name, printSlug: resolved.finish ?? "normal", finish: resolved.finish, step: "condition" },
        now,
      );
      return { state: next, reply: `Got it — ${resolved.card.name}. Is it graded or raw?`, done: false };
    }
    case "condition": {
      const lower = text.toLowerCase();
      if (/\bgraded\b|\bslab\b/.test(lower)) {
        const next = touch({ ...state, kind: "graded", step: "grade" }, now);
        return { state: next, reply: "Which grader and grade? e.g. PSA 8.", done: false };
      }
      if (/\braw\b/.test(lower)) {
        const next = touch({ ...state, kind: "raw", step: "wear" }, now);
        return { state: next, reply: "What condition — near mint, lightly played, moderately played, or heavily played?", done: false };
      }
      return { state: touch(state, now), reply: "Graded or raw — which one?", done: false };
    }
    case "grade": {
      const grade = parseGradeReply(text);
      if (!grade || grade === "raw") {
        return { state: touch(state, now), reply: "I didn't catch a grade — try 'PSA 8' (or say 'raw' if it's not graded).", done: false };
      }
      const next = touch({ ...state, company: grade.company, grade: grade.grade, step: "price" }, now);
      return { state: next, reply: `Got it — ${grade.company} ${grade.grade}. What price? e.g. $500, or say 'best offer' for offers only.`, done: false };
    }
    case "wear": {
      const wear = parseWearReply(text);
      if (!wear) {
        return { state: touch(state, now), reply: "Near mint, lightly played, moderately played, or heavily played — which one?", done: false };
      }
      const next = touch({ ...state, wear, step: "price" }, now);
      return { state: next, reply: "What price? e.g. $500, or say 'best offer' for offers only.", done: false };
    }
    case "price": {
      const price = parseListingPrice(text);
      if (!price) {
        return { state: touch(state, now), reply: "Give me a price like $500, or say 'best offer' for offers only.", done: false };
      }
      const next = touch({ ...state, priceCents: "cents" in price ? price.cents : null, step: "photos" }, now);
      return { state: next, reply: "Send photos of the card — attach them here — or say 'skip'.", done: false };
    }
    case "photos": {
      const photoUrls = attachments.filter((url) => /^https?:\/\//.test(url));
      if (photoUrls.length > 0) {
        const photos = [...state.photos, ...photoUrls].slice(0, 6);
        const next = touch({ ...state, photos, step: "photos" }, now);
        return { state: next, reply: `Got ${photos.length} photo${photos.length === 1 ? "" : "s"}. Send more, or say 'done' when you're ready to review.`, done: false };
      }
      if (/^\s*(skip|done|no|none)\s*$/i.test(text)) {
        const next = touch({ ...state, step: "confirm" }, now);
        return { state: next, reply: `Here's what I've got:\n${summaryLine(state)}\n\nShall I create this as a draft? Reply 'yes' to create it, or 'cancel' to drop it.`, done: false };
      }
      return { state: touch(state, now), reply: "Attach the photos here, or say 'skip' to go without.", done: false };
    }
    case "confirm": {
      if (/^\s*(yes|yeah|yep|create it|do it)\s*$/i.test(text)) {
        const created = await createDraftFromState(state, deps);
        if (!created.ok) {
          return { state: touch(state, now), reply: created.error, done: false };
        }
        return { state: null, reply: `Draft created: ${listingUrl(created.listing.id)} — review it on the site and publish when you're ready.`, done: true };
      }
      if (/^\s*(no|nope)\s*$/i.test(text)) {
        return { state: null, reply: "Dropped it — nothing was listed.", done: true };
      }
      return { state: touch(state, now), reply: `Here's what I've got:\n${summaryLine(state)}\n\nReply 'yes' to create this draft, or 'cancel' to drop it.`, done: false };
    }
  }
}
