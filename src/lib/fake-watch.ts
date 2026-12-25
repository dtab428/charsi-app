/**
 * Fake Watch — Dan's public repertoire of fake eBay listings.
 *
 * One-line rename: change FAKE_WATCH_NAME below and the page title,
 * the nav label and the page heading all follow (the route stays
 * /fake-watch either way).
 *
 * This module is pure (no database, no network): the nav, the page,
 * the API route and the seed parser all share it. The why-fake
 * signals are STRUCTURED values, not prose — they are the labeled
 * data the future fake detector (spec §19 / slice 19, PR #41,
 * flagged OFF) will learn from. No auto-detection lives here and
 * no verdict is ever rendered for a card Dan hasn't flagged.
 */

export const FAKE_WATCH_NAME = "Fake Watch";
export const FAKE_WATCH_PATH = "/fake-watch";

/** The why-fake taxonomy, as Dan described it (Dec 25, 2026). */
export const FAKE_SIGNALS = [
  { id: "texture", label: "Texture pattern wrong" },
  { id: "font", label: "Font wrong" },
  { id: "holo-pattern", label: "Holo pattern wrong" },
  { id: "holo-dark", label: "Holo too dark" },
  { id: "back-colors", label: "Back colors off" },
  { id: "edge-roundness", label: "Edges not the right roundness" },
] as const;

export type FakeSignalId = (typeof FAKE_SIGNALS)[number]["id"];

export function isFakeSignalId(value: unknown): value is FakeSignalId {
  return typeof value === "string" && FAKE_SIGNALS.some((signal) => signal.id === value);
}

export function fakeSignalLabel(id: FakeSignalId): string {
  return FAKE_SIGNALS.find((signal) => signal.id === id)?.label ?? id;
}

/** Where an entry came from. */
export type FakeWatchSource = "chat" | "discord-fakes-channel";

/** Whether the eBay listing still resolves. `gone` covers a listing
 *  eBay deleted and a seller eBay deleted — either way the record
 *  stays, because the flag is the record, not the link. */
export type ListingStatus = "unknown" | "active" | "ended" | "gone";

export const LISTING_STATUS_LABELS: Record<ListingStatus, string> = {
  unknown: "Listing status unknown",
  active: "Still listed",
  ended: "Listing ended",
  gone: "Listing gone — eBay deleted it",
};

/**
 * The eBay permalink (Dan, Dec 25 ~00:25am EST — confirmed):
 * ebay.com/itm/{itemId}?noredirect=true. No other form is ever
 * stored: shortcut links are resolved to their item id first and
 * then stored in this form.
 */
export function ebayPermalink(itemId: string): string {
  return `https://www.ebay.com/itm/${itemId}?noredirect=true`;
}

/** eBay item ids are 9–13 digits. Discord snowflakes (guild,
 *  channel, message ids) are 17–19 digits, so a bare-number scan
 *  never mistakes one for an item id. */
const ITEM_ID_PATTERN = /\b(\d{9,13})\b/;

/** The link form a seed message carried — the seed report breaks
 *  the count down by this. */
export type EbayLinkForm = "canonical" | "shortcut" | "bare-number" | "none";

export type ClassifiedEbayLink = {
  /** "other" is a link that is not an eBay listing link at all. */
  form: EbayLinkForm | "other";
  /** The item id when the link carries one; null for shortcuts
   *  (resolve the redirect first) and for messages with no link. */
  itemId: string | null;
  /** The original URL, kept so an unresolvable shortcut is still
   *  traceable. */
  sourceUrl: string | null;
};

const URL_PATTERN = /https?:\/\/[^\s<>"')]+/gi;

/**
 * Classify one URL. Canonical: ebay.com/itm/{digits} (any query —
 * the id is what matters). Shortcut: eBay's short links (ebay.us
 * codes), which redirect to a listing and do NOT carry the item id,
 * so the redirect must be followed to recover it. Anything else is
 * "other" and is never treated as an eBay link.
 */
export function classifyEbayLink(url: string): ClassifiedEbayLink {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { form: "none", itemId: null, sourceUrl: null };
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "ebay.us" || host.endsWith(".ebay.us")) {
    return { form: "shortcut", itemId: null, sourceUrl: url };
  }
  if (host === "ebay.com" || host.endsWith(".ebay.com")) {
    const itm = parsed.pathname.match(/\/itm\/(\d{9,13})(?:\/|$)/);
    if (itm) return { form: "canonical", itemId: itm[1], sourceUrl: url };
    return { form: "other", itemId: null, sourceUrl: url };
  }
  return { form: "other", itemId: null, sourceUrl: url };
}

