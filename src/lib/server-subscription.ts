import { dbOne, dbQuery, isDbNotSetupError } from "./db";
import { getOrCreateStripeCustomer } from "./connect";
import { cancelPlanAtPeriodEnd, effectiveBillingStatus, getServerBilling, type CancelPlanResult, type ServerBilling } from "./server-billing";
import { getStripe, stripeStatus } from "./stripe";

/**
 * The $19/month server subscription (slice §35, spec §35 step 4).
 *
 * Slice 12 built the billing state machine + webhook recording, but
 * not subscription creation — this is the creation side: a Stripe
 * customer + a $19/month recurring price + a subscription with a
 * 30-day trial (the free pilot), created in TEST MODE ONLY. The
 * webhook (src/lib/stripe-webhook.ts) records the state Stripe
 * reports from metadata.guild_id, which this sets on both the
 * customer and the subscription.
 *
 * Two rules from Dan (Dec 25, 2026, ~03:50am):
 * - THE TRIAL STILL TAKES A CARD. The free 30-day pilot needs a
 *   card on file before it starts — billing begins automatically at
 *   trial end unless cancelled, so a subscription is never created
 *   without a payment method. createServerSubscription throws
 *   SubscriptionNeedsCardError when none is given, and the
 *   subscription is created with default_payment_method set to the
 *   card, so Stripe charges it at trial end.
 * - ONE CUSTOMER PER USER. The subscription reuses the user's
 *   Stripe customer from getOrCreateStripeCustomer (connect.ts,
 *   stripe_customers, migration 009) — the same customer checkout
 *   already uses — so a card saved at checkout is the same card the
 *   subscription can use, and vice versa. Only when that lookup
 *   returns null (009 not applied) does creation fall back to a
 *   fresh customer, the old behaviour.
 *
 * Guards, in order: Stripe must be in test mode here (stripeStatus()
 * === "test") — outside test mode creation refuses rather than
 * charging anything, and the subscription route registers the plan
 * for after the pilot instead (markSubscriptionRequested). No live
 * payments until the §17.4 dispute/chargeback design is decided.
 * Idempotent: a server that already has a subscription id stored
 * returns it instead of creating a second one.
 *
 * Fee math (§17.4, decided Dec 23): $19/month + 2% per sale through
 * Charsi + Stripe's standard cut (~2.9% + 30¢). The seller pays both
 * cuts — about 5% total, matching doublehollow's 5%. The breakdown
 * below shows the total taken from a sale and who pays it.
 */

/** Free pilot / subscription trial length in days (spec §17.3). */
export const SUBSCRIPTION_TRIAL_DAYS = 30;
/** $19/month server subscription, in cents. */
export const SUBSCRIPTION_MONTHLY_CENTS = 1900;
/** Charsi's per-sale take, in basis points: 2%, paid by the seller (decided Dec 23, §17.4). */
export const SUBSCRIPTION_PER_SALE_BPS = 200;
/** Stripe's standard card-processing cut, in basis points: ~2.9%. */
export const STRIPE_CUT_BPS = 290;
/** Stripe's standard per-transaction fee, in cents: 30¢. */
export const STRIPE_CUT_FIXED_CENTS = 30;

export type SaleBreakdown = {
  /** The sale price in cents. */
  saleCents: number;
  /** Stripe's standard cut in cents (~2.9% + 30¢). */
  stripeCents: number;
  /** Charsi's 2% in cents, paid by the seller. */
  charsiCents: number;
  /** Total taken from the sale in cents (Stripe + Charsi). */
  totalCents: number;
  /** What is left after both cuts, in cents. */
  remainingCents: number;
};

/**
 * Pure: the full price math for one sale. On a $100 sale that is
 * ~$3.20 Stripe + $2.00 Charsi = ~$5.20 total, paid by the seller —
 * never "just 2%".
 */
export function saleBreakdown(saleCents: number): SaleBreakdown {
  const sale = Math.max(0, Math.round(saleCents));
  const stripeCents = Math.round((sale * STRIPE_CUT_BPS) / 10000) + (sale > 0 ? STRIPE_CUT_FIXED_CENTS : 0);
  const charsiCents = Math.round((sale * SUBSCRIPTION_PER_SALE_BPS) / 10000);
  const totalCents = stripeCents + charsiCents;
  return { saleCents: sale, stripeCents, charsiCents, totalCents, remainingCents: Math.max(0, sale - totalCents) };
}

/** Pure: the one-line full-math framing for a sale price, for the join page. */
export function saleBreakdownLine(saleCents: number): string {
  const breakdown = saleBreakdown(saleCents);
  const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  return `On a ${dollars(breakdown.saleCents)} sale: ${dollars(breakdown.stripeCents)} to Stripe (~2.9% + 30¢) + ${dollars(breakdown.charsiCents)} to Charsi (2%) = ${dollars(breakdown.totalCents)} total. The seller pays both cuts.`;
}

