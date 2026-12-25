/**
 * Delivery monitoring + proactive late-order flagging (Dec 25, 2026,
 * Dan on a voice call): if an order runs past its delivery estimate —
 * even a couple of days late counts as too late — the system flags it
 * for investigation instead of waiting for a complaint. The bot is
 * the one that flags: it DMs Dan and messages the buyer and seller
 * ("hey, check on this order").
 *
 * How lateness is decided: the carrier's estimated delivery date
 * when the carrier API gives one; otherwise days since the order
 * shipped. A flag is honest about which one it used
 * (estimate_source). Nothing here invents an ETA.
 *
 * The admin panel does not own this data — it only displays it. The
 * consumable is getAtRiskOrders() below (open flags, newest first),
 * and getDeliveryWatchHealth() for the panel's cron-health list.
 * The panel agent imports both from here; this module never imports
 * the panel (the panel is a separate, unmerged branch).
 *
 * Notifications: DMs go through sendDiscordDM, which never throws —
 * a failed DM is recorded (notified_* stays null) and retried next
 * run. Dan's DM target is ADMIN_DISCORD_USER_ID, the same env var
 * the admin panel gates on. Whether the bot token currently in
 * Vercel is valid is under re-verification elsewhere (Dec 25 ~00:55am
 * — Dan disputes the "stale token" read of the 401); this module
 * treats a failed DM as a failed DM, not as a diagnosis.
 */

import { getTrackingStatus, type TrackingStatus } from "./carriers";
import { sendDiscordDM, type DiscordEmbed } from "./discord";

/** Days past the estimate before an order counts as late — "a couple of days late is definitely too much". */
export const LATE_GRACE_DAYS = 2;

/** No carrier ETA at all: shipped this long ago with no delivery still counts as late. */
export const SHIP_DATE_LATE_DAYS = 10;

/** Most shipped orders the watch looks at in one run — one bad order never fails the run. */
export const DELIVERY_WATCH_BATCH = 50;

export type EstimateSource = "carrier" | "ship-date" | "unknown";

export type ShippedOrderInput = {
  orderId: string;
  cardName: string;
  status: string;
  buyerId: string;
  buyerName: string | null;
  sellerId: string;
  sellerName: string;
  carrier: string | null;
  trackingNumber: string | null;
  /** When the seller marked it shipped (migration 036); null for older orders. */
  shippedAt: string | null;
  /** Fallback ship-time proxy when shipped_at is null (orders.updated_at). */
  updatedAt: string | null;
  createdAt: string | null;
  priceCents: number;
};

export type LateAssessment = {
  late: boolean;
  daysLate: number;
  estimatedDelivery: string | null;
  estimateSource: EstimateSource;
  reason: string;
};

/** Pure: whole days between two dates (YYYY-MM-DD or ISO), never negative. */
export function wholeDaysBetween(from: string, to: string): number {
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  return Math.max(0, Math.floor((end - start) / 86_400_000));
}

function dateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/**
 * Pure: is this shipped order late? Against the carrier ETA when
 * there is one (late = today is more than LATE_GRACE_DAYS past it);
 * otherwise against the ship date (late = shipped more than
 * SHIP_DATE_LATE_DAYS ago and still not delivered). A delivered
 * order is never late. `now` is injectable for tests.
 */
export function assessLateness(order: ShippedOrderInput, tracking: TrackingStatus, now = new Date()): LateAssessment {
  if (order.status === "delivered" || tracking.status === "delivered") {
    return { late: false, daysLate: 0, estimatedDelivery: tracking.estimatedDelivery, estimateSource: tracking.estimatedDelivery ? "carrier" : "unknown", reason: "" };
  }
  const today = dateOnly(now);
  if (tracking.estimatedDelivery) {
    const daysLate = wholeDaysBetween(tracking.estimatedDelivery, today) - LATE_GRACE_DAYS;
    if (daysLate > 0) {
      return {
        late: true,
        daysLate,
        estimatedDelivery: tracking.estimatedDelivery,
        estimateSource: "carrier",
        reason: `Past its ${tracking.estimatedDelivery} delivery estimate by ${daysLate} day${daysLate === 1 ? "" : "s"} (tracking: ${tracking.status}).`,
      };
    }
    return { late: false, daysLate: 0, estimatedDelivery: tracking.estimatedDelivery, estimateSource: "carrier", reason: "" };
  }
  const shippedOn = order.shippedAt ?? order.updatedAt ?? order.createdAt;
  if (!shippedOn) return { late: false, daysLate: 0, estimatedDelivery: null, estimateSource: "unknown", reason: "" };
  const daysSinceShip = wholeDaysBetween(shippedOn.slice(0, 10), today);
  const daysLate = daysSinceShip - SHIP_DATE_LATE_DAYS;
  if (daysLate > 0) {
    return {
      late: true,
      daysLate,
      estimatedDelivery: null,
      estimateSource: "ship-date",
      reason: `Shipped ${daysSinceShip} days ago (${shippedOn.slice(0, 10)}) with no carrier delivery estimate and still not delivered.`,
    };
  }
  return { late: false, daysLate: 0, estimatedDelivery: null, estimateSource: "ship-date", reason: "" };
}

