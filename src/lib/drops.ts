import { dbOne, dbQuery, dbTx, isDbNotSetupError } from "./db";
import type { DiscordEmbed } from "./discord";
import { sendChannelMessage } from "./discord";
import { createListing, getListing } from "./marketplace-store";
import { notifyListingFavoriters, recentListingFromPublic } from "./listing-favorites-store";
import type { GradeAsk } from "./listing-match";
import type { PublicListing } from "./marketplace";

/**
 * Live drops (slice 13, spec §16.3). A drop is a listing with a
 * schedule: limited stock that goes live at a set time, announced in
 * a Discord channel, claimed one unit at a time through the existing
 * test-mode checkout, and sold out automatically when stock hits zero.
 *
 * Stock model — the listing IS the stock: `quantity` is the total
 * stock, a claim holds one unit for an hour, and payment decrements
 * quantity by one. No second stock counter, no duplicate records
 * (§18.1). Oversell is prevented by the claim transaction (see
 * claimDropUnit): one row lock on the listing serializes concurrent
 * claims, and the partial unique index in migration 021 is the
 * backstop for one active claim per buyer.
 *
 * Slice 12 dependency (unmerged — PR #30, branch discord-slice-12):
 * this slice does NOT rebuild it. Drop claim orders go through the
 * existing computeFee seam in src/lib/fees.ts as-is, so the 2% take
 * flows automatically when slice 12 merges. The integration points
 * slice 12 (and slice 11's guild config) will wire at merge time are
 * named in the PR body, not built here: the Seller badge on the drop
 * announcement + listing page, subscription gating on drop creation,
 * and early-drop role access on /claim.
 *
 * Stripe is TEST MODE ONLY (§17.4: the dispute/chargeback design is
 * not decided — no live payments anywhere in this slice).
 *
 * §25 seam (slice 22 builds the notification feed): each notifiable
 * event has ONE funnel function — announceDropLive (drop.live),
 * closeSoldOutDrop (drop.sold_out), claimDropUnit (drop.claimed).
 * Slice 22 wires emission into those three functions; nothing here
 * builds the notifications table, feed, or bell.
 */

/** How long a claim holds its unit while the buyer checks out. Matches the checkout reservation window (1h, order-store.ts). */
export const DROP_CLAIM_WINDOW_MS = 60 * 60 * 1000;
/** The farthest out a drop may be scheduled. */
export const DROP_MAX_SCHEDULE_DAYS = 30;
/** Most copies one drop may offer. */
export const DROP_MAX_STOCK = 100;

export type DropClaimStatus = "claimed" | "paid" | "released" | "expired";

export type DropClaim = {
  id: string;
  listingId: string;
  buyerId: string;
  status: DropClaimStatus;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
};

/**
 * A drop's schedule + live state, read best-effort from the listing
 * row (migration 021). Null when the listing is not a drop or the
 * columns are not there yet — a pre-021 database reads as "no drop",
 * never an error.
 */
export type DropInfo = {
  /** When the drop goes live. */
  startsAt: string;
  /** Discord channel the go-live announcement goes to (null = no channel announcement). */
  channelId: string | null;
  /** When the drop actually went live (null = not yet). */
  liveAt: string | null;
  /** When the go-live announcement was posted (null = not yet). */
  announcedAt: string | null;
  /** When the drop sold out (null = not sold out). */
  soldOutAt: string | null;
  /** When the sold-out announcement was posted (null = not yet). */
  soldOutAnnouncedAt: string | null;
  /** Total stock (the listing's quantity). */
  stock: number;
  /** Live (unexpired, unpaid) claims holding a unit right now. */
  activeClaims: number;
  /** Units a new claim could still take: stock minus held units. */
  unitsLeft: number;
  /** The viewer's own live claim, when one was asked for and exists. */
  myClaim: DropClaim | null;
};

export type DropStatus = "scheduled" | "live" | "sold-out";

/**
 * Pure: a drop's state from its info + the listing's status. A draft
 * is never live — the seller has to publish it (photos + timestamp
 * attestation, the normal draft flow) before the set time, or the
 * go-live sweep skips it. A listing whose stock is gone is sold out
 * even if the sold-out flip has not landed yet.
 */
export function dropStatus(info: DropInfo, listingStatus: string, now: Date = new Date()): DropStatus {
  if (listingStatus === "sold" || info.soldOutAt !== null || info.unitsLeft <= 0) return "sold-out";
  if (listingStatus !== "active") return "scheduled";
  if (info.liveAt !== null) return "live";
  return Date.parse(info.startsAt) <= now.getTime() ? "live" : "scheduled";
}

/** Pure: units a new claim could take — stock minus live claims, never below zero. */
export function dropUnitsLeft(stock: number, activeClaims: number): number {
  return Math.max(0, stock - activeClaims);
}