/** The first eBay item id in free text: a canonical /itm/ link
 *  first, then a bare 9–13 digit number (Dan: "a bare number in a
 *  message IS an eBay item ID"). */
export function extractEbayItemId(text: string): string | null {
  const urls = text.match(URL_PATTERN) ?? [];
  for (const url of urls) {
    const classified = classifyEbayLink(url);
    if (classified.itemId) return classified.itemId;
  }
  const bare = text.match(ITEM_ID_PATTERN);
  return bare ? bare[1] : null;
}

/** First $-amount in free text, in cents, or null. */
export function extractPriceCents(text: string): number | null {
  const match = text.match(/\$\s?([\d,]+(?:\.\d{1,2})?)/);
  if (!match) return null;
  const cents = Math.round(parseFloat(match[1].replace(/,/g, "")) * 100);
  return Number.isFinite(cents) && cents > 0 ? cents : null;
}

export type FakeWatchEntryInput = {
  ebayItemId: string | null;
  cardName: string;
  setName: string | null;
  claimedGrade: string | null;
  sellerName: string | null;
  priceCents: number | null;
  priceCurrency: string;
  spottedAt: string;
  source: FakeWatchSource;
  sourceMessageId: string | null;
  sourceGuildId: string | null;
  sourceChannelId: string | null;
  sourceUrl: string | null;
  signals: FakeSignalId[];
  notes: string;
  listingStatus: ListingStatus;
  imageUrls: string[];
};

export type FakesChannelMessage = {
  id: string;
  timestamp: string;
  author: string | null;
  content: string;
  /** Discord CDN URLs from attachments / embeds — linked, never re-hosted. */
  pictures: string[];
};

export type ParsedFakesMessage = {
  entry: FakeWatchEntryInput;
  linkForm: EbayLinkForm;
};

/**
 * Turn one #fakes-channel message into a draft entry. The item id
 * comes from a canonical link or a bare number; a shortcut link
 * keeps its URL and a null item id until its redirect is followed
 * (see the seed report — shortcuts are resolved, never guessed).
 * Card name, seller and price are best-effort from the surrounding
 * text; when the message names no card, the name says so honestly
 * instead of inventing one. The full message text always lands in
 * notes, verbatim, so nothing Dan wrote is lost.
 *
 * Signals are NEVER inferred from the text: a message with no
 * reason text gets an empty signal list for Dan to fill in later.
 * Guessing why a card is fake would poison the detector's training
 * data.
 */
