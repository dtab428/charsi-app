import { randomInt } from "node:crypto";
import { dbOne, dbQuery, dbTx, isDbNotSetupError } from "./db";
import { isPaymentsNotSetupError } from "./connect";

/**
 * Giveaways (slice 15, spec §16.3). A seller runs a giveaway for one of
 * their listings. The mechanism, stated plainly on the giveaway page:
 * anyone signed in clicks Enter — one entry per person — and when the
 * seller draws, the winner is picked uniformly at random from all the
 * entries and recorded on the giveaway. Nothing is rigged and nothing
 * is re-drawn: the draw is one transaction, the winner is final.
 *
 * §25 seam (slice 22 wires the notification feed in): a giveaway being
 * won is the notifiable event `giveaway.won`. Its creation lives in
 * exactly ONE place — drawGiveaway below — so slice 22 wires emission
 * in there without a rewrite. No notifications table, feed, or bell is
 * built here.
 */

export type GiveawayStatus = "open" | "drawn";

export type Giveaway = {
  id: string;
  sellerId: string;
  listingId: string;
  title: string;
  endsAt: string | null;
  status: GiveawayStatus;
  winnerId: string | null;
  drawnAt: string | null;
  createdAt: string;
  /** Entries so far. */
  entryCount: number;
};

export type GiveawayInput = {
  listingId: string;
  title: string;
  /** ISO date string, or null/empty for no end date. */
  endsAt?: string | null;
};

/** Validate a seller's giveaway form. Null when it is good to create. */
export function validateGiveawayInput(input: GiveawayInput): string | null {
  if (!input.listingId || typeof input.listingId !== "string") return "Pick one of your listings as the prize.";
  const title = input.title.trim();
  if (title.length < 3 || title.length > 120) return "Give the giveaway a title between 3 and 120 characters.";
  if (input.endsAt) {
    const at = Date.parse(input.endsAt);
    if (!Number.isFinite(at)) return "That end date doesn’t parse.";
    if (at <= Date.now()) return "The end date has to be in the future.";
  }
  return null;
}

/**
 * Pure: pick the winner uniformly at random from the entries.
 * `random` returns a float in [0, 1) — injected so tests can fix it.
 * Null when there are no entries to draw from.
 */
export function pickGiveawayWinner(entries: string[], random: () => number): string | null {
  if (entries.length === 0) return null;
  const index = Math.floor(random() * entries.length);
  return entries[Math.min(index, entries.length - 1)];
}

/** Pure: can entries still come in? (Open, and before the end date when there is one.) */
export function giveawayAcceptsEntries(giveaway: Pick<Giveaway, "status" | "endsAt">, now: Date = new Date()): boolean {
  if (giveaway.status !== "open") return false;
  if (giveaway.endsAt && Date.parse(giveaway.endsAt) <= now.getTime()) return false;
  return true;
}

type GiveawayDbRow = {
  id: string;
  sellerId: string;
  listingId: string;
  title: string;
  endsAt: string | null;
  status: GiveawayStatus;
  winnerId: string | null;
  drawnAt: string | null;
  createdAt: string;
  entryCount: string;
};

const GIVEAWAY_COLS = `g.id, g.seller_id AS "sellerId", g.listing_id AS "listingId",
  g.title, g.ends_at AS "endsAt", g.status, g.winner_id AS "winnerId",
  g.drawn_at AS "drawnAt", g.created_at AS "createdAt",
  (SELECT COUNT(*) FROM giveaway_entries e WHERE e.giveaway_id = g.id) AS "entryCount"`;

function toGiveaway(row: GiveawayDbRow): Giveaway {
  return {
    id: row.id,
    sellerId: row.sellerId,
    listingId: row.listingId,
    title: row.title,
    endsAt: row.endsAt,
    status: row.status,
    winnerId: row.winnerId,
    drawnAt: row.drawnAt,
    createdAt: row.createdAt,
    entryCount: Number(row.entryCount) || 0,
  };
}

/**
 * Create a giveaway for one of the seller's listings. The listing must
 * belong to the seller — checked here, not trusted from the form.
 * Returns null when the listing is not theirs / 023 is not applied.
 */