/**
 * Minimum claim time left that can still start a Stripe Checkout
 * Session. Stripe needs at least 30 minutes on a session; 31 leaves
 * a minute of slack — a claim with less left than that cannot start
 * a session, and the buyer claims again instead of paying into a
 * doomed one.
 */
export const DROP_CHECKOUT_MIN_REMAINING_MS = 31 * 60_000;

export type DropCheckoutCheck =
  | { ok: true; claim: DropClaim; amountCents: number; sessionExpiresAt: number }
  | { ok: false; error: string };

/**
 * Pure: the drop half of POST /api/checkout's validation (slice 13),
 * factored out so the money path is testable without Stripe or
 * Postgres. Mirrors the route exactly, in order: the claim must be
 * for this listing and this buyer, live (claimed, unexpired), with
 * enough time left to start a session, and the drop itself must be
 * live. On success the amount is ONE unit's price — never price ×
 * quantity — and the session expiry is the claim expiry in epoch
 * seconds, so a payment can never land after the hold lapsed.
 */
export function checkDropClaimForCheckout(input: {
  claim: DropClaim | null;
  listingId: string;
  buyerId: string;
  priceCents: number;
  dropInfo: DropInfo | null;
  listingStatus: string;
  now?: Date;
}): DropCheckoutCheck {
  const { claim, listingId, buyerId, priceCents, dropInfo, listingStatus } = input;
  const now = input.now ?? new Date();
  if (!claim || claim.listingId !== listingId) {
    return { ok: false, error: "That claim isn't for this listing." };
  }
  if (claim.buyerId !== buyerId) {
    return { ok: false, error: "That claim belongs to someone else." };
  }
  const expiresMs = Date.parse(claim.expiresAt);
  if (claim.status !== "claimed" || expiresMs <= now.getTime()) {
    return { ok: false, error: "That claim has expired — claim again for a fresh hour." };
  }
  if (expiresMs - now.getTime() < DROP_CHECKOUT_MIN_REMAINING_MS) {
    return { ok: false, error: "That claim is about to expire — claim again for a fresh hour." };
  }
  if (!dropInfo || dropStatus(dropInfo, listingStatus, now) !== "live") {
    return { ok: false, error: "That drop isn't live right now." };
  }
  return { ok: true, claim, amountCents: priceCents, sessionExpiresAt: Math.floor(expiresMs / 1000) };
}

/**
 * Pure: the no-claim half of POST /api/checkout — a drop listing
 * without a claim id is never bought outright (the normal path would
 * sell every copy at once). Null when the listing is not a drop.
 */
export function dropCheckoutWithoutClaimError(dropInfo: DropInfo | null): string | null {
  return dropInfo ? "That's a live drop — claim one unit first, then pay for your claim." : null;
}

/**
 * What the listing page shows for a drop: the status plus the numbers
 * — plain data, so the client component takes it as a prop (a
 * type-only import; the DB code in this module never reaches the
 * client bundle).
 */
export type DropView = {
  status: DropStatus;
  startsAt: string;
  unitsLeft: number;
  stock: number;
  activeClaims: number;
  myClaim: { id: string; expiresAt: string } | null;
};

/** Pure: a DropInfo + the listing's status → the page's DropView. */
export function dropView(info: DropInfo, listingStatus: string, now: Date = new Date()): DropView {
  return {
    status: dropStatus(info, listingStatus, now),
    startsAt: info.startsAt,
    unitsLeft: info.unitsLeft,
    stock: info.stock,
    activeClaims: info.activeClaims,
    myClaim: info.myClaim ? { id: info.myClaim.id, expiresAt: info.myClaim.expiresAt } : null,
  };
}

/**
 * Pure: parse a /drop `starts` value. Accepts "in 30m", "in 2h",
 * "in 3d" (whole amounts, 1–720 minutes / 1–720 hours / 1–30 days),
 * or an ISO 8601 datetime. Returns the go-live time, or null when the
 * value is not one of those, is in the past, or is more than
 * DROP_MAX_SCHEDULE_DAYS out. `now` is injectable so tests can move
 * time without waiting.
 */
export function parseDropStart(value: string, now: Date = new Date()): Date | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const relative = /^in\s+(\d+)\s*([mhd])$/i.exec(trimmed);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = (relative[2] ?? "m").toLowerCase();
    if (!Number.isInteger(amount) || amount < 1) return null;
    const ms = unit === "m" ? amount * 60_000 : unit === "h" ? amount * 3_600_000 : amount * 86_400_000;
    if (unit === "m" && amount > 60 * 24 * DROP_MAX_SCHEDULE_DAYS) return null;
    if (unit === "h" && amount > 24 * DROP_MAX_SCHEDULE_DAYS) return null;
    if (unit === "d" && amount > DROP_MAX_SCHEDULE_DAYS) return null;
    return new Date(now.getTime() + ms);
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  if (parsed.getTime() <= now.getTime()) return null;
  if (parsed.getTime() - now.getTime() > DROP_MAX_SCHEDULE_DAYS * 86_400_000) return null;
  return parsed;
}