export function parseFakesChannelMessage(
  message: FakesChannelMessage,
  guildId: string,
  channelId: string,
): ParsedFakesMessage {
  const content = (message.content ?? "").trim();
  const urls = content.match(URL_PATTERN) ?? [];
  let linkForm: EbayLinkForm = "none";
  let itemId: string | null = null;
  let sourceUrl: string | null = null;
  for (const url of urls) {
    const classified = classifyEbayLink(url);
    if (classified.form === "canonical" && classified.itemId) {
      linkForm = "canonical";
      itemId = classified.itemId;
      sourceUrl = classified.sourceUrl;
      break;
    }
    if (classified.form === "shortcut" && linkForm === "none") {
      linkForm = "shortcut";
      sourceUrl = classified.sourceUrl;
    }
  }
  if (!itemId && linkForm === "none") {
    const bare = content.match(ITEM_ID_PATTERN);
    if (bare) {
      linkForm = "bare-number";
      itemId = bare[1];
    }
  }

  // Card name: the first line, minus the link / item id / price, when
  // it reads like a name; otherwise say so honestly.
  const firstLine = content.split(/\n/)[0]?.trim() ?? "";
  const nameCandidate = firstLine
    .replace(URL_PATTERN, "")
    .replace(ITEM_ID_PATTERN, "")
    .replace(/\$\s?[\d,]+(?:\.\d{1,2})?/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const cardName =
    nameCandidate.length >= 3 ? nameCandidate.slice(0, 160) : "Card not named in post";

  return {
    linkForm,
    entry: {
      ebayItemId: itemId,
      cardName,
      setName: null,
      claimedGrade: null,
      sellerName: null,
      priceCents: extractPriceCents(content),
      priceCurrency: "USD",
      spottedAt: message.timestamp,
      source: "discord-fakes-channel",
      sourceMessageId: message.id,
      sourceGuildId: guildId,
      sourceChannelId: channelId,
      sourceUrl,
      signals: [],
      notes: content,
      listingStatus: "unknown",
      imageUrls: message.pictures ?? [],
    },
  };
}

/** Validate an add-entry payload (single or batch). Returns the
 *  normalized entry or a plain-English error. An entry needs an
 *  item id OR a Discord source message — a shortcut that couldn't
 *  be resolved still counts, keyed by its message. */
export function validateFakeWatchInput(
  input: unknown,
): { ok: true; entry: FakeWatchEntryInput } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "Send one entry as a JSON object." };
  }
  const body = input as Record<string, unknown>;
  const ebayItemId =
    typeof body.ebayItemId === "string" && body.ebayItemId.trim() ? body.ebayItemId.trim() : null;
  if (ebayItemId !== null && !/^\d{9,13}$/.test(ebayItemId)) {
    return { ok: false, error: "eBay item id must be 9–13 digits." };
  }
  const cardName = typeof body.cardName === "string" ? body.cardName.trim() : "";
  if (!cardName) return { ok: false, error: "Card name is required." };
  if (cardName.length > 160) return { ok: false, error: "Card name is too long." };
  const signalsRaw = Array.isArray(body.signals) ? body.signals : [];
  const signals: FakeSignalId[] = [];
  for (const signal of signalsRaw) {
    if (!isFakeSignalId(signal)) return { ok: false, error: `Unknown fake signal: ${String(signal)}.` };
    if (!signals.includes(signal)) signals.push(signal);
  }
  const priceCents =
    typeof body.priceCents === "number" && Number.isFinite(body.priceCents) && body.priceCents > 0
      ? Math.round(body.priceCents)
      : null;
  const spottedAt =
    typeof body.spottedAt === "string" && body.spottedAt.trim() && !Number.isNaN(Date.parse(body.spottedAt))
      ? new Date(body.spottedAt).toISOString()
      : new Date().toISOString();
  const source = body.source === "discord-fakes-channel" ? "discord-fakes-channel" : "chat";
  const sourceMessageId =
    typeof body.sourceMessageId === "string" && body.sourceMessageId.trim() ? body.sourceMessageId.trim() : null;
  if (ebayItemId === null && sourceMessageId === null) {
    return { ok: false, error: "An entry needs an eBay item id or a Discord source message." };
  }
  const listingStatus =
    body.listingStatus === "active" || body.listingStatus === "ended" || body.listingStatus === "gone"
      ? body.listingStatus
      : "unknown";
  const imageUrls = Array.isArray(body.imageUrls)
    ? body.imageUrls.filter((url): url is string => typeof url === "string" && url.startsWith("http")).slice(0, 10)
    : [];
  const text = (value: unknown, max: number): string | null => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, max) : null;
  };
  return {
    ok: true,
    entry: {
      ebayItemId,
      cardName,
      setName: text(body.setName, 120),
      claimedGrade: text(body.claimedGrade, 40),
      sellerName: text(body.sellerName, 120),
      priceCents,
      priceCurrency: "USD",
      spottedAt,
      source,
      sourceMessageId,
      sourceGuildId: text(body.sourceGuildId, 30),
      sourceChannelId: text(body.sourceChannelId, 30),
      sourceUrl: text(body.sourceUrl, 500),
      signals,
      notes: typeof body.notes === "string" ? body.notes.trim().slice(0, 4000) : "",
      listingStatus,
      imageUrls,
    },
  };
}

/**
 * Fake Watch is Dan-only. The gate reads ADMIN_DISCORD_USER_ID
 * (set in Vercel by the admin-panel build); when it is unset nobody
 * is admin — fail closed, never open. The admin panel owns the
 * canonical platform-admin check when it lands; this swaps to it
 * in one line.
 */
export function isFakeWatchAdmin(userId: string | null | undefined): boolean {
  const adminId = process.env.ADMIN_DISCORD_USER_ID?.trim();
  return Boolean(userId && adminId && userId === adminId);
}

/** "$1,234.56" — prices render in dollars, never raw cents. */
export function formatPriceCents(cents: number | null, currency = "USD"): string | null {
  if (cents === null || cents === undefined) return null;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
  } catch {
    return `$${(cents / 100).toFixed(2)}`;
  }
}
