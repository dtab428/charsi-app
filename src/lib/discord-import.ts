import type { IndexedCatalog } from "./catalog";
import { visionReadPhoto, type GeminiDeps } from "./gemini";
import { lineFromOcr, repairLine } from "./ocr-line";
import { readImage } from "./ocr";
import { slicePhoto, boxPosition } from "./photo-slicer";
import { extractPostAttributes, printSlugFor, type ImportMatch, type PostAttributes } from "./reddit-import";
import type { TradePost } from "./reddit";
import { resolveText } from "./resolve";
import type { Wear } from "./wear";

/**
 * Discord import pipeline (Dec 24, 2026) — every post shape drafts.
 *
 * Dan: posts are totally random and the system must be ready for any
 * case scenario. The pipeline reads a Discord post and returns one
 * draft candidate per thing for sale:
 *
 * 1. NO PRICE, ANY WORDING — OBO is just one wording. Any post with no
 *    scrapable price becomes a Best Offer draft (priceCents null).
 *    Never skipped for no-price.
 * 2. MULTI-CARD / MULTI-PRICE — each card-price pair becomes its own
 *    individual listing. Prices attach to the card named just before
 *    them on the same line; a price on its own line is a post-level
 *    price and pairs to unpriced cards in order.
 * 3. LOT — several cards for ONE price is a lot: one listing for the
 *    whole lot at that price, never sliced. Lot = 2+ cards, exactly 1
 *    price, and the price is post-level (not attached to one card) or
 *    the post says lot/bundle/take-all. Slicing only applies when
 *    cards carry their own prices.
 * 4. FUZZY MATCHING — a bare name ("Karen's Umbreon") resolves through
 *    resolveText; when text alone can't settle it (slab vs raw, which
 *    print), the enrichment pass reads the PICTURE — OCR first, then
 *    Gemini vision — the matching ladder from Dec 22.
 * 5. SLICER — one photo holding many cards, or separate photos per
 *    card. Separate photos map to cards in order; a shared photo is
 *    located by vision (one slice per card) and each slice runs the
 *    ladder. Hard cases fall back to the unmatched draft, never a guess.
 *
 * Pure parse first (planDiscordImport), async enrichment second
 * (enrichDiscordPlan: OCR → vision → slicer, bounded to 2 photos per
 * post). Enrichment never throws and never invents a card — a failure
 * leaves the plan as parsed.
 */

export type LotItem = {
  cardId: string;
  name: string;
  setName: string;
  number: string;
  printSlug: string;
  kind: "raw" | "graded";
  company: string | null;
  grade: string | null;
  quantity: number;
};

export type DraftCandidate = {
  /** "card" is one card; "lot" is several cards for one price; "unmatched" needs the seller to pick the card. */
  kind: "card" | "lot" | "unmatched";
  cardId: string | null;
  printSlug: string;
  itemKind: "raw" | "graded";
  company: string | null;
  grade: string | null;
  wear: Wear | null;
  certNumber: string | null;
  /** Null means Best Offer — no price on the post. Never a skip. */
  priceCents: number | null;
  quantity: number;
  photos: string[];
  lotItems: LotItem[] | null;
  /** Close alternatives for an ambiguous read — the seller picks. */
  alternatives: { id: string; name: string; setName: string; number: string }[];
  /** Text couldn't settle this one; the enrichment pass should look at the photo. */
  needsVision: boolean;
  note: string;
  attributes: PostAttributes;
};

export type DiscordImportPlan = {
  candidates: DraftCandidate[];
  hasLot: boolean;
  needsEnrichment: boolean;
};

const LOT_WORDS = /\b(lot|bundle|job lot|take all|take everything|for both|for all|for everything|whole lot|collection)\b/i;
/** "50 USD", "50 dollars", "50 bucks" — the suffix forms sellers write. */
const PRICE_SUFFIX = /(\d[\d,]*\.?\d*)\s*(?:usd|dollars?|bucks)\b/gi;
const PRICE_DOLLAR = /\$([\d,]+(?:\.\d{1,2})?)/g;

function centsFrom(dollarsText: string): number | null {
  const dollars = Number(dollarsText.replace(/,/g, ""));
  if (!Number.isFinite(dollars) || dollars < 0.5 || dollars > 100_000) return null;
  return Math.round(dollars * 100);
}