/** Pure: is this the listing id (or URL) the buyer means? Accepts a bare UUID or a Charsi listing URL. */
export function parseDropListingRef(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) return trimmed;
  const fromUrl = /\/listings\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(trimmed);
  return fromUrl?.[1] ?? null;
}

function toDropClaim(row: {
  id: string;
  listing_id: string;
  buyer_id: string;
  status: string;
  created_at: Date | string;
  expires_at: Date | string;
  paid_at: Date | string | null;
}): DropClaim | null {
  const status = row.status;
  if (status !== "claimed" && status !== "paid" && status !== "released" && status !== "expired") return null;
  const createdAt = row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at;
  const expiresAt = row.expires_at instanceof Date ? row.expires_at.toISOString() : row.expires_at;
  const paidAt = row.paid_at instanceof Date ? row.paid_at.toISOString() : row.paid_at;
  return { id: row.id, listingId: row.listing_id, buyerId: row.buyer_id, status, createdAt, expiresAt, paidAt: paidAt ?? null };
}

type DropRow = {
  drop_starts_at: Date | string | null;
  drop_channel_id: string | null;
  drop_live_at: Date | string | null;
  drop_announced_at: Date | string | null;
  drop_sold_out_at: Date | string | null;
  drop_sold_out_announced_at: Date | string | null;
  quantity: number;
};

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : value;
}

/**
 * A listing's drop info, best-effort: null when it is not a drop or
 * migration 021 is not applied yet (same pattern as getTimestampInfo
 * for slice 9). `viewerId` adds the viewer's own live claim when one
 * exists. Active claims are counted live (unexpired, unpaid), so an
 * expired claim never holds stock past its hour.
 */
