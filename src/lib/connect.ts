import { dbOne, dbQuery, isDbNotSetupError } from "./db";
import { getStripe } from "./stripe";

/**
 * Stripe Connect Express, seller payouts (design Q2). Server-only.
 *
 * Onboarding is a hosted Stripe flow launched from the account page:
 * create the Express account, create an Account Link, redirect the
 * seller to Stripe. KYC, identity verification and bank attach happen
 * inside Stripe — Charsi never sees, stores, or transmits bank details.
 * The only seller money detail ever displayed is the bank last-4 from
 * the Connect account object, fetched live.
 *
 * The connect_accounts table (migration 009) is a cache of the account's
 * flags; Stripe is the source of truth and refreshConnectAccount re-reads
 * them on demand. Until 009 is applied every function here behaves as
 * "not set up" instead of failing (isPaymentsNotSetupError).
 *
 * Soft gate (approved decision 4): a seller can list before onboarding
 * finishes; they just cannot be paid until the account is ready. The
 * checkout route enforces that — a buyer cannot pay for a listing whose
 * seller has no ready Connect account.
 *
 * Paying FROM a bank (Dan's idea, Dec 25, 2026 — investigated, NOT
 * built): a Connect external account (the bank attached here for
 * payouts) is receive-only — Stripe will not let Charsi debit it to
 * pay for a subscription or a purchase. Paying from a bank is a real
 * but separate flow: ACH debit via Financial Connections (instant
 * verification) or micro-deposits, with a mandate the customer signs.
 * It is free to integrate (no monthly fee; ACH debit runs ~0.8% per
 * transaction, capped at $5) but slow (3–5 business days to settle,
 * and a debit can fail after the fact), and an unverified bank
 * account cannot guarantee the card-on-file rule the trial needs —
 * so it cannot replace a card at subscribe time. If it is ever built,
 * it belongs beside the saved-card picker as a second payment
 * method type, never by reusing the payouts bank directly.
 */

export type OnboardingStatus = "not_started" | "incomplete" | "pending" | "ready";

export type ConnectAccountRow = {
  userId: string;
  stripeAccountId: string;
  onboardingStatus: OnboardingStatus;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  createdAt: string;
  updatedAt: string;
};

const CONNECT_COLS = [
  'user_id AS "userId"',
  'stripe_account_id AS "stripeAccountId"',
  'onboarding_status AS "onboardingStatus"',
  'charges_enabled AS "chargesEnabled"',
  'payouts_enabled AS "payoutsEnabled"',
  'details_submitted AS "detailsSubmitted"',
  `to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`,
  `to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"`,
].join(", ");

/** Pure: derive the onboarding state from the account's flags. */
export function deriveOnboardingStatus(input: { chargesEnabled: boolean; payoutsEnabled: boolean; detailsSubmitted: boolean }): OnboardingStatus {
  if (input.chargesEnabled && input.payoutsEnabled) return "ready";
  if (input.detailsSubmitted) return "pending";
  return "incomplete";
}

/** True when a Postgres error means migration 009 is not applied yet. */
export function isPaymentsNotSetupError(error: unknown): boolean {
  return isDbNotSetupError(error);
}

/** The seller's cached Connect row, or null when they never started onboarding (or 009 is not applied). */
export async function getConnectAccount(userId: string): Promise<ConnectAccountRow | null> {
  try {
    return await dbOne<ConnectAccountRow>(`SELECT ${CONNECT_COLS} FROM connect_accounts WHERE user_id = $1`, [userId]);
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return null;
    throw error;
  }
}

