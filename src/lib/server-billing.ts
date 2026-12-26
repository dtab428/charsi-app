import { dbOne, dbQuery, isDbNotSetupError } from "./db";

/**
 * Server subscription + billing (slice 12, spec §16.3, §17.3, §19.3).
 * The revenue model, decided Dec 23 (superseding Dec 22's 1%) — free
 * 30-day pilot, then $19/month server subscription + 2% per sale
 * through Charsi, paid by the seller, plus Stripe ~2.9% + 30¢ (~5%
 * total); the server owner pays only the $19/month.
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
 * State machine: pilot → active → past_due → cancelled, plus the
 * cancel path (migration 039): active → canceling → cancelled. A
 * cancel is cancel-at-period-end — the storefront stays live until
 * the end of the current paid period, then it goes inactive; the
 * $19/month never bills again after that. The daily billing-expiry
 * cron persists the canceling → cancelled transition once cancel_at
 * passes. A pilot whose 30 days run out without a subscription reads
 * as past_due (the effective status) and the daily billing-expiry cron
 * persists that transition. The storefront and listings are never cut
 * off by this slice — what "past_due" gates is a product decision for
 * Dan, not a silent cutoff here. Removing a server (unenlist) is the
 * separate, immediate path — it ends the plan at once.
 *
 * §25 seam (slice 22 wires emission in; no notifications table, feed,
 * or bell in this slice): every status change goes through the single
 * funnel setBillingStatus below. The event types are
 * `server.billing_status_changed` (any transition),
 * `server.pilot_ended` (pilot expiry → past_due), and
 * `server.subscription_past_due` (Stripe reports past_due).
 */

export const PILOT_DAYS = 30;
/** $19/month server subscription, in cents (decided Dec 22). */
export const SERVER_SUBSCRIPTION_CENTS = 1900;
/** Charsi's per-sale take, in basis points: 2% (decided Dec 23). */
export const PLATFORM_FEE_BPS = 200;
/** Stripe card-processing estimate, in basis points: ~3% (§19.3). */
export const STRIPE_PROCESSING_BPS_ESTIMATE = 300;
/** eBay's fee for comparison, in basis points: ~13%+ (§19.3). */
export const EBAY_FEE_BPS_REFERENCE = 1300;
/** "dan's server 2" — the test server, grandfathered (spec §17). Slice 11's guild-config owns this constant after it merges; this copy keeps slice 12 standalone on main. */
export const TEST_SERVER_GUILD_ID = "1169678288780804176";

export type BillingStatus = "pilot" | "active" | "past_due" | "canceling" | "cancelled";

export type ServerBilling = {
  guildId: string;
  name: string;
  billingStatus: BillingStatus;
  pilotStartedAt: Date | null;
  stripeSubscriptionId: string | null;
  billingUpdatedAt: Date | null;
  /** True while a cancel-at-period-end is pending (migration 039). */
  cancelAtPeriodEnd: boolean;
  /** When paid access ends for a canceling plan; null when unknown (migration 039). */
  cancelAt: Date | null;
  /** End of the current paid period, when Stripe reported one (migration 039). */
  currentPeriodEnd: Date | null;
  /**
   * When the owner registered the plan for after the pilot on an
   * environment with no Stripe keys yet (migration 039, pre-launch
   * production): the plan is registered, no live payment moves until
   * live keys exist. Null when never registered / unknown.
   */
  subscriptionRequestedAt: Date | null;
};

const BILLING_STATUSES: readonly string[] = ["pilot", "active", "past_due", "canceling", "cancelled"];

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
 * UI never shows a live pilot that has already expired. A canceling
 * plan past its cancel_at reads as cancelled the same way. Every
 * other stored status reads as itself.
 */
export function effectiveBillingStatus(
  row: { billingStatus: BillingStatus; pilotStartedAt: Date | null; cancelAt?: Date | null },
  now: Date = new Date(),
): BillingStatus {
  if (row.billingStatus === "pilot" && row.pilotStartedAt && now.getTime() >= pilotEndsAt(row.pilotStartedAt).getTime()) {
    return "past_due";
  }
  if (row.billingStatus === "canceling" && row.cancelAt && now.getTime() >= row.cancelAt.getTime()) {
    return "cancelled";
  }
  return row.billingStatus;
}

/** Pure: whether the server is in good standing — an unexpired pilot, an active subscription, or a canceling one (paid through period end). */
export function isBillingCurrent(status: BillingStatus): boolean {
  return status === "pilot" || status === "active" || status === "canceling";
}

