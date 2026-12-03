import type { IndexedCatalog } from "./catalog";
import { picturesOf, recentTrades, type TradePost } from "./reddit";
import { resolveText } from "./resolve";

export type ImportMatch = {
  cardId: string;
  name: string;
  setName: string;
  number: string;
  printedTotal: number;
  printSlug: string;
  kind: "raw" | "graded";
  company: string | null;
  grade: string | null;
};

export type ImportPreview = {
  post: TradePost;
  matches: ImportMatch[];
  priceCents: number | null;
  note: string;
};

const LOT = /\b(binder|collection|hundreds|lot\b|bulk|sealed|various|tons|many cards|whole set)\b/i;
const POST_URL = /^(?:https?:\/\/)?(?:www\.|old\.)?reddit\.com\/r\/[^/]+\/comments\/([a-z0-9]+)(?:\/|$)/i;
const SHORT_URL = /^(?:https?:\/\/)?redd\.it\/([a-z0-9]+)(?:\/|$)/i;
const PRICE = /\$([\d,]+(?:\.\d{1,2})?)/;

/** Pull the base-36 post id out of a Reddit post URL (reddit.com, old.reddit.com, or redd.it). Null when it isn't one. */
export function parseRedditPostUrl(url: string): string | null {
  const trimmed = url.trim();
  return POST_URL.exec(trimmed)?.[1] ?? SHORT_URL.exec(trimmed)?.[1] ?? null;
}

/** First $-amount in the text as cents, or null. Bounds match the listing price range. */
export function priceFromText(text: string): number | null {
  const match = PRICE.exec(text);
  if (!match) return null;
  const dollars = Number((match[1] ?? "").replace(/,/g, ""));
  if (!Number.isFinite(dollars) || dollars < 0.5 || dollars > 100_000) return null;
  return Math.round(dollars * 100);
}

/** The print slug the resolved line describes: 1st-edition and finish, same vocabulary as the listing form. */
export function printSlugFor(item: { finish: string | null; stampRead: boolean; modifiers: string[] }): string {
  const first = item.modifiers.includes("first");
  if (first && item.finish === "holo") return "1st-edition-holo";
  if (first) return "1st-edition";
  if (item.finish === "reverse" || item.stampRead) return "reverse-holo";
  if (item.finish === "holo") return "holo";
  return "normal";
}

function postFromJson(record: Record<string, unknown>): TradePost | null {
  const id = typeof record.id === "string" ? record.id : "";
  const title = typeof record.title === "string" ? record.title.slice(0, 300) : "";
  const permalink = typeof record.permalink === "string" ? record.permalink : "";
  if (!id || !title || !permalink.startsWith("/r/")) return null;
  return {
    id,
    title,
    author: typeof record.author === "string" ? record.author.slice(0, 40) : "",
    permalink: `https://www.reddit.com${permalink}`,
    created: typeof record.created_utc === "number" ? record.created_utc : 0,
    pictures: picturesOf(record),
    selftext: typeof record.selftext === "string" ? record.selftext.slice(0, 500) : "",
  };
}

/**
 * Fetch one public r/pkmntcgtrades post, read-only. First the public
 * reddit.com JSON endpoint; if Reddit refuses it, the same photon-reddit
 * mirror the trades page already uses, matched by post id (only recent
 * posts are in its window). Throws when neither returns the post.
 */
export async function fetchRedditPost(postId: string, fetcher: typeof fetch = fetch): Promise<TradePost> {
  const response = await fetcher(`https://www.reddit.com/r/pkmntcgtrades/comments/${postId}.json`, {
    signal: AbortSignal.timeout(12_000),
    headers: { accept: "application/json", "user-agent": "charsi/1.0" },
  }).catch(() => null);
  if (response?.ok) {
    const payload = (await response.json().catch(() => null)) as unknown;
    const record = Array.isArray(payload) ? ((payload[0] as { data?: { children?: { data?: Record<string, unknown> }[] } })?.data?.children?.[0]?.data ?? null) : null;
    const post = record ? postFromJson(record) : null;
    if (post) return post;
  }
  const recent = await recentTrades().catch(() => null);
  const found = recent?.find((post) => post.id === postId);
  if (found) return found;
  throw new Error(`Reddit didn’t return that post${response ? ` (HTTP ${response.status})` : ""} — it may be deleted, private, or older than the trades feed.`);
}

/**
 * Strip a trade title down to what the card resolver reads: the [H]/[W]
 * brackets, dollar amounts (the price is parsed separately), "4/62" style
 * number/total pairs (the total only confuses the resolver), and payment
 * words. The common Reddit form — name, set, number — then resolves
 * cleanly; "4/62" and "$300" on their own would not.
 */
export function cleanImportTitle(title: string): string {
  return title
    .replace(/\[[^\]]{0,40}\]/g, " ")
    .replace(/\$[\d,]+(?:\.\d{1,2})?/g, " ")
    .replace(/\b(\d+)\s*\/\s*\d+\b/g, "$1")
    .replace(/\b(paypal|pp|obo|shipped|friends?\s*&\s*family|g\s*&\s*s|f\s*&\s*f)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}
/**
 * Read a trade post the way the trades page does — cards from the title,
 * price from the title or body, pictures as attached — and enrich each
 * match with the print, kind, and grade the title states, so a draft
 * listing can be built from it. Never creates anything.
 */
export function parseImportPost(catalog: IndexedCatalog, post: TradePost): { matches: ImportMatch[]; priceCents: number | null; note: string } {
  const priceCents = priceFromText(`${post.title} ${post.selftext}`);
  if (LOT.test(post.title)) {
    return { matches: [], priceCents, note: "This post is a group of cards. The title doesn’t name one printing, so nothing was pinned. A photo with several cards was not split apart." };
  }
  const cleaned = cleanImportTitle(post.title);
  let items: ReturnType<typeof resolveText> = [];
  try {
    items = resolveText(catalog, cleaned);
  } catch {
    items = [];
  }
  const matches: ImportMatch[] = [];
  const notes: string[] = [];
  for (const item of items) {
    if (!item.card || (item.status !== "matched" && item.confidence < 0.72)) continue;
    const grading = item.grading;
    const graded = grading != null && grading.grade != null;
    if (grading != null && grading.grade == null) notes.push("The title names a grader but no grade, so this reads as raw — fix it when you review the draft.");
    matches.push({
      cardId: item.card.id,
      name: item.card.name,
      setName: item.card.setName,
      number: item.card.number,
      printedTotal: item.card.printedTotal,
      printSlug: printSlugFor(item),
      kind: graded ? "graded" : "raw",
      company: graded ? grading.company : null,
      grade: graded ? grading.grade : null,
    });
    if (matches.length >= 4) break;
  }
  if (matches.length === 0) {
    return { matches, priceCents, note: "The title doesn’t name one card clearly. Open the post and use the pictures there." };
  }
  if (matches.length > 1) notes.push("The title names more than one card. These are the ones that read cleanly. A photo of several cards was not split apart.");
  if (post.pictures.length > 1) notes.push("More than one picture is attached. Only the title was matched.");
  if (priceCents == null) notes.push("No price on the post — enter one to draft it.");
  return { matches, priceCents, note: notes.join(" ") };
}