/** Pure: the DM embed for a late order — same text for Dan, buyer and seller, with the role in the title. */
export function buildLateOrderEmbed(input: { role: "admin" | "buyer" | "seller"; order: ShippedOrderInput; assessment: LateAssessment; origin: string }): DiscordEmbed {
  const { role, order, assessment, origin } = input;
  const title =
    role === "admin"
      ? `Late order flagged: ${order.cardName}`
      : role === "buyer"
        ? `Heads up: your order of ${order.cardName} looks late`
        : `Heads up: your sale of ${order.cardName} looks late`;
  const lines = [
    `Order ${order.orderId} · ${order.cardName}`,
    assessment.reason,
    order.trackingNumber
      ? `Tracking: ${order.carrier ?? "carrier not recorded"} ${order.trackingNumber}`
      : "No tracking number recorded for this order.",
    `See it on Charsi: ${origin}/account/orders/${order.orderId}`,
  ];
  if (role === "admin") {
    lines.push("This is a proactive flag from the delivery watch — nobody complained yet. Open the order and check the tracking.");
  } else {
    lines.push("Check the tracking — if it looks stuck, open a support ticket from the order page and Charsi will help.");
  }
  return {
    title,
    description: lines.join("\n"),
    color: 0xd4a574,
    footer: { text: "Charsi delivery watch — you get this because an order looks late, not because anyone complained." },
  };
}

export type DeliveryFlag = {
  orderId: string;
  estimatedDelivery: string | null;
  estimateSource: EstimateSource;
  lastTrackingStatus: string | null;
  daysLate: number;
  reason: string;
  flaggedAt: string;
  notifiedAdminAt: string | null;
  notifiedBuyerAt: string | null;
  notifiedSellerAt: string | null;
  resolvedAt: string | null;
};

export type AtRiskOrderRow = {
  orderId: string;
  cardName: string;
  buyerName: string | null;
  sellerName: string | null;
  priceCents: number;
  carrier: string | null;
  trackingNumber: string | null;
  status: string;
  estimatedDelivery: string | null;
  estimateSource: EstimateSource;
  lastTrackingStatus: string | null;
  daysLate: number;
  reason: string;
  flaggedAt: string;
  notifiedAdmin: boolean;
  notifiedBuyer: boolean;
  notifiedSeller: boolean;
};

export type DeliveryFlagStore = {
  /** False when migration 036 is not applied (flags table missing) — the watch reports it instead of flagging blind. */
  migrationApplied: () => Promise<boolean>;
  listShippedOrders: (limit: number) => Promise<ShippedOrderInput[]>;
  listOpenFlags: (limit: number) => Promise<DeliveryFlag[]>;
  getFlag: (orderId: string) => Promise<DeliveryFlag | null>;
  upsertFlag: (flag: Omit<DeliveryFlag, "flaggedAt" | "notifiedAdminAt" | "notifiedBuyerAt" | "notifiedSellerAt" | "resolvedAt">) => Promise<DeliveryFlag>;
  markNotified: (orderId: string, party: "admin" | "buyer" | "seller") => Promise<void>;
  resolveFlag: (orderId: string) => Promise<void>;
  /** Open flags joined with their orders, for the admin panel. */
  listAtRisk: (limit: number) => Promise<AtRiskOrderRow[]>;
};

export function adminDiscordUserId(): string | null {
  const id = process.env.ADMIN_DISCORD_USER_ID?.trim() ?? "";
  return /^[0-9]{5,25}$/.test(id) ? id : null;
}

export type DeliveryWatchResult = {
  checked: number;
  flagged: number;
  resolved: number;
  notifiedAdmin: number;
  notifiedBuyer: number;
  notifiedSeller: number;
  failed: number;
  migrationApplied: boolean;
};

/**
 * One delivery-watch run. For every shipped order: look up tracking,
 * assess lateness, flag when late, DM Dan + buyer + seller once per
 * flag, and resolve flags whose orders have since been delivered. A
 * failed lookup or DM fails that order only — never the run. The
 * store is injected so tests run it against memory, no DB.
 */
