import type { QueryResultRow } from "pg";
import { dbOne, dbQuery, isDbNotSetupError } from "./db";
import { getStripe } from "./stripe";

/**
 * Saved cards for the server subscription (Dan Dec 25, 2026,
 * ~03:50am): the subscribe flow offers "enter a new card" or "pick a
 * saved card", and saved cards are manageable (add, remove, set
 * default) from the billing page.
 *
 * Stripe's own machinery, end to end: one Stripe Customer per user
 * (stripe_customers, migration 009 — the same customer checkout
 * already uses), a SetupIntent to collect a new card, and the
 * PaymentMethod attached to that customer. Charsi stores ONLY the
 * Stripe payment-method id plus the display fields Stripe returns
 * (brand, last4, expiry) — never a card number. Stripe is the source
 * of truth for the card; the saved_payment_methods table (migration
 * 042) is the display cache + the default marker.
 *
 * Free-only rule (Dan Dec 25 ~03:51am): SetupIntent + PaymentMethod
 * + Customer are Stripe's own no-monthly-fee machinery
 * (per-transaction fees only). No paid third-party service is
 * introduced anywhere in this flow.
 *
 * Until 042 is applied every function here degrades to "no saved
 * cards" instead of failing (isDbNotSetupError), the same pattern as
 * the subscription-payments lib — the subscribe flow then falls back
 * to new-card-only.
 */

export type SavedPaymentMethod = {
  id: string;
  stripePaymentMethodId: string;
  stripeCustomerId: string;
  brand: string | null;
  last4: string;
  expMonth: number | null;
  expYear: number | null;
  isDefault: boolean;
  createdAt: string;
};

type SavedPaymentMethodRow = {
  id: string;
  stripe_payment_method_id: string;
  stripe_customer_id: string;
  brand: string | null;
  last4: string;
  exp_month: number | null;
  exp_year: number | null;
  is_default: boolean;
  created_at: string;
};

const PM_COLS = [
  "id::text AS id",
  "stripe_payment_method_id",
  "stripe_customer_id",
  "brand",
  "last4",
  "exp_month",
  "exp_year",
  "is_default",
  `to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at`,
].join(", ");

function toSavedPaymentMethod(row: SavedPaymentMethodRow): SavedPaymentMethod {
  return {
    id: row.id,
    stripePaymentMethodId: row.stripe_payment_method_id,
    stripeCustomerId: row.stripe_customer_id,
    brand: row.brand,
    last4: row.last4,
    expMonth: row.exp_month,
    expYear: row.exp_year,
    isDefault: row.is_default,
    createdAt: row.created_at,
  };
}

/** Pure: "Visa •• 4242 · exp 12/28" — the display line for a saved card. Brand/last4/expiry only; never a full number. */
export function paymentMethodLabel(pm: Pick<SavedPaymentMethod, "brand" | "last4" | "expMonth" | "expYear">): string {
  const brand = pm.brand ? pm.brand.charAt(0).toUpperCase() + pm.brand.slice(1) : "Card";
  const exp = pm.expMonth && pm.expYear ? ` · exp ${String(pm.expMonth).padStart(2, "0")}/${String(pm.expYear).slice(-2)}` : "";
  return `${brand} •• ${pm.last4}${exp}`;
}

export type SavedPaymentMethodDb = {
  query: <T extends QueryResultRow>(sql: string, params?: unknown[]) => Promise<T[]>;
  one: <T extends QueryResultRow>(sql: string, params?: unknown[]) => Promise<T | null>;
};

const defaultDb: SavedPaymentMethodDb = { query: dbQuery, one: dbOne };