/**
 * Pull every price out of one chunk of text, with the price's position.
 * A chunk is one card's worth of text: "Karen's Umbreon $120" or
 * "$170 for both". The price belongs to the text just before it.
 */
function pricesIn(text: string): { index: number; length: number; cents: number }[] {
  const found: { index: number; length: number; cents: number }[] = [];
  for (const pattern of [PRICE_DOLLAR, PRICE_SUFFIX]) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const cents = centsFrom(match[1] ?? "");
      if (cents !== null) found.push({ index: match.index, length: match[0].length, cents });
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

/**
 * Split one segment at its prices: each price takes the text before it
 * as its own chunk, and any trailing text without a price is its own
 * chunk. "Karen's Umbreon $120 Espeon Gold Star $50" (one line, no
 * separator) becomes two chunks, each with its card and its price.
 */
function splitByPrices(segment: string): { text: string; priceCents: number | null }[] {
  const prices = pricesIn(segment);
  if (prices.length === 0) return [{ text: segment, priceCents: null }];
  const chunks: { text: string; priceCents: number | null }[] = [];
  let cursor = 0;
  for (const price of prices) {
    const text = segment.slice(cursor, price.index).trim();
    // Text before the price takes the price; a price with no text
    // before it ("$170 for both") is post-level — it still counts.
    chunks.push({ text, priceCents: price.cents });
    cursor = price.index + price.length;
  }
  const tail = segment.slice(cursor).trim();
  if (tail) chunks.push({ text: tail, priceCents: null });
  return chunks.length > 0 ? chunks : [{ text: segment, priceCents: null }];
}

/** Newlines, commas, semicolons, and spaced separators — never a bare "/" (card numbers are "4/62"). */
function splitSegments(text: string): string[] {
  const segments: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    for (const piece of line.split(/[,;]+/)) {
      for (const part of piece.split(/\s+(?:\/|•|\||—)\s+/)) {
        const cleaned = part
          .replace(/^[\s>*•\-–]+/, "")
          .replace(/^\d{1,2}[.)]\s+(?=\D)/, "")
          .trim();
        if (cleaned) segments.push(cleaned);
      }
    }
  }
  return segments;
}

const TRADE_SHORTHAND = /^(?:wts|wtb|wtt|fs|ft|lf|iso|selling|trading|for sale|for trade|looking for)\b[:\-–—\s]*/i;