export async function runDeliveryWatch(
  store: DeliveryFlagStore,
  deps: {
    origin: string;
    notify?: (userId: string, embed: DiscordEmbed) => Promise<boolean>;
    lookupTracking?: (carrier: string | null, trackingNumber: string | null) => Promise<TrackingStatus>;
    now?: Date;
  },
): Promise<DeliveryWatchResult> {
  const now = deps.now ?? new Date();
  const notify = deps.notify ?? (async (userId: string, embed: DiscordEmbed) => (await sendDiscordDM(userId, [embed])).ok);
  const lookupTracking = deps.lookupTracking ?? getTrackingStatus;
  const result: DeliveryWatchResult = { checked: 0, flagged: 0, resolved: 0, notifiedAdmin: 0, notifiedBuyer: 0, notifiedSeller: 0, failed: 0, migrationApplied: true };
  try {
    if (!(await store.migrationApplied())) {
      // Migration 036 not applied: nothing to check, and the cron
      // reports it instead of flagging blind.
      result.migrationApplied = false;
      return result;
    }
  } catch {
    result.migrationApplied = false;
    return result;
  }
  let shipped: ShippedOrderInput[];
  try {
    shipped = await store.listShippedOrders(DELIVERY_WATCH_BATCH);
  } catch {
    result.failed += 1;
    return result;
  }
  const adminId = adminDiscordUserId();
  for (const order of shipped) {
    result.checked += 1;
    try {
      const tracking = await lookupTracking(order.carrier, order.trackingNumber);
      const assessment = assessLateness(order, tracking, now);
      if (!assessment.late) {
        if (order.status === "delivered" || tracking.status === "delivered") {
          await store.resolveFlag(order.orderId).catch(() => undefined);
          result.resolved += 1;
        }
        continue;
      }
      const flag = await store.upsertFlag({
        orderId: order.orderId,
        estimatedDelivery: assessment.estimatedDelivery,
        estimateSource: assessment.estimateSource,
        lastTrackingStatus: tracking.status,
        daysLate: assessment.daysLate,
        reason: assessment.reason,
      });
      result.flagged += 1;
      const parties: Array<{ party: "admin" | "buyer" | "seller"; userId: string | null; already: string | null }> = [
        { party: "admin", userId: adminId, already: flag.notifiedAdminAt },
        { party: "buyer", userId: order.buyerId, already: flag.notifiedBuyerAt },
        { party: "seller", userId: order.sellerId, already: flag.notifiedSellerAt },
      ];
      for (const { party, userId, already } of parties) {
        if (!userId || already) continue;
        const embed = buildLateOrderEmbed({ role: party, order, assessment, origin: deps.origin });
        const sent = await notify(userId, embed).catch(() => false);
        if (sent) {
          await store.markNotified(order.orderId, party).catch(() => undefined);
          if (party === "admin") result.notifiedAdmin += 1;
          if (party === "buyer") result.notifiedBuyer += 1;
          if (party === "seller") result.notifiedSeller += 1;
        }
      }
    } catch {
      result.failed += 1;
    }
  }
  // Resolve flags whose orders left "shipped" some other way (delivered
  // without a fresh tracking hit, refunded, cancelled) — the flag is
  // stale once the order is no longer in transit.
  try {
    const open = await store.listOpenFlags(DELIVERY_WATCH_BATCH);
    const shippedIds = new Set(shipped.map((order) => order.orderId));
    for (const flag of open) {
      if (!shippedIds.has(flag.orderId)) {
        await store.resolveFlag(flag.orderId).catch(() => undefined);
        result.resolved += 1;
      }
    }
  } catch {
    // Flags table unreadable — the per-order loop already reported it.
  }
  return result;
}

// ---------------------------------------------------------------------------
// Database store + admin-panel loaders (migration 036)
// ---------------------------------------------------------------------------

import { getCatalog } from "./catalog";
import { dbOne, dbQuery, isDbNotSetupError } from "./db";

type FlagDbRow = {
  order_id: string;
  estimated_delivery: string | null;
  estimate_source: string;
  last_tracking_status: string | null;
  days_late: number;
  reason: string;
  flagged_at: Date | string;
  notified_admin_at: Date | string | null;
  notified_buyer_at: Date | string | null;
  notified_seller_at: Date | string | null;
  resolved_at: Date | string | null;
};

