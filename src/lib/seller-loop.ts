import { dbOne, dbQuery, dbTx, isDbNotSetupError } from "./db";
import { parseUserGuilds, saveUserGuilds } from "./discord-user-guilds";
import { sendDiscordDM, type DiscordEmbed, type DiscordSendResult } from "./discord";

/**
 * Zero-friction seller notification loop (slice 17, spec §18.2 +
 * §26 group B). Connector + identity layer for the loop; the
 * decision (which buyer action counts as interest) lives in the
 * offers / checkout routes, and the DM send lives in discord.ts.
 *
 * The loop: an unregistered Discord seller's post was ingested by
 * slice 7 into a draft listing (source=discord, origin=auto). A web
 * buyer shows interest — an offer on that draft, or a purchase
 * attempt that cannot complete because the seller has no payout
 * setup. The backend detects the seller never signed in (no `users`
 * row, migration 018), the bot DMs the seller with the buyer/offer
 * details and a one-click Discord sign-up link, and the seller lands
 * directly on the pending transaction. No sign-up wall before the
 * seller sees what the buyer wants; the draft stays a draft until
 * the seller claims it; no sale completes without the seller.
 *
 * Identity (§18.1): one backend user, the Discord id. `users` is the
 * only record of who has signed in — no per-server user records, no
 * duplicate accounts. `linked_identities` on that row is the seam
 * for §22 (a Reddit username / Telegram id links onto the same user
 * later); nothing builds the linking UI now.
 */

export type SellerInterestKind = "offer" | "purchase";

/** §25 event types this slice creates — slice 22 wires emission in. */
export const SELLER_INTEREST_OFFER_EVENT = "seller_interest.offer";
export const SELLER_INTEREST_PURCHASE_EVENT = "seller_interest.purchase_attempt";

export type SellerInterestInput = {
  listingId: string;
  sellerId: string;
  cardLabel: string;
  /** Null for a priceless (Best Offer) listing — the DM reads "Best Offer". */
  priceCents: number | null;
  kind: SellerInterestKind;
  /** Offer id for an offer; `${listingId}:${buyerId}` for a purchase attempt. The dedupe key. */
  refId: string;
  buyerId: string;
  buyerName: string;
  buyerMessage?: string | null;
  /** Absolute URL of the listing page. */
  listingUrl: string;
  /** Absolute sign-up URL: /api/auth/discord?next=<pending transaction>. */
  signupUrl: string;
};

export type SellerInterestResult = {
  sent: boolean;
  reason: "sent" | "already-sent" | "registered" | "unknown-seller" | "not-configured" | "failed";
  error?: string;
};

/**
 * Has this Discord user ever signed into Charsi? A row in `users`
 * (migration 018) means yes. Null means "cannot tell" — the table
 * is not there yet, or the lookup failed — and the caller must treat
 * null as NOT registered-ness proven: never DM on a null. The DM is
 * best-effort and the check never throws, so a database problem can
 * never fail an offer or a checkout — the buyer action still lands,
 * and the seller still sees it when they sign in.
 */
export async function isRegisteredSeller(sellerId: string): Promise<boolean | null> {
  if (!/^[0-9]{5,25}$/.test(sellerId)) return null;
  try {
    const row = await dbOne<{ id: string }>(`SELECT id FROM users WHERE id = $1`, [sellerId]);
    return row !== null;
  } catch {
    return null;
  }
}

/** A listing the loop can trigger on: a draft from a Discord post. The buyer action does not auto-publish it. */
export function isUnclaimedDiscordDraft(listing: { status: string; source: string }): boolean {
  return listing.status === "draft" && listing.source === "discord";
}

/**
 * Pure: the servers a user shares with Charsi — their Discord guild
 * ids intersected with the enlisted servers. The OAuth callback
 * computes this from the `guilds` scope; the DB write keeps only
 * the enlisted ones.
 */