/** Strip trade shorthand, [H]/[W] brackets, and offer words — the resolver reads the card, not the shorthand. */
function cleanChunkText(text: string): string {
  let cleaned = text.trim();
  for (;;) {
    const stripped = cleaned.replace(TRADE_SHORTHAND, "").trim();
    if (stripped === cleaned) break;
    cleaned = stripped;
  }
  // A leading "Lot:" / "Bundle:" labels the whole post, not the card —
  // strip it so "Lot: Karen's Umbreon" still resolves to the card.
  // (No card name starts with these words.)
  cleaned = cleaned.replace(/^(lot sale|job lot|take all|take everything|whole lot|collection|bundle|lot)\s*[:\-–—]?\s*/i, "");
  return cleaned
    .replace(/\[[^\]]{0,40}\]/g, " ")
    .replace(/\b(obo|or best offer|open to offers?|taking offers?|offers? welcome)\b\.?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function toMatch(item: ReturnType<typeof resolveText>[number]): ImportMatch | null {
  if (!item.card) return null;
  const grading = item.grading;
  const graded = grading != null && grading.grade != null;
  return {
    cardId: item.card.id,
    name: item.card.name,
    setName: item.card.setName,
    number: item.card.number,
    printedTotal: item.card.printedTotal,
    printSlug: printSlugFor(item),
    kind: graded ? "graded" : "raw",
    company: graded ? grading.company : null,
    grade: graded ? grading.grade : null,
  };
}

function toLotItem(match: ImportMatch, quantity: number): LotItem {
  return {
    cardId: match.cardId,
    name: match.name,
    setName: match.setName,
    number: match.number,
    printSlug: match.printSlug,
    kind: match.kind,
    company: match.company,
    grade: match.grade,
    quantity,
  };
}

function cardCandidate(match: ImportMatch, priceCents: number | null, attributes: PostAttributes, photos: string[], quantity: number): DraftCandidate {
  const parts: string[] = [];
  if (attributes.shippingNotes) parts.push(`Shipping: ${attributes.shippingNotes}`);
  if (priceCents === null) parts.push("No price on the post — Best Offer. Ask the seller for a price.");
  else if (attributes.openToOffers) parts.push("Open to offers.");
  return {
    kind: "card",
    cardId: match.cardId,
    printSlug: match.printSlug,
    itemKind: match.kind,
    company: match.company,
    grade: match.grade,
    wear: match.kind === "raw" ? attributes.wear : null,
    certNumber: attributes.certNumber,
    priceCents,
    quantity,
    photos,
    lotItems: null,
    alternatives: [],
    needsVision: false,
    note: parts.join(" "),
    attributes,
  };
}

function unmatchedCandidate(
  priceCents: number | null,
  attributes: PostAttributes,
  photos: string[],
  alternatives: DraftCandidate["alternatives"],
  needsVision: boolean,
  reason: string,
): DraftCandidate {
  const parts = [reason];
  if (alternatives.length > 0) {
    parts.push(`Did you mean: ${alternatives.map((alt) => `${alt.name} (${alt.setName} #${alt.number})`).join(", ")}? Pick the card when you review the draft.`);
  } else {
    parts.push("Pick the card when you review the draft.");
  }
  if (priceCents === null) parts.push("No price on the post — Best Offer.");
  return {
    kind: "unmatched",
    cardId: null,
    printSlug: "normal",
    itemKind: "raw",
    company: null,
    grade: null,
    wear: null,
    certNumber: null,
    priceCents,
    quantity: 1,
    photos,
    lotItems: null,
    alternatives,
    needsVision,
    note: parts.join(" "),
    attributes,
  };
}

/**
 * Pure: read a Discord post (title + body + photos) into draft
 * candidates. No I/O, no guessing — anything the text can't settle
 * becomes an unmatched candidate with needsVision set, never a skip.
 */
export function planDiscordImport(catalog: IndexedCatalog, post: TradePost): DiscordImportPlan {
  const fullText = (post.selftext || post.title || "").trim();
  const attributes = extractPostAttributes(fullText);
  const photos = post.pictures.slice(0, 6);
  const hasPhotos = photos.length > 0;

  type Pair = { match: ImportMatch; priceCents: number | null; attached: boolean; quantity: number };
  const pairs: Pair[] = [];
  const postLevelPrices: number[] = [];
  const unmatched: { priceCents: number | null; alternatives: DraftCandidate["alternatives"]; reason: string }[] = [];

  for (const segment of splitSegments(fullText)) {
    for (const chunk of splitByPrices(segment)) {
      if (!chunk.text) {
        // A price with no card text on its own chunk is post-level.
        if (chunk.priceCents !== null) postLevelPrices.push(chunk.priceCents);
        continue;
      }
      const cleaned = cleanChunkText(chunk.text);
      if (!cleaned) {
        if (chunk.priceCents !== null) postLevelPrices.push(chunk.priceCents);
        continue;
      }
      let items: ReturnType<typeof resolveText> = [];
      try {
        items = resolveText(catalog, cleaned);
      } catch {
        items = [];
      }
      const kept = items.filter((item) => item.card && (item.status === "matched" || item.confidence >= 0.72));
      if (kept.length === 0) {
        // "X and Y" on one line: the whole line failed, so try each
        // side on its own before giving up. ("Rayquaza and Deoxys" the
        // LEGEND is one card — the split only runs when the whole line
        // matched nothing, so a real joint name never splits.)
        const sides = cleaned.split(/\s+and\s+/i).filter((side) => side.trim());
        if (sides.length > 1) {
          let sideMatched = false;
          for (const side of sides) {
            try {
              const sideItems = resolveText(catalog, side.trim()).filter(
                (item) => item.card && (item.status === "matched" || item.confidence >= 0.72),
              );
              for (const item of sideItems.slice(0, 4)) {
                const match = toMatch(item);
                if (match) {
                  pairs.push({ match, priceCents: chunk.priceCents, attached: chunk.priceCents !== null, quantity: item.quantity });
                  sideMatched = true;
                }
              }
            } catch {
              // Fall through to unmatched below.
            }
          }
          if (sideMatched) continue;
        }
        // Nothing in the text names a card. If the chunk carried a
        // price it still matters (a sale post with an unreadable name);
        // bare chatter with no price and no card is ignored.
        const first = items[0];
        const alternatives = (first?.alternatives ?? []).map((alt) => ({ id: alt.id, name: alt.name, setName: alt.setName, number: alt.number }));
        if (chunk.priceCents !== null || first?.status === "ambiguous") {
          unmatched.push({
            priceCents: chunk.priceCents,
            alternatives,
            reason: first?.status === "ambiguous" ? "The post names a card but not clearly enough to pin the printing." : "The post doesn't name this card clearly.",
          });
        }
        continue;
      }
      for (const item of kept.slice(0, 4)) {
        const match = toMatch(item);
        if (!match) continue;
        if (item.status === "ambiguous") {
          unmatched.push({
            priceCents: chunk.priceCents,
            alternatives: (item.alternatives ?? []).map((alt) => ({ id: alt.id, name: alt.name, setName: alt.setName, number: alt.number })),
            reason: "The post names a card but not clearly enough to pin the printing.",
          });
          continue;
        }
        pairs.push({ match, priceCents: chunk.priceCents, attached: chunk.priceCents !== null, quantity: item.quantity });
      }
    }
  }

  // Dedupe reposts of the same card+price inside one post.
  const seenPair = new Set<string>();
  const uniquePairs = pairs.filter((pair) => {
    const key = `${pair.match.cardId}|${pair.match.printSlug}|${pair.priceCents ?? ""}`;
    if (seenPair.has(key)) return false;
    seenPair.add(key);
    return true;
  });

  const candidates: DraftCandidate[] = [];
  const totalPrices = uniquePairs.filter((pair) => pair.priceCents !== null).length + postLevelPrices.length;
  const anyAttached = uniquePairs.some((pair) => pair.attached);
  const lotWords = LOT_WORDS.test(fullText);
  // Lot: several cards, exactly ONE price, and the price is not pinned
  // to one card (it sits on its own line) — or the post says lot /
  // bundle / take-all. One price, many cards, and the price belongs to
  // the whole post: one listing for the whole lot.
  const isLot = uniquePairs.length >= 2 && totalPrices === 1 && (!anyAttached || lotWords);
  if (isLot) {
    const lotPrice = uniquePairs.find((pair) => pair.priceCents !== null)?.priceCents ?? postLevelPrices[0] ?? null;
    const first = uniquePairs[0] as Pair;
    const lotItems = uniquePairs.map((pair) => toLotItem(pair.match, pair.quantity));
    const names = lotItems.map((item) => item.name).join(", ");
    candidates.push({
      kind: "lot",
      cardId: first.match.cardId,
      printSlug: first.match.printSlug,
      itemKind: first.match.kind,
      company: first.match.company,
      grade: first.match.grade,
      wear: first.match.kind === "raw" ? attributes.wear : null,
      certNumber: attributes.certNumber,
      priceCents: lotPrice,
      quantity: 1,
      photos,
      lotItems,
      alternatives: [],
      needsVision: false,
      note: `Lot of ${lotItems.length} cards for ${lotPrice !== null ? `$${(lotPrice / 100).toFixed(2)}` : "Best Offer"} — sold together, not separately. Cards: ${names}.`,
      attributes,
    });
  } else {
    // Individual listings: attached prices stay attached; post-level
    // prices pair to unpriced cards in order; the rest are Best Offer.
    const remainingPrices = [...postLevelPrices];
    for (const pair of uniquePairs) {
      const price = pair.priceCents ?? remainingPrices.shift() ?? null;
      candidates.push(cardCandidate(pair.match, price, attributes, [], pair.quantity));
    }
    for (const entry of unmatched) {
      candidates.push(unmatchedCandidate(entry.priceCents, attributes, [], entry.alternatives, hasPhotos, entry.reason));
    }
  }

  // Photo-only post: no card in the text at all, but there are photos.
  // One unmatched candidate holding the photos — vision gets its shot
  // in the enrichment pass; the post is never silently skipped.
  if (candidates.length === 0 && hasPhotos) {
    const price = postLevelPrices[0] ?? null;
    candidates.push(unmatchedCandidate(price, attributes, photos, [], true, "The post names no card — the photo is all there is."));
  }

  // Assign photos. One candidate takes them all; several candidates
  // take them in order (separate photos per card); one shared photo
  // goes to every candidate and the enrichment pass slices it.
  if (candidates.length === 1) {
    (candidates[0] as DraftCandidate).photos = photos;
  } else if (candidates.length > 1) {
    if (photos.length === 1) {
      for (const candidate of candidates) candidate.photos = photos;
    } else {
      candidates.forEach((candidate, index) => {
        candidate.photos = photos[index] ? [photos[index] as string] : [];
      });
      // Extra photos (more photos than cards) join the candidate with
      // the fewest photos, so nothing is dropped.
      for (let index = candidates.length; index < photos.length; index += 1) {
        const photo = photos[index] as string;
        const target = candidates.reduce((a, b) => (a.photos.length <= b.photos.length ? a : b));
        target.photos.push(photo);
      }
      // A candidate left photo-less takes the first photo so every
      // draft has something to show.
      for (const candidate of candidates) {
        if (candidate.photos.length === 0 && photos[0]) candidate.photos = [photos[0]];
      }
    }
  }

  return {
    candidates,
    hasLot: candidates.some((candidate) => candidate.kind === "lot"),
    needsEnrichment: candidates.some((candidate) => candidate.needsVision) || (candidates.length >= 2 && photos.length === 1),
  };
}

// ---- Enrichment: OCR → vision → slicer (bounded, never throws) ----

export type DiscordImportEnrichDeps = {
  fetchImpl?: typeof fetch;
  gemini?: GeminiDeps;
  /** Override for tests — defaults to the real Gemini vision call. */
  visionImpl?: typeof visionReadPhoto;
  /** Override for tests — defaults to the real slicer. */
  sliceImpl?: typeof slicePhoto;
  /** Override for tests — defaults to tesseract OCR. */
  ocrImpl?: (bytes: Buffer) => Promise<string>;
};

const MAX_ENRICH_PHOTOS = 2;
const MAX_PHOTO_BYTES = 8_000_000;

async function fetchPhotoBytes(url: string, fetchImpl: typeof fetch): Promise<{ base64: string; mimeType: string } | null> {
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return null;
    const mimeType = (response.headers.get("content-type") ?? "").split(";")[0]?.trim() || "image/jpeg";
    if (!mimeType.startsWith("image/")) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0 || buffer.length > MAX_PHOTO_BYTES) return null;
    return { base64: buffer.toString("base64"), mimeType };
  } catch {
    return null;
  }
}

function visionToMatch(catalog: IndexedCatalog, description: string): ImportMatch | null {
  let items: ReturnType<typeof resolveText> = [];
  try {
    items = resolveText(catalog, description);
  } catch {
    return null;
  }
  const best = items.find((item) => item.card && item.status === "matched");
  if (!best) return null;
  return toMatch(best);
}

function fillFromMatch(candidate: DraftCandidate, match: ImportMatch): void {
  candidate.kind = "card";
  candidate.cardId = match.cardId;
  candidate.printSlug = match.printSlug;
  candidate.itemKind = match.kind;
  candidate.company = match.company;
  candidate.grade = match.grade;
  candidate.needsVision = false;
  candidate.alternatives = [];
  candidate.note = `Matched from the photo — review the card before publishing. ${candidate.note}`.trim();
}

/**
 * Async pass over a plan: for every candidate the text couldn't
 * settle, look at the photo — OCR first (free, local), then Gemini
 * vision, then the slicer for a shared multi-card photo. At most 2
 * photos per post, so one post can never burn the pull's time budget.
 * A failure anywhere leaves the plan exactly as parsed.
 */
export async function enrichDiscordPlan(
  catalog: IndexedCatalog,
  plan: DiscordImportPlan,
  post: TradePost,
  deps: DiscordImportEnrichDeps = {},
): Promise<DiscordImportPlan> {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const visionImpl = deps.visionImpl ?? visionReadPhoto;
  const sliceImpl = deps.sliceImpl ?? slicePhoto;
  const ocrImpl = deps.ocrImpl ?? readImage;
  const photos = post.pictures.slice(0, MAX_ENRICH_PHOTOS);
  if (photos.length === 0) return plan;

  const unmatched = plan.candidates.filter((candidate) => candidate.kind === "unmatched");
  const sharedPhoto = plan.candidates.length >= 2 && post.pictures.length === 1;

  // 1. OCR fallback: read the name/number off the photo, resolve it.
  // On Vercel readImage rejects by design (tesseract's worker cannot
  // load in serverless — see src/lib/ocr.ts) and vision gets its turn;
  // the rejection is catchable, never a process-killing crash.
  for (const candidate of unmatched) {
    if (candidate.kind !== "unmatched") continue;
    for (const photoUrl of candidate.photos.slice(0, MAX_ENRICH_PHOTOS)) {
      const bytes = await fetchPhotoBytes(photoUrl, fetchImpl);
      if (!bytes) continue;
      try {
        const text = await ocrImpl(Buffer.from(bytes.base64, "base64"));
        const line = repairLine(lineFromOcr(text, ""), (token) => catalog.tokenIndex.has(token), (token) => {
          const hits = (catalog.dictionary.get(token[0] ?? "") ?? []).filter((word) => word.startsWith(token) && word.length - token.length <= 4);
          return hits.length === 1 ? hits[0] : null;
        });
        if (!line) continue;
        const match = visionToMatch(catalog, line);
        if (match) {
          fillFromMatch(candidate, match);
          break;
        }
      } catch {
        // OCR failed on this photo; vision gets its turn.
      }
    }
  }

  // 2. Vision match: Gemini reads the cards in the photo; each one
  // resolves through the same fuzzy matcher as text.
  const stillUnmatched = plan.candidates.filter((candidate) => candidate.kind === "unmatched");
  if (stillUnmatched.length > 0) {
    for (const photoUrl of photos) {
      const bytes = await fetchPhotoBytes(photoUrl, fetchImpl);
      if (!bytes) continue;
      const read = await visionImpl(bytes, deps.gemini ?? {}).catch(() => null);
      if (!read || !read.ok) continue;
      for (const visionCard of read.cards) {
        const description = [visionCard.name, visionCard.setName ?? "", visionCard.number ? `#${visionCard.number}` : ""]
          .filter(Boolean)
          .join(" ");
        const match = visionToMatch(catalog, description);
        if (!match) continue;
        // One unmatched candidate takes the first confident vision
        // match; extra vision cards become their own candidates.
        const target = stillUnmatched.find((candidate) => candidate.kind === "unmatched");
        if (!target) break;
        if (target.photos.includes(photoUrl) || stillUnmatched.length === 1) {
          fillFromMatch(target, match);
          if (visionCard.graded && visionCard.company && visionCard.grade) {
            target.company = visionCard.company;
            target.grade = visionCard.grade;
            target.itemKind = "graded";
          }
          if (visionCard.certNumber) target.certNumber = visionCard.certNumber;
        } else {
          plan.candidates.push(cardCandidate(match, null, target.attributes, [photoUrl], 1));
        }
      }
      if (!plan.candidates.some((candidate) => candidate.kind === "unmatched")) break;
    }
  }

  // 3. Slicer: several card candidates share one photo — locate each
  // card in it so the draft can say where its card sits.
  if (sharedPhoto) {
    const bytes = await fetchPhotoBytes(post.pictures[0] as string, fetchImpl);
    if (bytes) {
      const sliced = await sliceImpl(bytes, deps.gemini ?? {}).catch(() => null);
      if (sliced && sliced.ok && sliced.slices.length >= 2) {
        for (const slice of sliced.slices) {
          const match = visionToMatch(catalog, slice.description);
          if (!match) continue;
          const candidate = plan.candidates.find((entry) => entry.kind === "card" && entry.cardId === match.cardId);
          if (candidate) {
            candidate.note = `${candidate.note} Photo: the ${boxPosition(slice.box)} card in the shared photo.`.trim();
          }
        }
      }
    }
  }

  return {
    candidates: plan.candidates,
    hasLot: plan.hasLot,
    needsEnrichment: plan.candidates.some((candidate) => candidate.needsVision),
  };
}