export async function getDropInfo(listingId: string, viewerId?: string | null): Promise<DropInfo | null> {
  try {
    const row = await dbOne<DropRow>(
      `SELECT drop_starts_at, drop_channel_id, drop_live_at, drop_announced_at,
              drop_sold_out_at, drop_sold_out_announced_at, quantity
         FROM listings WHERE id = $1`,
      [listingId],
    );
    if (!row || row.drop_starts_at === null) return null;
    const startsAt = iso(row.drop_starts_at);
    if (!startsAt) return null;
    const activeRows = await dbQuery<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM drop_claims
        WHERE listing_id = $1 AND status = 'claimed' AND expires_at > now()`,
      [listingId],
    );
    const activeClaims = Number(activeRows[0]?.count ?? 0) || 0;
    let myClaim: DropClaim | null = null;
    if (viewerId) {
      const mine = await dbOne<{
        id: string;
        listing_id: string;
        buyer_id: string;
        status: string;
        created_at: Date | string;
        expires_at: Date | string;
        paid_at: Date | string | null;
      }>(
        `SELECT id, listing_id, buyer_id, status, created_at, expires_at, paid_at FROM drop_claims
          WHERE listing_id = $1 AND buyer_id = $2 AND status = 'claimed' AND expires_at > now()
          ORDER BY created_at DESC LIMIT 1`,
        [listingId, viewerId],
      );
      myClaim = mine ? toDropClaim(mine) : null;
    }
    return {
      startsAt,
      channelId: row.drop_channel_id,
      liveAt: iso(row.drop_live_at),
      announcedAt: iso(row.drop_announced_at),
      soldOutAt: iso(row.drop_sold_out_at),
      soldOutAnnouncedAt: iso(row.drop_sold_out_announced_at),
      stock: row.quantity,
      activeClaims,
      unitsLeft: dropUnitsLeft(row.quantity, activeClaims),
      myClaim,
    };
  } catch {
    return null;
  }
}

/**
 * Create a drop from a /drop command: a draft listing (source
 * 'discord', origin 'manual' — the seller created it, the bot only
 * carried the command) with the schedule attached. The draft stays a
 * draft until the seller publishes it on Charsi with photos — the
 * normal publish gate, including the slice-9 timestamp attestation
 * for Discord drafts — so a drop never goes live without the seller's
 * own photos of the card. Throws DropSetupError when migration 021 is
 * not applied yet (the draft is left on the seller's account page,
 * where they can discard it).
 */
export class DropSetupError extends Error {
  constructor() {
    super("Live drops need migration 021 applied in Neon first (db/migrations/021_slice13_live_drops.sql).");
    this.name = "DropSetupError";
  }
}

export async function createDrop(input: {
  sellerId: string;
  sellerName: string;
  cardId: string;
  printSlug: string;
  kind: "raw" | "graded";
  company: string | null;
  grade: string | null;
  priceCents: number;
  stock: number;
  startsAt: Date;
  channelId: string | null;
  guildId: string | null;
}): Promise<PublicListing> {
  const listing = await createListing({
    sellerId: input.sellerId,
    sellerName: input.sellerName,
    sellerAvatar: null,
    cardId: input.cardId,
    printSlug: input.printSlug,
    kind: input.kind,
    company: input.company,
    grade: input.grade,
    wear: input.kind === "raw" ? "NM" : null,
    quantity: input.stock,
    priceCents: input.priceCents,
    notes: `Live drop — goes live ${input.startsAt.toISOString()}.`,
    photos: [],
    certNumber: null,
    status: "draft",
    source: "discord",
    originRef: null,
    sourceGuildId: input.guildId,
    origin: "manual",
  });
  try {
    await dbQuery(`UPDATE listings SET drop_starts_at = $2, drop_channel_id = $3 WHERE id = $1`, [listing.id, input.startsAt.toISOString(), input.channelId]);
  } catch (error) {
    if (isDbNotSetupError(error)) throw new DropSetupError();
    throw error;
  }
  return listing;
}

/**
 * Flip one due drop live: only when the listing is published (active),
 * the start time has passed, and it is not live yet. Returns true when
 * this call flipped it. The conditional UPDATE is the once-guard —
 * concurrent callers cannot flip the same drop twice. The announcement
 * is a separate step (announceDropLive), so a failed post never blocks
 * the drop going live, and the cron retries the announcement.
 */
export async function activateDrop(listingId: string): Promise<boolean> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `UPDATE listings SET drop_live_at = now(), updated_at = now()
        WHERE id = $1 AND status = 'active' AND drop_starts_at IS NOT NULL
          AND drop_starts_at <= now() AND drop_live_at IS NULL
        RETURNING id`,
      [listingId],
    );
    return rows.length > 0;
  } catch {
    return false;
  }
}

/**
 * Drops due to go live right now: published, start time passed, not
 * live yet. The cron sweeps these; the claim path and the listing
 * read activate lazily through activateDrop instead, so a drop is
 * claimable the moment its time passes even between cron runs
 * (Vercel Hobby runs each cron at most once a day).
 */
export async function listDueDrops(limit = 50): Promise<{ id: string }[]> {
  try {
    return await dbQuery<{ id: string }>(
      `SELECT id FROM listings
        WHERE status = 'active' AND drop_starts_at IS NOT NULL
          AND drop_starts_at <= now() AND drop_live_at IS NULL
        ORDER BY drop_starts_at ASC LIMIT $1`,
      [Math.max(1, Math.min(100, limit))],
    );
  } catch {
    return [];
  }
}

/** Drops whose start time passed but whose listing is still a draft — the seller has to publish first. The cron reports them instead of silently skipping them. */
export async function listUnpublishedDueDrops(limit = 50): Promise<{ id: string }[]> {
  try {
    return await dbQuery<{ id: string }>(
      `SELECT id FROM listings
        WHERE status = 'draft' AND drop_starts_at IS NOT NULL AND drop_starts_at <= now()
        ORDER BY drop_starts_at ASC LIMIT $1`,
      [Math.max(1, Math.min(100, limit))],
    );
  } catch {
    return [];
  }
}

/** Drops that went live but whose announcement never posted (or failed) — the cron retries them. */
export async function listUnannouncedLiveDrops(limit = 50): Promise<{ id: string }[]> {
  try {
    return await dbQuery<{ id: string }>(
      `SELECT id FROM listings
        WHERE status = 'active' AND drop_live_at IS NOT NULL AND drop_announced_at IS NULL
        ORDER BY drop_live_at ASC LIMIT $1`,
      [Math.max(1, Math.min(100, limit))],
    );
  } catch {
    return [];
  }
}

/** Drops that sold out but whose sold-out announcement never posted — the cron retries them. */
export async function listUnannouncedSoldOutDrops(limit = 50): Promise<{ id: string }[]> {
  try {
    return await dbQuery<{ id: string }>(
      `SELECT id FROM listings
        WHERE status = 'sold' AND drop_sold_out_at IS NOT NULL AND drop_sold_out_announced_at IS NULL
        ORDER BY drop_sold_out_at ASC LIMIT $1`,
      [Math.max(1, Math.min(100, limit))],
    );
  } catch {
    return [];
  }
}

/**
 * Claim the announcement slot for one column: sets the timestamp only
 * when it is still NULL, so exactly one caller wins. The winner posts;
 * a failed post releases the slot (sets it back to NULL) so a later
 * run retries instead of the announcement being lost forever. The
 * query function is injectable so tests can drive a fake ledger.
 */
export async function claimAnnouncementSlot(
  listingId: string,
  column: "drop_announced_at" | "drop_sold_out_announced_at",
  query: (text: string, params?: unknown[]) => Promise<{ id: string }[]> = dbQuery,
): Promise<boolean> {
  try {
    const rows = await query(
      `UPDATE listings SET ${column} = now(), updated_at = now() WHERE id = $1 AND ${column} IS NULL RETURNING id`,
      [listingId],
    );
    return rows.length > 0;
  } catch {
    return false;
  }
}

async function releaseAnnouncementSlot(
  listingId: string,
  column: "drop_announced_at" | "drop_sold_out_announced_at",
  query: (text: string, params?: unknown[]) => Promise<unknown[]> = dbQuery,
): Promise<void> {
  try {
    await query(`UPDATE listings SET ${column} = NULL WHERE id = $1`, [listingId]);
  } catch {
    // A stuck slot is retried by the cron's unannounced sweep; never throw out of an announcement.
  }
}

export type DropEmbedInput = {
  cardName: string;
  printLabel: string;
  condition: string;
  priceCents: number;
  sellerName: string;
  listingUrl: string;
  unitsLeft: number;
};

/** Pure: the go-live announcement embed — card, price, units left, and how to claim. */
export function buildDropLiveEmbed(drop: DropEmbedInput): DiscordEmbed {
  return {
    title: `🔴 LIVE DROP — ${drop.cardName}`,
    description: `${drop.cardName} · ${drop.printLabel} · ${drop.condition} — $${(drop.priceCents / 100).toFixed(2)} each · ${drop.unitsLeft} left`,
    url: drop.listingUrl,
    color: 0xd4a574,
    fields: [
      { name: "Claim one", value: `Tap **Claim one** below, or run \`/claim ${drop.listingUrl}\` — one unit per buyer, first come first served. You have an hour to pay once you claim.` },
      { name: "Seller", value: drop.sellerName },
      { name: "View on Charsi", value: `[Open the drop](${drop.listingUrl})` },
    ],
    footer: { text: "Sold out closes automatically. Test-mode checkout — no real money moves." },
  };
}