export function sharedGuildIds(userGuildIds: string[], enlistedGuildIds: string[]): string[] {
  const enlisted = new Set(enlistedGuildIds);
  return [...new Set(userGuildIds.filter((id) => /^[0-9]{5,25}$/.test(id) && enlisted.has(id)))];
}

/**
 * Record a Discord sign-in: upsert the single identity row and
 * refresh the shared-server list. Best-effort — sign-in never fails
 * because this write did. A missed write only means the seller
 * still reads as unregistered until their next sign-in, and the
 * loop's DM still points them at the same pending transaction.
 *
 * Slice §35: `guildSnapshot` is the raw /users/@me/guilds list from
 * this sign-in; it is snapshotted into user_discord_guilds (migration
 * 027) so the /servers/join picker can list the servers the user
 * owns or manages. When the caller has no snapshot (older callers),
 * the previous snapshot is left alone.
 *
 * Slice 15 (redesigned, spec §16.3): `referredBy` is the referrer
 * recorded on the account at creation — attribution at sign-up. The
 * first referrer wins: an existing row keeps the referrer it already
 * has, so a returning user is never re-attributed. When migration
 * 030 (users.referred_by) is not applied yet, the write with the
 * column fails and is retried without it — the identity row still
 * lands, only the attribution is missed until 030 is applied.
 *
 * Dec 25: `user.username` is the raw Discord handle (dtab428), stored
 * on users.username (migration 044) so listings and seller profiles
 * can show it next to the display name. Same retry rule as the
 * referrer: when 044 is not applied yet, the write with the column
 * fails and is retried without it — the identity row still lands.
 */
