import { dbOne, dbQuery, isDbNotSetupError } from "./db";

/**
 * Server subscription + billing (slice 12, spec §16.3, §17.4, §19.3).
 * The revenue model, decided Dec 23 — free 30-day pilot, then $19/month
 * server subscription + 2% per sale, paid by the seller, + Stripe
 * ~2.9% + 30¢ (~3%), about 5% total on a sale. The server owner pays
 * ONLY the $19/month subscription, never the per-sale cut. Members
 * use the site free, and paid perks come later.
 *
 * Stripe TEST MODE ONLY. Nothing here creates a charge, a subscription,
 * or a payout, and nothing here assumes a charge pattern: the
 * dispute / chargeback design (§17.4 — direct vs destination charges,
 * who bears chargeback risk, payout holds) is NOT decided, so the
 * subscription itself is created in the Stripe dashboard (test mode)
 * or a later slice's Checkout/portal flow, and the webhook only
 * records the state Stripe reports. No live payments in the pilot
 * until §17.4 is decided.
 *
 * State machine: pilot → active → past_due → cancelled. A pilot whose
 * 30 days run out without a subscription reads as past_due (the
 * effective status) and the daily billing-expiry cron persists that
 * transition. The storefront and listings are never cut off by this
 * slice — what "past_due" gates is a product decision for Dan, not a
 * silent cutoff here.
 *
 * §25 seam (slice 22 wires emission in; no notifications table, feed,
 * or bell in this slice): every status change goes through the single
 * funnel setBillingStatus below. The event types are
 * `server.billing_status_changed` (any transition),
 * `server.pilot_ended` (pilot expiry → past_due), and
 * `server.subscription_past_due` (Stripe reports past_due).
 */

export const PILOT_DAYS = 30;
/** $19/month server subscription, in cents (decided Dec 23). */
export const SERVER_SUBSCRIPTION_CENTS = 1900;
/** Charsi's per-sale take, in basis points: 2% (decided Dec 23, spec §17.4). */
export const PLATFORM_FEE_BPS = 200;
/** Stripe card-processing estimate, in basis points: ~3% (§19.3). */
export const STRIPE_PROCESSING_BPS_ESTIMATE = 300;
/** eBay's fee for comparison, in basis points: ~13%+ (§19.3). */
export const EBAY_FEE_BPS_REFERENCE = 1300;
/** "dan's server 2" — the test server, grandfathered (spec §17). Slice 11's guild-config owns this constant after it merges; this copy keeps slice 12 standalone on main. */
export const TEST_SERVER_GUILD_ID = "1169678288780804176";

export type BillingStatus = "pilot" | "active" | "past_due" | "cancelled";

export type ServerBilling = {
  guildId: string;
  name: string;
  billingStatus: BillingStatus;
  pilotStartedAt: Date | null;
  stripeSubscriptionId: string | null;
  billingUpdatedAt: Date | null;
};

const BILLING_STATUSES: readonly string[] = ["pilot", "active", "past_due", "cancelled"];

function isBillingStatus(value: unknown): value is BillingStatus {
  return typeof value === "string" && (BILLING_STATUSES as readonly string[]).includes(value);
}

/** Pure: when a pilot that started at `startedAt` ends (30 days later). */
export function pilotEndsAt(startedAt: Date): Date {
  return new Date(startedAt.getTime() + PILOT_DAYS * 86_400_000);
}

/** Pure: whole days left in a pilot, or null when no pilot ever started. Negative means the pilot expired that many days ago. */
export function pilotDaysLeft(startedAt: Date | null, now: Date = new Date()): number | null {
  if (!startedAt) return null;
  return Math.floor((pilotEndsAt(startedAt).getTime() - now.getTime()) / 86_400_000);
}

/**
 * Pure: the billing status that applies right now. A pilot past its
 * 30 days reads as past_due even before the cron persists it, so the
 * UI never shows a live pilot that has already expired. Every other
 * stored status reads as itself.
 */
export function effectiveBillingStatus(
  row: { billingStatus: BillingStatus; pilotStartedAt: Date | null },
  now: Date = new Date(),
): BillingStatus {
  if (row.billingStatus === "pilot" && row.pilotStartedAt && now.getTime() >= pilotEndsAt(row.pilotStartedAt).getTime()) {
    return "past_due";
  }
  return row.billingStatus;
}

/** Pure: whether the server is in good standing — an unexpired pilot or an active subscription. */
export function isBillingCurrent(status: BillingStatus): boolean {
  return status === "pilot" || status === "active";
}

/** Pure: the one-line status label for the UI. */
export function billingStatusLabel(status: BillingStatus, daysLeft: number | null = null): string {
  switch (status) {
    case "pilot":
      return daysLeft == null ? "Free 30-day pilot" : daysLeft > 0 ? `Free pilot — ${daysLeft} day${daysLeft === 1 ? "" : "s"} left` : "Free pilot — ending today";
    case "active":
      return "Subscribed — $19/month";
    case "past_due":
      return "Payment past due";
    case "cancelled":
      return "Subscription cancelled";
  }
}

