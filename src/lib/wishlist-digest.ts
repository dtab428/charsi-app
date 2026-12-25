import { getCatalog, toPublic } from "./catalog";
import type { CollectionEntry } from "./collection-store";
import { CHARSI_GOLD, type DiscordComponent, type DiscordEmbed } from "./discord";
import { printLabel } from "./prints";
import { WEAR_LABEL, isWear } from "./wear";

/**
 * Proactive wishlist digest (Dan, Dec 25 ~03:34am): an occasional
 * status-update DM from the bot — "you've still got N cards in your
 * favorites, still looking for these?" — opt-in (default OFF),
 * weekly at most, human voice, with quick add/remove actions.
 *
 * Hard rule: this NEVER replaces the watchbird alerts. New listings
 * and sales still ping instantly when they happen; the digest is
 * only a check-in and must not become a nag. So it is opt-in, it
 * fires at most once per cadence (the cron records last-sent and
 * skips until the interval has elapsed), it names real wishlist
 * cards, and it never marks anything seen or touches alert state.
 */

/** How often the digest may arrive. Weekly is the default (and the fastest allowed — never more than weekly). */
export type DigestCadence = "weekly" | "monthly";

/** Days between digests per cadence. */
export const DIGEST_INTERVAL_DAYS: Record<DigestCadence, number> = { weekly: 7, monthly: 30 };

/** A cadence from user input: only "weekly"/"monthly" pass through; anything else (or nothing) is weekly. */
export function parseDigestCadence(value: unknown): DigestCadence {
  return value === "monthly" ? "monthly" : "weekly";
}

/**
 * Is a digest due for this user right now? Off means never; no
 * last-sent means due (first one goes out on the next cron run);
 * otherwise the cadence must have fully elapsed since the last send.
 */
export function isDigestDue(
  prefs: { digestEnabled: boolean; digestCadence: DigestCadence; digestLastSentAt: string | null },
  now: Date = new Date(),
): boolean {
  if (!prefs.digestEnabled) return false;
  if (!prefs.digestLastSentAt) return true;
  const last = Date.parse(prefs.digestLastSentAt);
  if (!Number.isFinite(last)) return true;
  return now.getTime() - last >= DIGEST_INTERVAL_DAYS[prefs.digestCadence] * 24 * 60 * 60 * 1000;
}

export type DigestCard = {
  entryId: string;
  /** "Rayquaza ex — EX Deoxys #22 · reverse holo · PSA 8" (English display name, never a raw catalog name). */
  title: string;
  /** Short name for the Remove button label. */
  shortName: string;
  setName?: string;
  setNumber?: string;
  gradeLabel: string;
  thumbnailUrl?: string;
  cardUrl: string;
};

export type WishlistDigestMessage = {
  content: string;
  embeds: DiscordEmbed[];
  components: DiscordComponent[];
  /** Total wishlist copies (the count in the message). */
  total: number;
  /** The named cards (up to 3). */
  cards: DigestCard[];
};

/** How many wishlist cards the digest names (the rest is just the count). */
export const DIGEST_NAMED_CARDS = 3;

function digestCardFor(entry: CollectionEntry, origin: string): DigestCard | null {
  const catalog = getCatalog();
  const raw = catalog.cards.find((card) => card.id === entry.cardId);
  if (!raw) return null;
  const pub = toPublic(catalog, raw);
  const gradeLabel =
    entry.kind === "graded" && entry.company && entry.grade
      ? `${entry.company} ${entry.grade}`
      : isWear(entry.wear)
        ? WEAR_LABEL[entry.wear]
        : "Raw";
  const print = printLabel(entry.printing);
  const title = [pub.name, pub.setName ? `${pub.setName} #${pub.number}` : "", print, gradeLabel].filter(Boolean).join(" · ");
  return {
    entryId: entry.id,
    title,
    shortName: pub.name,
    setName: pub.setName,
    setNumber: pub.number,
    gradeLabel,
    thumbnailUrl: pub.small ?? undefined,
    cardUrl: `${origin}/card/${entry.cardId}`,
  };
}

/**
 * Pure: build the digest DM for a wishlist, or null when there is
 * nothing to check in on (an empty wishlist gets no digest — there
 * is nothing to ask about). The named cards are the most recently
 * added ones first, so the check-in feels current.
 */
export function buildWishlistDigest(entries: CollectionEntry[], userId: string, origin: string): WishlistDigestMessage | null {
  const total = entries.length;
  if (total === 0) return null;
  const named = [...entries]
    .sort((a, b) => b.addedAt - a.addedAt)
    .map((entry) => digestCardFor(entry, origin))
    .filter((card): card is DigestCard => card !== null)
    .slice(0, DIGEST_NAMED_CARDS);
  const content =
    total === 1
      ? `hey — quick check-in on your wishlist. you've still got 1 card you're hunting for. still looking? tap one to take it off, or browse for more.`
      : `hey — quick check-in on your wishlist. you've still got ${total} cards you're hunting for — here are a few of them. still looking? tap one to take it off, or browse for more.`;
  const embeds: DiscordEmbed[] = named.map((card, index) => ({
    title: card.title,
    url: card.cardUrl,
    color: CHARSI_GOLD,
    thumbnail: card.thumbnailUrl ? { url: card.thumbnailUrl } : undefined,
    fields: [
      { name: "Set", value: card.setName ?? "—", inline: true },
      { name: "Number", value: card.setNumber ?? "—", inline: true },
      { name: "Grade", value: card.gradeLabel, inline: true },
    ],
    // The last embed carries the reassurance: instant alerts are
    // untouched — a new listing or sale still pings right away.
    footer:
      index === named.length - 1
        ? { text: "This is just a check-in — your instant alerts haven't changed." }
        : undefined,
  }));
  const components: DiscordComponent[] = [
    {
      type: 1,
      components: [
        { type: 2, style: 5, label: "Open my wishlist", url: `${origin}/wishlist` },
        { type: 2, style: 5, label: "Browse cards", url: `${origin}/` },
      ],
    },
  ];
  if (named.length > 0) {
    components.push({
      type: 1,
      components: named.map((card) => ({
        type: 2,
        style: 4,
        label: `Remove ${card.shortName}`.slice(0, 80),
        custom_id: encodeDigestRemoveButtonId(card.entryId, userId),
      })),
    });
  }
  return { content, embeds, components, total, cards: named };
}

/**
 * A Remove button on a digest embed:
 * `digest-rm:<wishlist-entry-id>:<user-id>`. The entry id (not the
 * card id) rides on the button so the handler removes exactly the
 * copy named — a user can wishlist the same card twice at different
 * grades. The user id rides on it so the handler rejects a press
 * from anyone but the digest's owner. Discord caps custom_id at 100
 * characters; a UUID entry id + a ~19-digit user id always fits.
 */
export function encodeDigestRemoveButtonId(entryId: string, userId: string): string {
  return `digest-rm:${entryId}:${userId}`;
}

export function decodeDigestRemoveButtonId(customId: string): { entryId: string; userId: string } | null {
  if (!customId || customId.length > 100) return null;
  const parts = customId.split(":");
  if (parts[0] !== "digest-rm" || parts.length !== 3 || !parts[1] || !/^[0-9]{5,25}$/.test(parts[2] ?? "")) return null;
  return { entryId: parts[1], userId: parts[2] as string };
}