function toIso(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function toFlag(row: FlagDbRow): DeliveryFlag {
  return {
    orderId: row.order_id,
    estimatedDelivery: row.estimated_delivery,
    estimateSource: row.estimate_source === "carrier" || row.estimate_source === "ship-date" ? row.estimate_source : "unknown",
    lastTrackingStatus: row.last_tracking_status,
    daysLate: row.days_late,
    reason: row.reason,
    flaggedAt: toIso(row.flagged_at) ?? "",
    notifiedAdminAt: toIso(row.notified_admin_at),
    notifiedBuyerAt: toIso(row.notified_buyer_at),
    notifiedSellerAt: toIso(row.notified_seller_at),
    resolvedAt: toIso(row.resolved_at),
  };
}

const FLAG_COLS = [
  "order_id",
  "estimated_delivery",
  "estimate_source",
  "last_tracking_status",
  "days_late",
  "reason",
  "flagged_at",
  "notified_admin_at",
  "notified_buyer_at",
  "notified_seller_at",
  "resolved_at",
].join(", ");

type ShippedOrderDbRow = {
  order_id: string;
  buyer_id: string;
  buyer_name: string | null;
  seller_id: string;
  seller_name: string;
  card_id: string;
  final_cents: number;
  shipping_carrier: string | null;
  shipping_tracking: string | null;
  shipped_at: Date | string | null;
  updated_at: Date | string;
  created_at: Date | string;
};

function cardNameFor(cardId: string): string {
  try {
    return getCatalog().cards.find((entry) => entry.id === cardId)?.name ?? cardId;
  } catch {
    return cardId;
  }
}

/** The database-backed flag store. Every method degrades (empty / null / false) when migration 036 is not applied yet. */
export const defaultDeliveryFlagStore: DeliveryFlagStore = {
  async migrationApplied() {
    try {
      await dbOne<{ one: number }>(`SELECT 1 AS one FROM order_delivery_flags LIMIT 1`);
      return true;
    } catch (error) {
      if (isDbNotSetupError(error)) return false;
      throw error;
    }
  },

  async listShippedOrders(limit) {
    try {
      const rows = await dbQuery<ShippedOrderDbRow>(
        `SELECT o.id AS order_id, o.buyer_id, o.buyer_name, o.seller_id, l.seller_name,
                l.card_id, o.final_cents, o.shipping_carrier, o.shipping_tracking,
                o.shipped_at, o.updated_at, o.created_at
           FROM orders o JOIN listings l ON l.id = o.listing_id
          WHERE o.status = 'shipped'
          ORDER BY o.shipped_at ASC NULLS LAST, o.created_at ASC
          LIMIT $1`,
        [Math.max(1, Math.min(200, Math.floor(limit) || DELIVERY_WATCH_BATCH))],
      );
      return rows.map((row) => ({
        orderId: row.order_id,
        cardName: cardNameFor(row.card_id),
        status: "shipped",
        buyerId: row.buyer_id,
        buyerName: row.buyer_name,
        sellerId: row.seller_id,
        sellerName: row.seller_name,
        carrier: row.shipping_carrier,
        trackingNumber: row.shipping_tracking,
        shippedAt: toIso(row.shipped_at),
        updatedAt: toIso(row.updated_at),
        createdAt: toIso(row.created_at),
        priceCents: row.final_cents,
      }));
    } catch (error) {
      if (isDbNotSetupError(error)) return [];
      throw error;
    }
  },

  async listOpenFlags(limit) {
    try {
      const rows = await dbQuery<FlagDbRow>(
        `SELECT ${FLAG_COLS} FROM order_delivery_flags WHERE resolved_at IS NULL ORDER BY flagged_at DESC LIMIT $1`,
        [Math.max(1, Math.min(200, Math.floor(limit) || DELIVERY_WATCH_BATCH))],
      );
      return rows.map(toFlag);
    } catch (error) {
      if (isDbNotSetupError(error)) return [];
      throw error;
    }
  },

  async getFlag(orderId) {
    try {
      const row = await dbOne<FlagDbRow>(`SELECT ${FLAG_COLS} FROM order_delivery_flags WHERE order_id = $1`, [orderId]);
      return row ? toFlag(row) : null;
    } catch (error) {
      if (isDbNotSetupError(error)) return null;
      throw error;
    }
  },

  async upsertFlag(flag) {
    const row = await dbOne<FlagDbRow>(
      `INSERT INTO order_delivery_flags (order_id, estimated_delivery, estimate_source, last_tracking_status, days_late, reason)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (order_id) DO UPDATE
          SET estimated_delivery = EXCLUDED.estimated_delivery,
              estimate_source = EXCLUDED.estimate_source,
              last_tracking_status = EXCLUDED.last_tracking_status,
              days_late = EXCLUDED.days_late,
              reason = EXCLUDED.reason,
              flagged_at = CASE WHEN order_delivery_flags.resolved_at IS NULL THEN order_delivery_flags.flagged_at ELSE now() END,
              notified_admin_at = CASE WHEN order_delivery_flags.resolved_at IS NULL THEN order_delivery_flags.notified_admin_at ELSE NULL END,
              notified_buyer_at = CASE WHEN order_delivery_flags.resolved_at IS NULL THEN order_delivery_flags.notified_buyer_at ELSE NULL END,
              notified_seller_at = CASE WHEN order_delivery_flags.resolved_at IS NULL THEN order_delivery_flags.notified_seller_at ELSE NULL END,
              resolved_at = NULL,
              updated_at = now()
       RETURNING ${FLAG_COLS}`,
      [flag.orderId, flag.estimatedDelivery, flag.estimateSource, flag.lastTrackingStatus, flag.daysLate, flag.reason],
    );
    if (!row) throw new Error("Delivery flag was not saved.");
    return toFlag(row);
  },

  async markNotified(orderId, party) {
    const column = party === "admin" ? "notified_admin_at" : party === "buyer" ? "notified_buyer_at" : "notified_seller_at";
    try {
      await dbQuery(`UPDATE order_delivery_flags SET ${column} = now(), updated_at = now() WHERE order_id = $1`, [orderId]);
    } catch (error) {
      if (isDbNotSetupError(error)) return;
      throw error;
    }
  },

  async resolveFlag(orderId) {
    try {
      await dbQuery(`UPDATE order_delivery_flags SET resolved_at = now(), updated_at = now() WHERE order_id = $1 AND resolved_at IS NULL`, [orderId]);
    } catch (error) {
      if (isDbNotSetupError(error)) return;
      throw error;
    }
  },

  async listAtRisk(limit) {
    try {
      const rows = await dbQuery<FlagDbRow & { card_id: string; buyer_name: string | null; seller_name: string; final_cents: number; shipping_carrier: string | null; shipping_tracking: string | null; status: string }>(
        `SELECT f.${FLAG_COLS.replaceAll(", ", ", f.")}, l.card_id, o.buyer_name, l.seller_name,
                o.final_cents, o.shipping_carrier, o.shipping_tracking, o.status
           FROM order_delivery_flags f
           JOIN orders o ON o.id = f.order_id
           JOIN listings l ON l.id = o.listing_id
          WHERE f.resolved_at IS NULL
          ORDER BY f.flagged_at DESC
          LIMIT $1`,
        [Math.max(1, Math.min(200, Math.floor(limit) || 50))],
      );
      return rows.map((row) => ({
        orderId: row.order_id,
        cardName: cardNameFor(row.card_id),
        buyerName: row.buyer_name,
        sellerName: row.seller_name,
        priceCents: row.final_cents,
        carrier: row.shipping_carrier,
        trackingNumber: row.shipping_tracking,
        status: row.status,
        estimatedDelivery: row.estimated_delivery,
        estimateSource: row.estimate_source === "carrier" || row.estimate_source === "ship-date" ? row.estimate_source : "unknown",
        lastTrackingStatus: row.last_tracking_status,
        daysLate: row.days_late,
        reason: row.reason,
        flaggedAt: toIso(row.flagged_at) ?? "",
        notifiedAdmin: row.notified_admin_at !== null,
        notifiedBuyer: row.notified_buyer_at !== null,
        notifiedSeller: row.notified_seller_at !== null,
      }));
    } catch (error) {
      if (isDbNotSetupError(error)) return [];
      throw error;
    }
  },
};

/**
 * Open at-risk orders for the admin panel (spec §37): the panel
 * imports this, it never queries order_delivery_flags itself. Empty
 * when migration 036 is not applied yet — the panel says "not
 * tracked yet" instead of pretending.
 */
export async function getAtRiskOrders(limit = 50): Promise<AtRiskOrderRow[]> {
  return defaultDeliveryFlagStore.listAtRisk(limit);
}

/** Delivery-watch health for the admin panel's cron-health list: last flag + open count. */
export async function getDeliveryWatchHealth(): Promise<{ lastFlaggedAt: string | null; openFlags: number }> {
  try {
    const row = await dbOne<{ last: Date | string | null; open: string }>(
      `SELECT MAX(flagged_at) AS last, COUNT(*) FILTER (WHERE resolved_at IS NULL)::text AS open FROM order_delivery_flags`,
    );
    return { lastFlaggedAt: toIso(row?.last ?? null), openFlags: Number(row?.open ?? 0) };
  } catch (error) {
    if (isDbNotSetupError(error)) return { lastFlaggedAt: null, openFlags: 0 };
    throw error;
  }
}