/**
 * Pure: the fee framing for sellers (§19.3). Stripe processing ~3% +
 * Charsi 2% = ~5% total, vs eBay ~13%+. On a $100 sale that is ~$3.20
 * Stripe + $2.00 Charsi = ~$5.20 total, paid by the seller. The
 * $19/month server subscription is separate — the server owner pays
 * only that, never the per-sale cut. Members use the site free, and
 * paid perks come later.
 */
export function feeFramingLine(): string {
  return "About 5% total per sale — ~3% Stripe processing + 2% Charsi — vs eBay's ~13%+. On a $100 sale that's about $3.20 Stripe + $2.00 Charsi = ~$5.20 total, paid by the seller. The server owner pays only the $19/month subscription; members use the site free, and paid perks come later.";
}

/**
 * Pure: a Stripe subscription status → Charsi billing status. Null
 * means "no transition yet" (incomplete: the subscription exists but
 * payment has not succeeded, so the pilot keeps running; anything
 * unrecognised is ignored rather than guessed).
 */
export function billingStatusForStripeSubscription(stripeStatus: string): BillingStatus | null {
  switch (stripeStatus) {
    case "trialing":
    case "active":
      return "active";
    case "past_due":
    case "unpaid":
      return "past_due";
    case "canceled":
    case "incomplete_expired":
      return "cancelled";
    default:
      return null;
  }
}

type BillingRow = {
  guild_id: string;
  name: string;
  billing_status: string;
  pilot_started_at: Date | null;
  stripe_subscription_id: string | null;
  billing_updated_at: Date | null;
};

function toServerBilling(row: BillingRow): ServerBilling {
  return {
    guildId: row.guild_id,
    name: row.name,
    billingStatus: isBillingStatus(row.billing_status) ? row.billing_status : "pilot",
    pilotStartedAt: row.pilot_started_at,
    stripeSubscriptionId: row.stripe_subscription_id,
    billingUpdatedAt: row.billing_updated_at,
  };
}

/**
 * One server's billing row, or null when the guild is unknown. Reads
 * as a fresh pilot when migration 020 is not applied yet (missing
 * columns) — the site keeps working until Dan pastes the migration
 * into Neon, the same pattern as the scrape store with a missing 011.
 */
export async function getServerBilling(guildId: string): Promise<ServerBilling | null> {
  try {
    const row = await dbOne<BillingRow>(
      `SELECT guild_id, name, billing_status, pilot_started_at, stripe_subscription_id, billing_updated_at
         FROM discord_servers WHERE guild_id = $1`,
      [guildId],
    );
    return row ? toServerBilling(row) : null;
  } catch (error) {
    if (!isDbNotSetupError(error)) throw error;
    try {
      const row = await dbOne<{ guild_id: string; name: string }>(
        `SELECT guild_id, name FROM discord_servers WHERE guild_id = $1`,
        [guildId],
      );
      return row ? { guildId: row.guild_id, name: row.name, billingStatus: "pilot", pilotStartedAt: null, stripeSubscriptionId: null, billingUpdatedAt: null } : null;
    } catch (retryError) {
      if (isDbNotSetupError(retryError)) return null;
      throw retryError;
    }
  }
}

/**
 * THE single funnel for billing-status writes — pilot starts,
 * subscription activations, past-due and cancellations all go through
 * here, so slice 22 can wire one emission point per event type
 * (`server.billing_status_changed`, plus `server.pilot_ended` and
 * `server.subscription_past_due` for the two named transitions).
 * Returns false when migration 020 is not applied yet.
 */
export async function setBillingStatus(
  guildId: string,
  status: BillingStatus,
  opts: { stripeSubscriptionId?: string | null } = {},
): Promise<boolean> {
  try {
    await dbQuery(
      `UPDATE discord_servers
          SET billing_status = $2,
              stripe_subscription_id = COALESCE($3, stripe_subscription_id),
              billing_updated_at = now()
        WHERE guild_id = $1`,
      [guildId, status, opts.stripeSubscriptionId ?? null],
    );
    return true;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/**
 * Start a server's 30-day pilot: stamps pilot_started_at only when it
 * is still null, so a re-run never restarts the clock. Also the funnel
 * for the `server.pilot_started` event (slice 22). Returns false when
 * migration 020 is not applied yet.
 */
export async function startPilot(guildId: string, now: Date = new Date()): Promise<boolean> {
  try {
    await dbQuery(
      `UPDATE discord_servers
          SET billing_status = 'pilot',
              pilot_started_at = COALESCE(pilot_started_at, $2),
              billing_updated_at = now()
        WHERE guild_id = $1`,
      [guildId, now.toISOString()],
    );
    return true;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/**
 * Pilots that have run out: guild ids whose stored status is still
 * 'pilot' but whose 30 days ended before `now`. The billing-expiry
 * cron persists each one to past_due through setBillingStatus.
 */
export async function listExpiredPilots(now: Date = new Date()): Promise<string[]> {
  try {
    const rows = await dbQuery<{ guild_id: string }>(
      `SELECT guild_id FROM discord_servers
        WHERE billing_status = 'pilot'
          AND pilot_started_at IS NOT NULL
          AND pilot_started_at + ($2 || ' days')::interval <= $1
        ORDER BY guild_id`,
      [now.toISOString(), String(PILOT_DAYS)],
    );
    return rows.map((row) => row.guild_id);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}