/**
 * The first charge date for a trial starting today — today + 30
 * days, as "January 24, 2027". Lives here (not in the page) so the
 * page stays pure: components must not call Date.now during render.
 * The subscription route uses this for its no-card 409 as well.
 */
export function firstChargeDateLabel(): string {
  const date = new Date(Date.now() + SUBSCRIPTION_TRIAL_DAYS * 24 * 60 * 60 * 1000);
  return date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

export class StripeNotTestModeError extends Error {
  constructor(status: string) {
    super(
      status === "mismatched"
        ? "Stripe is not set up for this environment, so no subscription can be created here. Your 30-day pilot still runs."
        : "Stripe is not connected here, so no subscription can be created. Your 30-day pilot still runs.",
    );
    this.name = "StripeNotTestModeError";
  }
}

/**
 * Thrown when a subscription is requested without a payment method.
 * The free trial still takes a card (Dan Dec 25, 2026): billing
 * starts automatically at trial end unless cancelled, so there is
 * no cardless trial. The caller turns this into a 409 telling the
 * owner to add or pick a card first.
 */
export class SubscriptionNeedsCardError extends Error {
  constructor() {
    super("Add a card first — the free 30-day pilot needs a card on file. Nothing is charged until the trial ends.");
    this.name = "SubscriptionNeedsCardError";
  }
}

/** Minimal Stripe surface this slice uses, so tests can pass a fake. */
export type SubscriptionStripeClient = {
  customers: { create(params: { metadata: Record<string, string>; description: string }): Promise<{ id: string }> };
  prices: {
    create(params: {
      currency: string;
      unit_amount: number;
      recurring: { interval: string };
      product_data: { name: string };
    }): Promise<{ id: string }>;
  };
  subscriptions: {
    create(params: {
      customer: string;
      items: { price: string }[];
      trial_period_days: number;
      default_payment_method?: string;
      metadata: Record<string, string>;
    }): Promise<{ id: string; status: string }>;
    update(
      id: string,
      params: { cancel_at_period_end: boolean },
    ): Promise<{ id: string; status: string; cancel_at_period_end: boolean; cancel_at: number | null; current_period_end: number | null }>;
  };
};

export type CreateSubscriptionDeps = {
  stripeClient?: SubscriptionStripeClient;
  /** Reads the stored subscription id for the guild, or null. Defaults to the DB. */
  readStored?: (guildId: string) => Promise<{ customerId: string | null; subscriptionId: string | null } | null>;
  /** Persists the created ids. Defaults to the DB. */
  storeIds?: (guildId: string, ids: { customerId: string; subscriptionId: string }) => Promise<void>;
  /**
   * The user's Stripe customer id, or null when there is none cached.
   * Defaults to getOrCreateStripeCustomer (one customer per user) —
   * a null answer falls back to creating a fresh customer.
   */
  getCustomerId?: (ownerId: string) => Promise<string | null>;
};

async function readStoredDefault(guildId: string) {
  try {
    const row = await dbOne<{ stripe_customer_id: string | null; stripe_subscription_id: string | null }>(
      `SELECT stripe_customer_id, stripe_subscription_id FROM discord_servers WHERE guild_id = $1`,
      [guildId],
    );
    if (!row) return null;
    return { customerId: row.stripe_customer_id, subscriptionId: row.stripe_subscription_id };
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

async function storeIdsDefault(guildId: string, ids: { customerId: string; subscriptionId: string }) {
  await dbQuery(
    `UPDATE discord_servers SET stripe_customer_id = $2, stripe_subscription_id = $3, billing_updated_at = now() WHERE guild_id = $1`,
    [guildId, ids.customerId, ids.subscriptionId],
  );
}

/**
 * Create the server's Stripe subscription (test mode only, 30-day
 * trial, card required). Returns the ids and whether they were just
 * created. Throws StripeNotTestModeError outside test mode, throws
 * SubscriptionNeedsCardError when no payment method is given, and
 * rethrows any Stripe/DB failure — the caller turns those into a
 * user-facing message and the pilot keeps running.
 */
export async function createServerSubscription(
  input: { guildId: string; ownerId: string; guildName: string; paymentMethodId?: string | null },
  deps: CreateSubscriptionDeps = {},
): Promise<{ customerId: string; subscriptionId: string; created: boolean }> {
  const status = stripeStatus();
  if (status !== "test") throw new StripeNotTestModeError(status);
  const readStored = deps.readStored ?? readStoredDefault;
  const stored = await readStored(input.guildId);
  if (stored?.subscriptionId) {
    return { customerId: stored.customerId ?? "", subscriptionId: stored.subscriptionId, created: false };
  }
  // The trial still takes a card: billing starts automatically at
  // trial end unless cancelled, so there is no cardless trial.
  if (!input.paymentMethodId) throw new SubscriptionNeedsCardError();
  const stripe = (deps.stripeClient ?? getStripe()) as unknown as SubscriptionStripeClient;
  const getCustomerId = deps.getCustomerId ?? getOrCreateStripeCustomer;
  const existingCustomerId = await getCustomerId(input.ownerId).catch(() => null);
  let customerId = existingCustomerId;
  if (!customerId) {
    // One customer per user could not be resolved (migration 009
    // not applied): fall back to a fresh customer, the old behaviour.
    const customer = await stripe.customers.create({
      metadata: { guild_id: input.guildId, owner_id: input.ownerId },
      description: `Charsi server subscription — ${input.guildName} (${input.guildId})`,
    });
    customerId = customer.id;
  }
  const price = await stripe.prices.create({
    currency: "usd",
    unit_amount: SUBSCRIPTION_MONTHLY_CENTS,
    recurring: { interval: "month" },
    product_data: { name: "Charsi server subscription" },
  });
  const subscription = await stripe.subscriptions.create({
    customer: customerId,
    items: [{ price: price.id }],
    trial_period_days: SUBSCRIPTION_TRIAL_DAYS,
    default_payment_method: input.paymentMethodId,
    metadata: { guild_id: input.guildId },
  });
  const storeIds = deps.storeIds ?? storeIdsDefault;
  await storeIds(input.guildId, { customerId, subscriptionId: subscription.id });
  return { customerId, subscriptionId: subscription.id, created: true };
}

export type CancelSubscriptionDeps = {
  stripeClient?: SubscriptionStripeClient;
  /** Reads the server's billing row. Defaults to the DB. */
  readBilling?: (guildId: string) => Promise<ServerBilling | null>;
  /** Records the cancel against the state model. Defaults to cancelPlanAtPeriodEnd. */
  recordCancel?: (guildId: string, opts: { cancelAt?: Date | null; currentPeriodEnd?: Date | null }) => Promise<CancelPlanResult>;
};

/**
 * Cancel a server's plan at the end of its current paid period
 * (migration 039, Dec 25, 2026 — Dan: the owner must be able to
 * cancel, and the cancel must be obvious and honest about what
 * happens next).
 *
 * The storefront stays live until the end of the paid period, then
 * goes inactive; the $19/month never bills again after that. This is
 * NOT "remove server" — unenlisting ends the plan at once and the
 * storefront goes dark immediately; cancelling keeps paid access
 * until period end.
 *
 * Stripe seam: when a Stripe subscription id is on file, this calls
 * Stripe's cancel_at_period_end in TEST MODE ONLY (the same guard as
 * creation — outside test mode it refuses rather than letting local
 * state diverge from a still-charging subscription). The Stripe
 * Billing Portal is the documented next step for live: a hosted page
 * the owner opens from settings that calls this same cancel, instead
 * of Charsi calling Stripe directly. When no Stripe subscription is
 * on file (test data, or a dashboard subscription the webhook hasn't
 * reported yet), the cancel is recorded against the state model —
 * that is the path the end-to-end test exercises.
 *
 * Guards, in order: unknown server, pilot (no paid plan to cancel),
 * already cancelled, already canceling (idempotent — returns the
 * stored cancel_at). Throws StripeNotTestModeError when a Stripe
 * subscription exists but Stripe is not in test mode here.
 */
export async function cancelServerSubscription(
  input: { guildId: string },
  deps: CancelSubscriptionDeps = {},
): Promise<CancelPlanResult & { stripeSubscriptionId?: string | null }> {
  const readBilling = deps.readBilling ?? getServerBilling;
  const billing = await readBilling(input.guildId);
  if (!billing) return { ok: false, reason: "not-found" };
  const effective = effectiveBillingStatus(billing);
  if (effective === "cancelled") return { ok: false, reason: "already-cancelled" };
  if (effective === "pilot") return { ok: false, reason: "no-plan" };
  if (effective === "canceling") return { ok: true, alreadyCanceling: true, cancelAt: billing.cancelAt };
  const recordCancel = deps.recordCancel ?? cancelPlanAtPeriodEnd;
  if (billing.stripeSubscriptionId) {
    const status = stripeStatus();
    if (status !== "test") throw new StripeNotTestModeError(status);
    const stripe = (deps.stripeClient ?? getStripe()) as unknown as SubscriptionStripeClient;
    const sub = await stripe.subscriptions.update(billing.stripeSubscriptionId, { cancel_at_period_end: true });
    const currentPeriodEnd = typeof sub.current_period_end === "number" && sub.current_period_end > 0 ? new Date(sub.current_period_end * 1000) : null;
    const cancelAt = typeof sub.cancel_at === "number" && sub.cancel_at > 0 ? new Date(sub.cancel_at * 1000) : currentPeriodEnd;
    const recorded = await recordCancel(input.guildId, { cancelAt, currentPeriodEnd });
    if (!recorded.ok) return recorded;
    return { ...recorded, stripeSubscriptionId: billing.stripeSubscriptionId };
  }
  const recorded = await recordCancel(input.guildId, {});
  if (!recorded.ok) return recorded;
  return { ...recorded, stripeSubscriptionId: null };
}