export async function createGiveaway(sellerId: string, input: GiveawayInput): Promise<Giveaway | null> {
  const error = validateGiveawayInput(input);
  if (error) throw new Error(error);
  try {
    const owned = await dbOne<{ id: string }>(`SELECT id FROM listings WHERE id = $1 AND seller_id = $2`, [input.listingId, sellerId]);
    if (!owned) return null;
    const created = await dbOne<{ id: string }>(
      `INSERT INTO giveaways (seller_id, listing_id, title, ends_at)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [sellerId, input.listingId, input.title.trim(), input.endsAt ? new Date(input.endsAt).toISOString() : null],
    );
    if (!created) return null;
    return getGiveaway(created.id);
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return null;
    throw error;
  }
}

/** One giveaway by id, public read (title, prize, status, winner). Null when missing / 023 not applied. */
export async function getGiveaway(id: string): Promise<Giveaway | null> {
  try {
    const row = await dbOne<GiveawayDbRow>(`SELECT ${GIVEAWAY_COLS} FROM giveaways g WHERE g.id = $1`, [id]);
    return row ? toGiveaway(row) : null;
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return null;
    throw error;
  }
}

/** The seller's giveaways, newest first. Empty when 023 is not applied. */
export async function listGiveawaysForSeller(sellerId: string): Promise<Giveaway[]> {
  try {
    const rows = await dbQuery<GiveawayDbRow>(`SELECT ${GIVEAWAY_COLS} FROM giveaways g WHERE g.seller_id = $1 ORDER BY g.created_at DESC`, [sellerId]);
    return rows.map(toGiveaway);
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** The open giveaway for a listing, if any — the listing page's badge. Null when none / 023 not applied. */
export async function getOpenGiveawayForListing(listingId: string): Promise<Giveaway | null> {
  try {
    const row = await dbOne<GiveawayDbRow>(
      `SELECT ${GIVEAWAY_COLS} FROM giveaways g WHERE g.listing_id = $1 AND g.status = 'open' ORDER BY g.created_at DESC LIMIT 1`,
      [listingId],
    );
    return row ? toGiveaway(row) : null;
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * Enter a giveaway. One entry per person (the primary key enforces
 * it). Returns "entered" on a new entry, "already" when they already
 * entered, "closed" when entries are no longer accepted, or "missing"
 * when the giveaway does not exist / 023 is not applied.
 */
export async function enterGiveaway(giveawayId: string, userId: string): Promise<"entered" | "already" | "closed" | "missing"> {
  try {
    const giveaway = await getGiveaway(giveawayId);
    if (!giveaway) return "missing";
    if (!giveawayAcceptsEntries(giveaway)) return "closed";
    const rows = await dbQuery<{ user_id: string }>(
      `INSERT INTO giveaway_entries (giveaway_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING user_id`,
      [giveawayId, userId],
    );
    return rows.length > 0 ? "entered" : "already";
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return "missing";
    throw error;
  }
}

/** True when this user already entered this giveaway. False when not / 023 missing. */
export async function hasEnteredGiveaway(giveawayId: string, userId: string): Promise<boolean> {
  try {
    const row = await dbOne<{ user_id: string }>(`SELECT user_id FROM giveaway_entries WHERE giveaway_id = $1 AND user_id = $2`, [giveawayId, userId]);
    return row !== null;
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return false;
    throw error;
  }
}

/**
 * Draw the winner — the §25 `giveaway.won` event's single creation
 * point. One transaction: lock the giveaway row, check the caller is
 * the seller and the giveaway is still open, read the entries, pick
 * uniformly at random, record the winner. Returns the winner's user
 * id, or null when there is nothing to draw (not the seller's, already
 * drawn, no entries, or 023 missing).
 */
export async function drawGiveaway(giveawayId: string, sellerId: string): Promise<string | null> {
  try {
    return await dbTx(async (query) => {
      const locked = await query<{ id: string; seller_id: string; status: string }>(
        `SELECT id, seller_id, status FROM giveaways WHERE id = $1 FOR UPDATE`,
        [giveawayId],
      );
      const giveaway = locked[0];
      if (!giveaway || giveaway.seller_id !== sellerId || giveaway.status !== "open") return null;
      const entries = await query<{ user_id: string }>(`SELECT user_id FROM giveaway_entries WHERE giveaway_id = $1 ORDER BY entered_at ASC`, [giveawayId]);
      const winnerId = pickGiveawayWinner(
        entries.map((entry) => entry.user_id),
        () => randomInt(0, 1_000_000) / 1_000_000,
      );
      if (!winnerId) return null;
      await query(`UPDATE giveaways SET status = 'drawn', winner_id = $2, drawn_at = now() WHERE id = $1`, [giveawayId, winnerId]);
      return winnerId;
    });
  } catch (error) {
    if (isPaymentsNotSetupError(error) || isDbNotSetupError(error)) return null;
    throw error;
  }
}