/** Pure: the sold-out announcement embed. */
export function buildDropSoldOutEmbed(drop: DropEmbedInput): DiscordEmbed {
  return {
    title: `Sold out — ${drop.cardName}`,
    description: `${drop.cardName} · ${drop.printLabel} · ${drop.condition} — every unit claimed.`,
    url: drop.listingUrl,
    color: 0xd4a574,
    fields: [{ name: "View on Charsi", value: `[Open the drop](${drop.listingUrl})` }],
    footer: { text: "This drop is sold out." },
  };
}

export type DropAnnounceSend = (
  channelId: string,
  embeds: DiscordEmbed[],
  components?: { type: number; components?: { type: number; style?: number; label?: string; custom_id?: string }[] }[],
) => Promise<{ configured: boolean; ok: boolean }>;

export type AnnounceDeps = {
  send?: DropAnnounceSend;
  getListingFn?: (id: string) => Promise<PublicListing | null>;
  getDropInfoFn?: (id: string) => Promise<DropInfo | null>;
  claimSlot?: (listingId: string, column: "drop_announced_at" | "drop_sold_out_announced_at") => Promise<boolean>;
  releaseSlot?: (listingId: string, column: "drop_announced_at" | "drop_sold_out_announced_at") => Promise<void>;
  /** Injectable query for the sold-out flip (closeSoldOutDrop only). */
  query?: (text: string, params?: unknown[]) => Promise<{ id: string }[]>;
};

/**
 * §25 funnel — drop.live. THE single function that posts a go-live
 * announcement: claims the slot, posts once to the drop's channel,
 * releases the slot on failure. Slice 22 wires the notification
 * emission in here (event type drop.live). Returns whether the
 * announcement was posted. Never throws — a failed announcement must
 * not fail the cron or the claim that triggered it.
 */
export async function announceDropLive(listingId: string, origin: string, deps: AnnounceDeps = {}): Promise<boolean> {
  const send = deps.send ?? sendChannelMessage;
  const getListingFn = deps.getListingFn ?? getListing;
  const getDropInfoFn = deps.getDropInfoFn ?? getDropInfo;
  const claimSlot =
    deps.claimSlot ?? ((id: string, column: "drop_announced_at" | "drop_sold_out_announced_at") => claimAnnouncementSlot(id, column));
  const releaseSlot =
    deps.releaseSlot ?? ((id: string, column: "drop_announced_at" | "drop_sold_out_announced_at") => releaseAnnouncementSlot(id, column));
  let listing: PublicListing | null = null;
  let info: DropInfo | null = null;
  try {
    listing = await getListingFn(listingId);
    info = await getDropInfoFn(listingId);
  } catch {
    return false;
  }
  if (!listing || !info || !info.channelId) return false;
  // A priceless listing has no price to announce — drops are priced by construction.
  if (listing.priceCents === null) return false;
  if (!(await claimSlot(listingId, "drop_announced_at"))) return false;
  const condition =
    listing.kind === "graded" && listing.company && listing.grade ? `${listing.company} ${listing.grade}` : (listing.wear ?? "Raw");
  const result = await send(
    info.channelId,
    [
      buildDropLiveEmbed({
        cardName: listing.card?.name ?? listing.cardId,
        printLabel: listing.printLabel,
        condition,
        priceCents: listing.priceCents,
        sellerName: listing.sellerName,
        listingUrl: `${origin}/listings/${listing.id}`,
        unitsLeft: info.unitsLeft,
      }),
    ],
    [{ type: 1, components: [{ type: 2, style: 1, label: "Claim one", custom_id: `claim:${listing.id}` }] }],
  ).catch(() => ({ configured: false, ok: false }));
  if (!result.ok) {
    await releaseSlot(listingId, "drop_announced_at");
    return false;
  }
  return true;
}