/** Pure: the one-line status label for the UI. */
export function billingStatusLabel(status: BillingStatus, daysLeft: number | null = null, cancelAt: Date | null = null): string {
  switch (status) {
    case "pilot":
      return daysLeft == null ? "Free 30-day pilot" : daysLeft > 0 ? `Free pilot — ${daysLeft} day${daysLeft === 1 ? "" : "s"} left` : "Free pilot — ending today";
    case "active":
      return "Subscribed — $19/month";
    case "canceling":
      return cancelAt
        ? `Cancelling — access until ${cancelAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}`
        : "Cancelling at the end of the current paid period";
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

export type StripeSubscriptionState = {
  status: BillingStatus;
  /** Stripe was told to cancel at period end. */
  cancelAtPeriodEnd: boolean;
  /** When paid access ends (Stripe's cancel_at / current_period_end). */
  cancelAt: Date | null;
  /** End of the current paid period. */
  currentPeriodEnd: Date | null;
};

function unixToDate(value: number | null | undefined): Date | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? new Date(value * 1000) : null;
}

/**
 * Pure: a Stripe subscription object → the Charsi billing state to
 * record (migration 039). An active subscription with
 * cancel_at_period_end set is "canceling", not "active" — the owner
 * cancelled, the paid period just hasn't ended yet. A canceled
 * subscription is "cancelled" and clears the cancel flags. Null means
 * "no transition yet" (incomplete, or an unrecognised status — never
 * guessed). The webhook's recordSubscriptionBilling uses this; the
 * string-only billingStatusForStripeSubscription above stays for
 * callers that only have a status string.
 */
export function billingStateForStripeSubscription(subscription: {
  status: string;
  cancel_at_period_end?: boolean | null;
  cancel_at?: number | null;
  current_period_end?: number | null;
}): StripeSubscriptionState | null {
  const status = billingStatusForStripeSubscription(subscription.status);
  if (!status) return null;
  if (status === "cancelled") {
    return { status, cancelAtPeriodEnd: false, cancelAt: null, currentPeriodEnd: null };
  }
  const cancelAtPeriodEnd = subscription.cancel_at_period_end === true;
  const currentPeriodEnd = unixToDate(subscription.current_period_end);
  const cancelAt = unixToDate(subscription.cancel_at) ?? currentPeriodEnd;
  if (cancelAtPeriodEnd && (status === "active" || status === "past_due")) {
    return { status: "canceling", cancelAtPeriodEnd, cancelAt, currentPeriodEnd };
  }
  return { status, cancelAtPeriodEnd, cancelAt, currentPeriodEnd };
}

type BillingRow = {
  guild_id: string;
  name: string;
  billing_status: string;
  pilot_started_at: Date | null;
  stripe_subscription_id: string | null;
  billing_updated_at: Date | null;
};

type BillingExtrasRow = {
  cancel_at_period_end: boolean | null;
  cancel_at: Date | null;
  current_period_end: Date | null;
  subscription_requested_at: Date | null;
};

function toServerBilling(row: BillingRow): ServerBilling {
  return {
    guildId: row.guild_id,
    name: row.name,
    billingStatus: isBillingStatus(row.billing_status) ? row.billing_status : "pilot",
    pilotStartedAt: row.pilot_started_at,
    stripeSubscriptionId: row.stripe_subscription_id,
    billingUpdatedAt: row.billing_updated_at,
    cancelAtPeriodEnd: false,
    cancelAt: null,
    currentPeriodEnd: null,
    subscriptionRequestedAt: null,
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
    if (!row) return null;
    const billing = toServerBilling(row);
    // Migration 039 cancel + registration columns: read best-effort
    // in a second query so a pre-039 database still returns the
    // billing row — folding them into the SELECT above would 42703
    // the whole read.
    try {
      const cancel = await dbOne<BillingExtrasRow>(
        `SELECT cancel_at_period_end, cancel_at, current_period_end, subscription_requested_at FROM discord_servers WHERE guild_id = $1`,
        [guildId],
      );
      if (cancel) {
        billing.cancelAtPeriodEnd = cancel.cancel_at_period_end === true;
        billing.cancelAt = cancel.cancel_at;
        billing.currentPeriodEnd = cancel.current_period_end;
        billing.subscriptionRequestedAt = cancel.subscription_requested_at;
      }
    } catch (cancelError) {
      if (!isDbNotSetupError(cancelError)) throw cancelError;
    }
    return billing;
  } catch (error) {
    if (!isDbNotSetupError(error)) throw error;
    try {
      const row = await dbOne<{ guild_id: string; name: string }>(
        `SELECT guild_id, name FROM discord_servers WHERE guild_id = $1`,
        [guildId],
      );
      return row ? { guildId: row.guild_id, name: row.name, billingStatus: "pilot", pilotStartedAt: null, stripeSubscriptionId: null, billingUpdatedAt: null, cancelAtPeriodEnd: false, cancelAt: null, currentPeriodEnd: null, subscriptionRequestedAt: null } : null;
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
  opts: { stripeSubscriptionId?: string | null; cancelAtPeriodEnd?: boolean | null; cancelAt?: Date | null; currentPeriodEnd?: Date | null; clearCancel?: boolean } = {},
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
    // Migration 039 cancel columns ride in a second, best-effort
    // UPDATE: folding them into the statement above would 42703 the
    // whole status write on a pre-039 database. A pre-039 failure here
    // is swallowed — the status itself is already recorded.
    if (opts.cancelAtPeriodEnd !== undefined || opts.cancelAt !== undefined || opts.currentPeriodEnd !== undefined || opts.clearCancel) {
      try {
        const sets: string[] = ["billing_updated_at = now()"];
        const params: unknown[] = [guildId];
        const push = (column: string, value: unknown) => {
          params.push(value);
          sets.push(`${column} = $${params.length}`);
        };
        if (opts.clearCancel) {
          push("cancel_at_period_end", false);
          push("cancel_at", null);
          push("current_period_end", null);
        } else {
          if (opts.cancelAtPeriodEnd !== undefined) push("cancel_at_period_end", opts.cancelAtPeriodEnd);
          if (opts.cancelAt !== undefined) push("cancel_at", opts.cancelAt ? opts.cancelAt.toISOString() : null);
          if (opts.currentPeriodEnd !== undefined) push("current_period_end", opts.currentPeriodEnd ? opts.currentPeriodEnd.toISOString() : null);
        }
        await dbQuery(`UPDATE discord_servers SET ${sets.join(", ")} WHERE guild_id = $1`, params);
      } catch (cancelError) {
        if (!isDbNotSetupError(cancelError)) throw cancelError;
      }
    }
    return true;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

export type CancelPlanResult =
  | { ok: true; alreadyCanceling: boolean; cancelAt: Date | null }
  | { ok: false; reason: "not-setup" | "not-found" | "no-plan" | "already-cancelled" };

/**
 * Cancel a server's plan at the end of its current paid period
 * (migration 039) — the single funnel for owner-initiated cancels, so
 * the route, the Stripe cancel seam and the webhook all record the
 * same state. The storefront stays live until cancel_at; the
 * billing-expiry cron flips canceling → cancelled once it passes.
 *
 * Guards: a pilot has no paid plan to cancel ("no-plan" — the owner
 * removes the server instead); an already-cancelled plan can't cancel
 * again; an already-canceling plan returns its stored cancel_at
 * (idempotent). Returns { ok: false, reason: "not-setup" } when
 * migration 039 is not applied yet — the caller turns that into a
 * plain message instead of failing the page.
 */
export async function cancelPlanAtPeriodEnd(
  guildId: string,
  opts: { cancelAt?: Date | null; currentPeriodEnd?: Date | null } = {},
): Promise<CancelPlanResult> {
  const current = await getServerBilling(guildId).catch(() => null);
  if (!current) return { ok: false, reason: "not-found" };
  const effective = effectiveBillingStatus(current);
  if (effective === "cancelled") return { ok: false, reason: "already-cancelled" };
  if (effective === "pilot") return { ok: false, reason: "no-plan" };
  if (effective === "canceling") return { ok: true, alreadyCanceling: true, cancelAt: current.cancelAt };
  const cancelAt = opts.cancelAt ?? current.currentPeriodEnd ?? null;
  try {
    await dbQuery(
      `UPDATE discord_servers
          SET billing_status = 'canceling',
              cancel_at_period_end = TRUE,
              cancel_at = $2,
              current_period_end = COALESCE($3, current_period_end),
              billing_updated_at = now()
        WHERE guild_id = $1`,
      [guildId, cancelAt ? cancelAt.toISOString() : null, opts.currentPeriodEnd ? opts.currentPeriodEnd.toISOString() : null],
    );
    return { ok: true, alreadyCanceling: false, cancelAt };
  } catch (error) {
    if (isDbNotSetupError(error)) return { ok: false, reason: "not-setup" };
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

/**
 * Cancels that have run out (migration 039): guild ids whose stored
 * status is 'canceling' and whose cancel_at has passed. The
 * billing-expiry cron persists each one to 'cancelled' through
 * setBillingStatus with clearCancel — the plan is over, the flags go
 * away with it. A canceling plan with no cancel_at (period end never
 * reported) is never expired on a guess; Stripe's subscription.deleted
 * event flips it instead. Empty on a pre-039 database.
 */
export async function listExpiredCancellations(now: Date = new Date()): Promise<string[]> {
  try {
    const rows = await dbQuery<{ guild_id: string }>(
      `SELECT guild_id FROM discord_servers
        WHERE billing_status = 'canceling'
          AND cancel_at IS NOT NULL
          AND cancel_at <= $1
        ORDER BY guild_id`,
      [now.toISOString()],
    );
    return rows.map((row) => row.guild_id);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/**
 * Register the plan for after the pilot (migration 039) — the
 * pre-launch production path, where there are no Stripe keys yet and
 * no live payment can move. The owner asked for the plan; the stamp
 * is the durable record, readable by the join page (step 4/5) and the
 * admin panel's per-server payment state. It does NOT activate the
 * plan and does NOT charge anything: when live keys exist, the owner
 * completes setup and the webhook records the real subscription.
 * Returns false on a pre-039 database (nothing recorded, the pilot
 * still runs — never an error page for the owner).
 */
export async function markSubscriptionRequested(guildId: string): Promise<boolean> {
  try {
    await dbQuery(`UPDATE discord_servers SET subscription_requested_at = now(), billing_updated_at = now() WHERE guild_id = $1`, [guildId]);
    return true;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}