export async function recordSignIn(
  user: { id: string; name: string; avatar: string | null; username?: string | null },
  userGuildIds: string[],
  guildSnapshot?: unknown,
  referredBy?: string | null,
): Promise<void> {
  const write = async (withReferrer: boolean, withUsername: boolean) => {
    const columns = ["id", "name", "avatar_url", "first_seen_at", "last_seen_at"];
    const placeholders = ["$1", "$2", "$3", "now()", "now()"];
    const params: unknown[] = [user.id, user.name, user.avatar];
    const updates = ["name = EXCLUDED.name", "avatar_url = EXCLUDED.avatar_url", "last_seen_at = now()"];
    if (withUsername) {
      columns.push("username");
      placeholders.push(`$${params.length + 1}`);
      params.push(user.username ?? null);
      updates.push("username = EXCLUDED.username");
    }
    if (withReferrer) {
      columns.push("referred_by");
      placeholders.push(`$${params.length + 1}`);
      params.push(referredBy);
      updates.push("referred_by = COALESCE(users.referred_by, EXCLUDED.referred_by)");
    }
    await dbTx(async (query) => {
      await query(
        `INSERT INTO users (${columns.join(", ")})
             VALUES (${placeholders.join(", ")})
             ON CONFLICT (id) DO UPDATE SET ${updates.join(", ")}`,
        params,
      );
      const enlisted = await query<{ guild_id: string }>(`SELECT guild_id FROM discord_servers WHERE enabled`);
      const shared = sharedGuildIds(userGuildIds, enlisted.map((row) => row.guild_id));
      await query(`DELETE FROM user_guilds WHERE user_id = $1`, [user.id]);
      for (const guildId of shared) {
        await query(`INSERT INTO user_guilds (user_id, guild_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [user.id, guildId]);
      }
    });
  };
  try {
    await write(Boolean(referredBy), true);
  } catch {
    // Pre-030 database: the referred_by column is not there yet, or
    // pre-044: the username column is not there yet. Retry without
    // the referrer first, then without the username, so the identity
    // row still lands — sign-in stands without the record either way.
    try {
      await write(false, true);
    } catch {
      try {
        await write(false, false);
      } catch {
        // Sign-in stands without the record; see the doc comment above.
      }
    }
  }
  if (guildSnapshot !== undefined) {
    try {
      await saveUserGuilds(user.id, parseUserGuilds(guildSnapshot));
    } catch {
      // The picker reads empty until the next sign-in; sign-in stands.
    }
  }
}

export type SharedServer = { guildId: string; name: string };

/** Enlisted servers this user shares with Charsi (§26 B4), for the account-page sign-in view. Empty before migration 018. */
export async function listSharedServers(userId: string): Promise<SharedServer[]> {
  try {
    const rows = await dbQuery<{ guild_id: string; name: string }>(
      `SELECT s.guild_id, s.name
         FROM user_guilds ug
         JOIN discord_servers s ON s.guild_id = ug.guild_id
        WHERE ug.user_id = $1 AND s.enabled
        ORDER BY s.name`,
      [userId],
    );
    return rows.map((row) => ({ guildId: row.guild_id, name: row.name }));
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/**
 * Leave a shared server on Charsi (§38.2 — the obvious remove action for
 * a server the user does not own). Deletes only the user's own
 * user_guilds row: the server, its listings, and other members are
 * untouched. Owners use unenlistServer (guild-config) instead. Returns
 * false when the database is not set up.
 */
export async function removeSharedServer(userId: string, guildId: string): Promise<boolean> {
  try {
    await dbQuery(`DELETE FROM user_guilds WHERE user_id = $1 AND guild_id = $2`, [userId, guildId]);
    return true;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/**
 * Pure: is this a safe post-OAuth landing path? Same-origin relative
 * paths only — a leading slash, no protocol-relative `//`, no
 * backslash, no scheme. Anything else falls back to `/?signin=ok`.
 */
export function isSafeNextPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 500) return false;
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return false;
  return true;
}

/** Pure: the landing after OAuth — the validated `next`, or home with the sign-in flag. */
export function landingPath(next: unknown): string {
  return isSafeNextPath(next) ? next : "/?signin=ok";
}

/** Pure: the pending transaction a seller lands on — the listing page, with the offer (or the purchase attempt) named. */
export function pendingTransactionPath(listingId: string, interest: { kind: SellerInterestKind; offerId?: string }): string {
  if (interest.kind === "offer" && interest.offerId) return `/listings/${listingId}?offer=${encodeURIComponent(interest.offerId)}`;
  return `/listings/${listingId}?pending=purchase`;
}

/** Pure: the one-click Discord sign-up link — the authorize route with the pending transaction as `next`. */
export function buildSellerSignupLink(origin: string, nextPath: string): string {
  return `${origin.replace(/\/+$/, "")}/api/auth/discord?next=${encodeURIComponent(nextPath)}`;
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/**
 * Pure: the DM embed for one seller-interest event. The seller sees
 * what the buyer wants before any sign-up wall: the card, the price
 * or offer, the buyer's name, and the offer note when there is one.
 * Nothing beyond what the seller needs to decide — the buyer identity
 * shown here is exactly what the existing offer flow already shows
 * the seller, and no buyer contact detail is included.
 */
export function buildSellerInterestEmbed(input: SellerInterestInput): DiscordEmbed {
  const offer = input.kind === "offer";
  const title = offer ? "Someone made an offer on your card" : "Someone tried to buy your card";
  const price = input.priceCents === null ? "Best Offer" : dollars(input.priceCents);
  const lines = [
    `[${input.cardLabel}](${input.listingUrl}) — ${offer ? `offer ${price}` : `asking ${price}`}`,
    `Buyer: ${input.buyerName}`,
  ];
  if (offer && input.buyerMessage) lines.push(`Their note: “${input.buyerMessage.slice(0, 300)}”`);
  if (!offer) {
    lines.push("They couldn't pay yet — you haven't set up payouts on Charsi.");
  }
  lines.push(`[Sign in with Discord to reply](${input.signupUrl}) — you'll land right on this listing, no searching.`);
  if (offer) {
    lines.push("Publish the draft first, then accept or decline the offer. Nothing is sold until you say so.");
  } else {
    lines.push("Sign in, publish the draft if it's still one, and finish payout setup from your account page so they can pay.");
  }
  return {
    title,
    description: lines.join("\n"),
    color: 0xd4a574,
    footer: { text: "You're getting this because you posted this card for sale on Discord and someone wants it on Charsi." },
  };
}

/**
 * Claim one seller-interest DM (dedupe): insert the ping row, first
 * caller wins. True when this call claimed it. Before migration 018
 * there is no table — the claim trivially succeeds and the send
 * happens once per call, which is all the pre-migration code paths
 * ever do.
 */
async function claimSellerPing(input: SellerInterestInput): Promise<boolean> {
  try {
    const row = await dbOne<{ ref_id: string }>(
      `INSERT INTO seller_pings (kind, ref_id, listing_id, seller_id, buyer_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (kind, ref_id) DO NOTHING
       RETURNING ref_id`,
      [input.kind, input.refId, input.listingId, input.sellerId, input.buyerId],
    );
    return row !== null;
  } catch (error) {
    if (isDbNotSetupError(error)) return true;
    return false;
  }
}

/** Release a claimed ping row (a failed DM is logged, not recorded — a later attempt can retry). Best-effort. */
async function releaseSellerPing(input: SellerInterestInput): Promise<void> {
  try {
    await dbQuery(`DELETE FROM seller_pings WHERE kind = $1 AND ref_id = $2`, [input.kind, input.refId]);
  } catch {
    // The row stays claimed; the next distinct interest still pings.
  }
}

export type SellerLoopDeps = {
  isRegistered?: (sellerId: string) => Promise<boolean | null>;
  claimPing?: (input: SellerInterestInput) => Promise<boolean>;
  releasePing?: (input: SellerInterestInput) => Promise<void>;
  send?: (userId: string, embeds: DiscordEmbed[]) => Promise<DiscordSendResult>;
};

/**
 * THE funnel for seller-interest DMs — the single place per event
 * type that sends one (§25 emit-as-you-go). The offers route calls
 * it with kind 'offer'; the checkout route with kind 'purchase'.
 *
 * Order: registration first (a registered seller is never DM'd —
 * they already see the offer on the site), then the dedupe claim
 * (one DM per offer / per listing+buyer purchase attempt), then the
 * send. The DM goes only to the listing's own seller id, never to
 * another seller. It never throws: a failed send is a result the
 * caller logs, and the buyer action already landed either way.
 *
 * §25 seam (slice 22): this is where a seller-interest event is
 * created — event types `seller_interest.offer` and
 * `seller_interest.purchase_attempt` (constants above). Slice 22
 * adds a notifications-row write here, next to the DM send. No
 * notifications table exists yet; do not build one here.
 */
export async function notifySellerOfInterest(input: SellerInterestInput, deps: SellerLoopDeps = {}): Promise<SellerInterestResult> {
  const isRegistered = deps.isRegistered ?? isRegisteredSeller;
  const claimPing = deps.claimPing ?? claimSellerPing;
  const releasePing = deps.releasePing ?? releaseSellerPing;
  const send = deps.send ?? ((userId: string, embeds: DiscordEmbed[]) => sendDiscordDM(userId, embeds));
  const registered = await isRegistered(input.sellerId);
  if (registered !== false) return { sent: false, reason: registered === true ? "registered" : "unknown-seller" };
  const claimed = await claimPing(input);
  if (!claimed) return { sent: false, reason: "already-sent" };
  const result = await send(input.sellerId, [buildSellerInterestEmbed(input)]);
  if (!result.configured) {
    await releasePing(input);
    return { sent: false, reason: "not-configured", error: "Discord bot is not configured." };
  }
  if (!result.ok) {
    await releasePing(input);
    return { sent: false, reason: "failed", error: result.error };
  }
  return { sent: true, reason: "sent" };
}