/**
 * §25 funnel — drop.sold_out. THE single function that closes a
 * sold-out drop AND announces it: flips the listing to sold (only
 * when stock is zero and it is not already closed), then posts the
 * sold-out announcement once. Slice 22 wires the notification
 * emission in here (event type drop.sold_out). Returns whether this
 * call closed it.
 */
export async function closeSoldOutDrop(listingId: string, origin: string, deps: AnnounceDeps = {}): Promise<boolean> {
  const send = deps.send ?? sendChannelMessage;
  const getListingFn = deps.getListingFn ?? getListing;
  const getDropInfoFn = deps.getDropInfoFn ?? getDropInfo;
  const claimSlot =
    deps.claimSlot ?? ((id: string, column: "drop_announced_at" | "drop_sold_out_announced_at") => claimAnnouncementSlot(id, column));
  const releaseSlot =
    deps.releaseSlot ?? ((id: string, column: "drop_announced_at" | "drop_sold_out_announced_at") => releaseAnnouncementSlot(id, column));
  const query = deps.query ?? dbQuery;
  let flipped = false;
  try {
    const rows = await query(
      `UPDATE listings SET status = 'sold', drop_sold_out_at = now(), reserved_until = NULL, reserved_by = NULL, updated_at = now()
        WHERE id = $1 AND status = 'active' AND quantity <= 0 AND drop_sold_out_at IS NULL
        RETURNING id`,
      [listingId],
    );
    flipped = rows.length > 0;
  } catch {
    return false;
  }
  if (!flipped) return false;
  let listing: PublicListing | null = null;
  try {
    listing = await getListingFn(listingId);
  } catch {
    return false;
  }
  if (!listing) return false;
  // Dec 26, 2026 — wishlist category 3: the drop sold out, so its
  // favoriters hear it sold — the same sold alert a single-unit sale
  // sends, from the one funnel that flips a drop to sold. It fires
  // on the flip itself, even when the channel announcement below
  // cannot (no channel, no info) — the listing is gone either way.
  // Best-effort; the flip already landed, and a missing migration
  // 057 reads as no favoriters.
  await notifyListingFavoriters(recentListingFromPublic(listing), "sold", origin).catch(() => undefined);
  let info: DropInfo | null = null;
  try {
    info = await getDropInfoFn(listingId);
  } catch {
    return false;
  }
  if (!info || !info.channelId) return false;
  // A priceless listing has no price to announce — drops are priced by construction.
  if (listing.priceCents === null) return false;
  if (!(await claimSlot(listingId, "drop_sold_out_announced_at"))) return false;
  const condition =
    listing.kind === "graded" && listing.company && listing.grade ? `${listing.company} ${listing.grade}` : (listing.wear ?? "Raw");
  const result = await send(info.channelId, [
    buildDropSoldOutEmbed({
      cardName: listing.card?.name ?? listing.cardId,
      printLabel: listing.printLabel,
      condition,
      priceCents: listing.priceCents,
      sellerName: listing.sellerName,
      listingUrl: `${origin}/listings/${listing.id}`,
      unitsLeft: 0,
    }),
  ]).catch(() => ({ configured: false, ok: false }));
  if (!result.ok) {
    await releaseSlot(listingId, "drop_sold_out_announced_at");
    return false;
  }
  return true;
}

export type ClaimResult =
  | { ok: true; claim: DropClaim; unitsLeft: number }
  | { ok: false; reason: "not-a-drop" | "not-live" | "sold-out" | "already-claimed" | "not-setup" | "own-listing" };

export type ClaimTx = <R extends Record<string, unknown>>(text: string, params?: unknown[]) => Promise<R[]>;

export type ClaimDeps = {
  /** Injectable transaction runner (default dbTx) so tests can drive a fake ledger. */
  runTx?: <T>(work: (query: ClaimTx) => Promise<T>) => Promise<T>;
  now?: Date;
};

/**
 * §25 funnel — drop.claimed. THE single function that claims one unit
 * of a drop. Slice 22 wires the notification emission in here (event
 * type drop.claimed).
 *
 * Oversell prevention: the whole check-and-insert runs inside ONE
 * transaction holding a row lock (`SELECT ... FOR UPDATE`) on the
 * listing, so concurrent claims serialize on the listing row — two
 * buyers claiming the last unit cannot both pass the stock check.
 * Inside the lock: lapsed claims are released first (so an expired
 * hold never blocks a fresh claim), live claims are counted, and the
 * insert only happens when stock remains. The partial unique index
 * (migration 021) is the backstop for one active claim per buyer.
 * A claim holds its unit for DROP_CLAIM_WINDOW_MS (1h); the Stripe
 * Checkout Session created for it expires at the same moment, so a
 * payment can never land after the hold lapsed.
 */