/** The caller's saved cards, default first, then newest. [] when 042 is not applied yet. */
export async function listSavedPaymentMethods(userId: string, db: SavedPaymentMethodDb = defaultDb): Promise<SavedPaymentMethod[]> {
  try {
    const rows = await db.query<SavedPaymentMethodRow>(
      `SELECT ${PM_COLS} FROM saved_payment_methods WHERE user_id = $1 ORDER BY is_default DESC, created_at DESC`,
      [userId],
    );
    return rows.map(toSavedPaymentMethod);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** One saved card, owner-only. Null when missing, not theirs, or 042 is not applied yet. */
export async function getSavedPaymentMethod(
  userId: string,
  stripePaymentMethodId: string,
  db: SavedPaymentMethodDb = defaultDb,
): Promise<SavedPaymentMethod | null> {
  try {
    const row = await db.one<SavedPaymentMethodRow>(
      `SELECT ${PM_COLS} FROM saved_payment_methods WHERE user_id = $1 AND stripe_payment_method_id = $2`,
      [userId, stripePaymentMethodId],
    );
    return row ? toSavedPaymentMethod(row) : null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * Record a card Stripe already attached to the caller's customer
 * (after a SetupIntent confirm). Idempotent on the Stripe
 * payment-method id — a re-record returns the existing row. The
 * first card a user saves becomes their default; later cards do not
 * unless `makeDefault` is set. Returns null when 042 is not applied.
 */
export async function recordSavedPaymentMethod(
  input: {
    userId: string;
    stripeCustomerId: string;
    stripePaymentMethodId: string;
    brand: string | null;
    last4: string;
    expMonth: number | null;
    expYear: number | null;
    makeDefault?: boolean;
  },
  db: SavedPaymentMethodDb = defaultDb,
): Promise<SavedPaymentMethod | null> {
  const makeDefault = input.makeDefault ?? false;
  try {
    const existingCount = await db.one<{ n: string }>(`SELECT COUNT(*)::text AS "n" FROM saved_payment_methods WHERE user_id = $1`, [input.userId]);
    const firstCard = existingCount !== null && Number(existingCount.n) === 0;
    const isDefault = makeDefault || firstCard;
    if (isDefault) {
      await db.query(`UPDATE saved_payment_methods SET is_default = FALSE WHERE user_id = $1 AND is_default = TRUE`, [input.userId]);
    }
    const row = await db.one<SavedPaymentMethodRow>(
      `INSERT INTO saved_payment_methods
         (user_id, stripe_customer_id, stripe_payment_method_id, brand, last4, exp_month, exp_year, is_default)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (stripe_payment_method_id) DO NOTHING
       RETURNING ${PM_COLS}`,
      [
        input.userId,
        input.stripeCustomerId,
        input.stripePaymentMethodId,
        input.brand,
        input.last4,
        input.expMonth,
        input.expYear,
        isDefault,
      ],
    );
    if (row) return toSavedPaymentMethod(row);
    const existing = await getSavedPaymentMethod(input.userId, input.stripePaymentMethodId, db);
    if (existing && isDefault && !existing.isDefault) {
      await setDefaultSavedPaymentMethod(input.userId, input.stripePaymentMethodId, db);
      return { ...existing, isDefault: true };
    }
    return existing;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * Set the default card: clears the old default, marks this one.
 * Owner-only; false when the card is not theirs (or 042 is missing).
 * The Stripe customer default is set by the caller (the route),
 * which owns the Stripe call — this function owns the DB rows only.
 */
export async function setDefaultSavedPaymentMethod(
  userId: string,
  stripePaymentMethodId: string,
  db: SavedPaymentMethodDb = defaultDb,
): Promise<boolean> {
  try {
    const owned = await db.one<{ id: string }>(
      `SELECT id::text AS "id" FROM saved_payment_methods WHERE user_id = $1 AND stripe_payment_method_id = $2`,
      [userId, stripePaymentMethodId],
    );
    if (!owned) return false;
    await db.query(`UPDATE saved_payment_methods SET is_default = FALSE WHERE user_id = $1 AND is_default = TRUE`, [userId]);
    await db.query(`UPDATE saved_payment_methods SET is_default = TRUE WHERE user_id = $1 AND stripe_payment_method_id = $2`, [
      userId,
      stripePaymentMethodId,
    ]);
    return true;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/**
 * Remove a saved card from the DB. Owner-only; false when the card
 * is not theirs (or 042 is missing). When the removed card was the
 * default and others remain, the newest remaining card becomes the
 * default. Detaching from Stripe is the caller's job (the route) —
 * this function owns the DB rows only.
 */
export async function removeSavedPaymentMethod(
  userId: string,
  stripePaymentMethodId: string,
  db: SavedPaymentMethodDb = defaultDb,
): Promise<boolean> {
  try {
    const owned = await db.one<{ is_default: boolean }>(
      `SELECT is_default FROM saved_payment_methods WHERE user_id = $1 AND stripe_payment_method_id = $2`,
      [userId, stripePaymentMethodId],
    );
    if (!owned) return false;
    await db.query(`DELETE FROM saved_payment_methods WHERE user_id = $1 AND stripe_payment_method_id = $2`, [userId, stripePaymentMethodId]);
    if (owned.is_default) {
      await db.query(
        `UPDATE saved_payment_methods SET is_default = TRUE
          WHERE id = (SELECT id FROM saved_payment_methods WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1)`,
        [userId],
      );
    }
    return true;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** Minimal Stripe surface this slice uses, so tests can pass a fake. */
export type SavedCardsStripeClient = {
  setupIntents: {
    create(params: { customer: string; usage: string; metadata: Record<string, string> }): Promise<{ id: string; client_secret: string | null }>;
  };
  paymentMethods: {
    retrieve(id: string): Promise<{
      id: string;
      customer: string | null;
      type: string;
      card?: { brand?: string; last4?: string; exp_month?: number; exp_year?: number } | null;
    }>;
    detach(id: string): Promise<{ id: string }>;
  };
  customers: {
    update(id: string, params: { invoice_settings: { default_payment_method: string } }): Promise<{ id: string }>;
  };
};

/**
 * Create a SetupIntent for the caller's Stripe customer so Stripe.js
 * can collect a new card in the browser (Payment Element). usage
 * "off_session" is what lets Stripe charge the card later, at trial
 * end, without the owner present. Returns the client secret the
 * browser confirms — never a card number.
 */
export async function createCardSetupIntent(
  customerId: string,
  userId: string,
  stripeClient?: SavedCardsStripeClient,
): Promise<{ setupIntentId: string; clientSecret: string }> {
  const stripe = (stripeClient ?? getStripe()) as unknown as SavedCardsStripeClient;
  const intent = await stripe.setupIntents.create({
    customer: customerId,
    usage: "off_session",
    metadata: { charsi_user_id: userId },
  });
  if (!intent.client_secret) throw new Error("Stripe didn’t return a SetupIntent secret.");
  return { setupIntentId: intent.id, clientSecret: intent.client_secret };
}

/**
 * Verify a payment method belongs to the caller's Stripe customer
 * and is a card, and read its display fields. Null when it is not
 * theirs, not a card, or Stripe cannot find it. The route calls
 * this before trusting any paymentMethodId the browser sends.
 */
export async function verifyPaymentMethodForCustomer(
  stripePaymentMethodId: string,
  customerId: string,
  stripeClient?: SavedCardsStripeClient,
): Promise<{ brand: string | null; last4: string; expMonth: number | null; expYear: number | null } | null> {
  const stripe = (stripeClient ?? getStripe()) as unknown as SavedCardsStripeClient;
  let pm;
  try {
    pm = await stripe.paymentMethods.retrieve(stripePaymentMethodId);
  } catch {
    return null;
  }
  if (!pm || pm.customer !== customerId || pm.type !== "card" || !pm.card?.last4) return null;
  return {
    brand: pm.card.brand ?? null,
    last4: pm.card.last4,
    expMonth: pm.card.exp_month ?? null,
    expYear: pm.card.exp_year ?? null,
  };
}