/** The Connect row for a Stripe account id (used by the webhook's account.updated handler). */
export async function getConnectAccountByStripeId(stripeAccountId: string): Promise<ConnectAccountRow | null> {
  try {
    return await dbOne<ConnectAccountRow>(`SELECT ${CONNECT_COLS} FROM connect_accounts WHERE stripe_account_id = $1`, [stripeAccountId]);
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * Create the seller's Express account (or return the existing one) and
 * return an Account Link URL for the hosted onboarding flow. The seller
 * lands back on /account when they finish (or refresh, when they leave
 * mid-flow and come back). Throws when Stripe is unconfigured.
 */
export async function createOnboardingLink(
  userId: string,
  origin: string,
  country = "US",
): Promise<{ url: string; accountId: string; status: OnboardingStatus }> {
  const existing = await getConnectAccount(userId);
  let accountId = existing?.stripeAccountId;
  if (!accountId) {
    const account = await getStripe().accounts.create({
      type: "express",
      country,
      capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
      metadata: { charsi_user_id: userId },
    });
    accountId = account.id;
    try {
      await dbQuery(
        `INSERT INTO connect_accounts (user_id, stripe_account_id, onboarding_status) VALUES ($1, $2, 'incomplete')
           ON CONFLICT (user_id) DO NOTHING`,
        [userId, accountId],
      );
    } catch (error) {
      if (!isPaymentsNotSetupError(error)) throw error;
      // 009 not applied yet: the link still works, the row just isn't cached.
    }
  }
  const link = await getStripe().accountLinks.create({
    account: accountId,
    type: "account_onboarding",
    // IA restructure slice 2: payouts moved to /account/payouts — Stripe
    // sends the seller back there, where the section now lives.
    refresh_url: `${origin}/account/payouts?payouts=refresh`,
    return_url: `${origin}/account/payouts?payouts=done`,
  });
  if (!link.url) throw new Error("Stripe didn’t return an onboarding link.");
  const status = existing?.onboardingStatus ?? "incomplete";
  return { url: link.url, accountId, status };
}

/**
 * Re-read the Connect account from Stripe and update the cached flags.
 * Returns the refreshed row, or null when the seller has no account (or
 * 009 is not applied). Never throws for a Stripe API failure — the
 * caller treats a null as "status unknown, try again later".
 */
export async function refreshConnectAccount(userId: string): Promise<ConnectAccountRow | null> {
  const existing = await getConnectAccount(userId);
  if (!existing) return null;
  let account: { charges_enabled: boolean; payouts_enabled: boolean; details_submitted: boolean };
  try {
    account = await getStripe().accounts.retrieve(existing.stripeAccountId);
  } catch {
    return existing;
  }
  const status = deriveOnboardingStatus({
    chargesEnabled: account.charges_enabled,
    payoutsEnabled: account.payouts_enabled,
    detailsSubmitted: account.details_submitted,
  });
  try {
    const row = await dbOne<ConnectAccountRow>(
      `UPDATE connect_accounts
          SET charges_enabled = $1, payouts_enabled = $2, details_submitted = $3, onboarding_status = $4, updated_at = now()
        WHERE user_id = $5 RETURNING ${CONNECT_COLS}`,
      [account.charges_enabled, account.payouts_enabled, account.details_submitted, status, userId],
    );
    return row ?? { ...existing, chargesEnabled: account.charges_enabled, payoutsEnabled: account.payouts_enabled, detailsSubmitted: account.details_submitted, onboardingStatus: status };
  } catch (error) {
    if (isPaymentsNotSetupError(error)) {
      return { ...existing, chargesEnabled: account.charges_enabled, payoutsEnabled: account.payouts_enabled, detailsSubmitted: account.details_submitted, onboardingStatus: status };
    }
    throw error;
  }
}

/** Update the cached flags from a Stripe account object (webhook account.updated). Returns false when there is no row for the account. */
export async function updateConnectFlagsFromStripe(input: {
  stripeAccountId: string;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
}): Promise<boolean> {
  try {
    const rows = await dbQuery(
      `UPDATE connect_accounts
          SET charges_enabled = $1, payouts_enabled = $2, details_submitted = $3,
              onboarding_status = $4, updated_at = now()
        WHERE stripe_account_id = $5`,
      [
        input.chargesEnabled,
        input.payoutsEnabled,
        input.detailsSubmitted,
        deriveOnboardingStatus({ chargesEnabled: input.chargesEnabled, payoutsEnabled: input.payoutsEnabled, detailsSubmitted: input.detailsSubmitted }),
        input.stripeAccountId,
      ],
    );
    return rows.length > 0;
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return false;
    throw error;
  }
}

/** A one-time login link to the seller's Express dashboard. Throws when Stripe is unconfigured. */
export async function createDashboardLink(userId: string): Promise<string | null> {
  const existing = await getConnectAccount(userId);
  if (!existing) return null;
  const link = await getStripe().accounts.createLoginLink(existing.stripeAccountId);
  return link.url ?? null;
}

/** The bank last-4 for a ready account, fetched live from Stripe — never stored. Null when there is no bank on file. */
export async function getBankLast4(userId: string): Promise<string | null> {
  const existing = await getConnectAccount(userId);
  if (!existing) return null;
  try {
    const account = await getStripe().accounts.retrieve(existing.stripeAccountId);
    const external = account.external_accounts?.data?.[0];
    if (external && typeof external === "object" && "last4" in external && typeof (external as { last4?: unknown }).last4 === "string") {
      return (external as { last4: string }).last4;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * One Stripe Customer per buyer (Discord user id), created lazily at
 * first checkout and reused after — returning buyers see their saved
 * card in Checkout. Saved payment methods live on the Stripe Customer;
 * Charsi stores no card data. Returns null when 009 is not applied
 * (the caller checks out without a saved customer instead of failing).
 */
export async function getOrCreateStripeCustomer(userId: string): Promise<string | null> {
  try {
    const existing = await dbOne<{ stripeCustomerId: string }>(`SELECT stripe_customer_id AS "stripeCustomerId" FROM stripe_customers WHERE user_id = $1`, [userId]);
    if (existing) return existing.stripeCustomerId;
  } catch (error) {
    if (isPaymentsNotSetupError(error)) return null;
    throw error;
  }
  const customer = await getStripe().customers.create({ metadata: { charsi_user_id: userId } });
  try {
    await dbQuery(`INSERT INTO stripe_customers (user_id, stripe_customer_id) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING`, [userId, customer.id]);
  } catch (error) {
    if (!isPaymentsNotSetupError(error)) throw error;
    // 009 not applied yet: the Customer still works for this checkout,
    // it just isn't cached for next time.
  }
  return customer.id;
}