export async function claimDropUnit(listingId: string, buyerId: string, deps: ClaimDeps = {}): Promise<ClaimResult> {
  const runTx = deps.runTx ?? dbTx;
  const now = deps.now ?? new Date();
  try {
    return await runTx(async (query) => {
      const locked = await query<{ id: string; seller_id: string; status: string; quantity: number; drop_starts_at: Date | string | null; drop_live_at: Date | string | null }>(
        `SELECT id, seller_id, status, quantity, drop_starts_at, drop_live_at FROM listings WHERE id = $1 FOR UPDATE`,
        [listingId],
      );
      const listing = locked[0];
      if (!listing || listing.drop_starts_at === null) return { ok: false, reason: "not-a-drop" } as ClaimResult;
      if (listing.seller_id === buyerId) return { ok: false, reason: "own-listing" } as ClaimResult;
      if (listing.status !== "active") return { ok: false, reason: "sold-out" } as ClaimResult;
      // Lazy go-live inside the same lock: a drop whose time has passed
      // is live now, even between cron runs.
      const startsAt = listing.drop_starts_at instanceof Date ? listing.drop_starts_at : new Date(listing.drop_starts_at);
      const liveAt = listing.drop_live_at === null ? null : listing.drop_live_at instanceof Date ? listing.drop_live_at : new Date(listing.drop_live_at);
      if (liveAt === null) {
        if (startsAt.getTime() > now.getTime()) return { ok: false, reason: "not-live" } as ClaimResult;
        await query(`UPDATE listings SET drop_live_at = now(), updated_at = now() WHERE id = $1`, [listingId]);
      }
      // Lapsed holds release first — an expired claim never blocks a fresh one.
      await query(`UPDATE drop_claims SET status = 'expired' WHERE listing_id = $1 AND status = 'claimed' AND expires_at <= now()`, [listingId]);
      const counted = await query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM drop_claims WHERE listing_id = $1 AND status = 'claimed' AND expires_at > now()`,
        [listingId],
      );
      const activeClaims = Number(counted[0]?.count ?? 0) || 0;
      if (dropUnitsLeft(listing.quantity, activeClaims) <= 0) return { ok: false, reason: "sold-out" } as ClaimResult;
      const mine = await query<{ id: string }>(
        `SELECT id FROM drop_claims WHERE listing_id = $1 AND buyer_id = $2 AND status = 'claimed' AND expires_at > now() LIMIT 1`,
        [listingId, buyerId],
      );
      if (mine.length > 0) return { ok: false, reason: "already-claimed" } as ClaimResult;
      const inserted = await query<{ id: string; created_at: Date | string; expires_at: Date | string }>(
        `INSERT INTO drop_claims (listing_id, buyer_id, expires_at)
         VALUES ($1, $2, now() + interval '1 hour') RETURNING id, created_at, expires_at`,
        [listingId, buyerId],
      );
      const row = inserted[0];
      if (!row) return { ok: false, reason: "sold-out" } as ClaimResult;
      const claim: DropClaim = {
        id: row.id,
        listingId,
        buyerId,
        status: "claimed",
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
        expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : row.expires_at,
        paidAt: null,
      };
      return { ok: true, claim, unitsLeft: dropUnitsLeft(listing.quantity, activeClaims + 1) } as ClaimResult;
    });
  } catch (error) {
    if (isDbNotSetupError(error)) return { ok: false, reason: "not-setup" };
    throw error;
  }
}

/** One claim by id, or null. Best-effort — null when migration 021 is not applied. */
export async function getDropClaim(claimId: string): Promise<DropClaim | null> {
  try {
    const row = await dbOne<{
      id: string;
      listing_id: string;
      buyer_id: string;
      status: string;
      created_at: Date | string;
      expires_at: Date | string;
      paid_at: Date | string | null;
    }>(`SELECT id, listing_id, buyer_id, status, created_at, expires_at, paid_at FROM drop_claims WHERE id = $1`, [claimId]);
    return row ? toDropClaim(row) : null;
  } catch {
    return null;
  }
}

/** Release one claim's hold (checkout expired / cancelled): claimed → released, freeing the unit. False when it was not a live claim. */
export async function releaseDropClaim(claimId: string, deps: { query?: (text: string, params?: unknown[]) => Promise<{ id: string }[]> } = {}): Promise<boolean> {
  const query = deps.query ?? dbQuery;
  try {
    const rows = await query(
      `UPDATE drop_claims SET status = 'released' WHERE id = $1 AND status = 'claimed' RETURNING id`,
      [claimId],
    );
    return rows.length > 0;
  } catch {
    return false;
  }
}

/** Sweep lapsed holds to 'expired' so they stop counting against stock. Returns how many were released. */
export async function releaseExpiredClaims(limit = 100): Promise<number> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `UPDATE drop_claims SET status = 'expired' WHERE id IN (
         SELECT id FROM drop_claims WHERE status = 'claimed' AND expires_at <= now() LIMIT $1
       ) RETURNING id`,
      [Math.max(1, Math.min(500, limit))],
    );
    return rows.length;
  } catch {
    return 0;
  }
}

export type PayClaimResult = { paid: boolean; soldOut: boolean };

export type PayClaimDeps = {
  /** Injectable transaction runner (default dbTx) so tests can drive a fake ledger. */
  runTx?: <T>(work: (query: ClaimTx) => Promise<T>) => Promise<T>;
  /** Injectable sold-out closer (default closeSoldOutDrop). */
  closeSoldOut?: (listingId: string, origin: string) => Promise<boolean>;
};

/**
 * The webhook-side paid transition for a drop claim: claimed → paid
 * (only from a live claim — the conditional UPDATE is the idempotency
 * guard, so a redelivered webhook never pays the same claim twice),
 * then quantity −1. When quantity hits zero the drop closes via
 * closeSoldOutDrop (the single sold-out funnel — flip + announcement).
 * The caller records the seller's collection decrement by ONE unit
 * (recordCharsiSale with { quantity: 1 }), never by the listing's
 * remaining quantity.
 */
export async function payDropClaim(claimId: string, origin: string, deps: PayClaimDeps = {}): Promise<PayClaimResult> {
  const runTx = deps.runTx ?? dbTx;
  const closeSoldOut = deps.closeSoldOut ?? closeSoldOutDrop;
  let listingId: string | null = null;
  try {
    const paid = await runTx(async (query) => {
      const claimed = await query<{ listing_id: string }>(
        `UPDATE drop_claims SET status = 'paid', paid_at = now() WHERE id = $1 AND status = 'claimed' AND expires_at > now() RETURNING listing_id`,
        [claimId],
      );
      if (claimed.length === 0) return null;
      listingId = claimed[0]?.listing_id ?? null;
      await query(`UPDATE listings SET quantity = GREATEST(quantity - 1, 0), updated_at = now() WHERE id = $1`, [listingId]);
      return listingId;
    });
    if (!paid || !listingId) return { paid: false, soldOut: false };
  } catch {
    return { paid: false, soldOut: false };
  }
  const soldOut = await closeSoldOut(listingId, origin).catch(() => false);
  return { paid: true, soldOut };
}

/**
 * Pure: the /drop reply for a scheduled drop — what it is, when it
 * goes live, and the one step the seller still owes (publish with
 * photos before the set time, or it never goes live).
 */
export function dropScheduledMessage(input: {
  cardName: string;
  priceCents: number;
  stock: number;
  startsAt: Date;
  listingUrl: string;
  channelName: string | null;
}): string {
  const when = input.startsAt.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    `Drop scheduled — ${input.cardName} × ${input.stock} at $${(input.priceCents / 100).toFixed(2)} each, going live ${when}. ` +
    `Add your photos and publish it before then or it won't go live: ${input.listingUrl}` +
    (input.channelName ? ` It'll be announced in #${input.channelName} when it goes live.` : ` It'll be announced in this channel when it goes live.`)
  );
}

/** Pure: the /claim reply — one unit held for an hour, and where to pay for it. */
export function dropClaimMessage(input: { cardName: string; priceCents: number; listingUrl: string; unitsLeft: number }): string {
  return (
    `Claimed — one ${input.cardName} at $${(input.priceCents / 100).toFixed(2)} is held for you for an hour. ` +
    `Pay for it here: ${input.listingUrl} (${input.unitsLeft} left after yours). If you don't pay in time the hold releases and someone else can claim it.`
  );
}

/** Pure: the /claim reply when the claim did not happen — one plain line per failure, never a guess at what to do next. */
export function claimErrorMessage(reason: Exclude<ClaimResult, { ok: true }>["reason"]): string {
  if (reason === "not-a-drop") return "That listing isn't a drop — drops are the timed, limited-stock listings announced in a channel.";
  if (reason === "not-live") return "That drop hasn't gone live yet — check the announcement for the go-live time.";
  if (reason === "sold-out") return "That drop is sold out.";
  if (reason === "already-claimed") return "You already claimed one unit of this drop — pay for it from the listing page before your hour runs out.";
  if (reason === "own-listing") return "That's your own drop — you can't claim from yourself.";
  return "Live drops aren't set up yet — migration 021 needs applying in Neon first.";
}

/** Grade label for a drop's card, from the parsed grade option (or the card text). */
export function dropGradeLabel(grade: GradeAsk | "raw" | null): string {
  if (!grade) return "raw";
  if (grade === "raw") return "raw";
  return `${grade.company} ${grade.grade}`;
}
