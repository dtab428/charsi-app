import type { QueryResultRow } from "pg";
import { dbOne, dbQuery, isDbNotSetupError } from "./db";

/**
 * Server plan payment history (migration 039, Dec 25, 2026 — Dan:
 * every plan purchase / renewal must show in the owner's order
 * history like any other order, with a receipt).
 *
 * One row per successful subscription invoice: the first charge after
 * the free pilot (kind "initial") and each monthly $19 renewal after
 * that. Rows are written by the Stripe webhook on
 * invoice.payment_succeeded — never by checkout code, never invented:
 * a payment only exists here when Stripe says the invoice was paid.
 * Deduped on the Stripe invoice id, so a redelivered webhook event
 * never records the same payment twice.
 *
 * The order-history page reads this for the plan owner; the receipt
 * page reads one row by id; the admin panel reads per-server rows
 * through listSubscriptionPaymentsForServer. Every read returns [] /
 * null when migration 039 is not applied yet, the same degrade pattern
 * as the rest of the billing code — never an error page.
 *
 * No live payments in the pilot: the webhook only records what Stripe
 * reports, and subscriptions are created in test mode only until the
 * §17.4 dispute/chargeback design is decided.
 */

export type SubscriptionPaymentKind = "initial" | "renewal";
export type SubscriptionPaymentStatus = "paid" | "refunded";

export type SubscriptionPayment = {
  id: string;
  guildId: string;
  /** The server's name at read time (from discord_servers). */
  serverName: string;
  ownerId: string;
  stripeSubscriptionId: string | null;
  stripeInvoiceId: string;
  amountCents: number;
  currency: string;
  kind: SubscriptionPaymentKind;
  status: SubscriptionPaymentStatus;
  periodStart: Date | null;
  periodEnd: Date | null;
  paidAt: Date;
};

/** The plan name as it reads in order history and on the receipt. */
export const SUBSCRIPTION_PLAN_NAME = "Charsi server plan — $19/month";

type PaymentRow = {
  id: string;
  guild_id: string;
  server_name: string | null;
  owner_id: string;
  stripe_subscription_id: string | null;
  stripe_invoice_id: string;
  amount_cents: number;
  currency: string;
  kind: string;
  status: string;
  period_start: Date | null;
  period_end: Date | null;
  paid_at: Date;
};

function toPayment(row: PaymentRow): SubscriptionPayment {
  return {
    id: row.id,
    guildId: row.guild_id,
    serverName: row.server_name ?? row.guild_id,
    ownerId: row.owner_id,
    stripeSubscriptionId: row.stripe_subscription_id,
    stripeInvoiceId: row.stripe_invoice_id,
    amountCents: row.amount_cents,
    currency: (row.currency ?? "usd").toLowerCase(),
    kind: row.kind === "initial" ? "initial" : "renewal",
    status: row.status === "refunded" ? "refunded" : "paid",
    periodStart: row.period_start,
    periodEnd: row.period_end,
    paidAt: row.paid_at,
  };
}

const PAYMENT_COLS = [
  "p.id",
  "p.guild_id",
  "s.name AS server_name",
  "p.owner_id",
  "p.stripe_subscription_id",
  "p.stripe_invoice_id",
  "p.amount_cents",
  "p.currency",
  "p.kind",
  "p.status",
  "p.period_start",
  "p.period_end",
  "p.paid_at",
].join(", ");

const PAYMENT_FROM = "subscription_payments p LEFT JOIN discord_servers s ON s.guild_id = p.guild_id";

/** Minimal DB surface, so tests can pass an in-memory fake. The
 * generic matches dbQuery/dbOne (src/lib/db.ts): rows are
 * QueryResultRows, so the default db plugs in directly. */
export type SubscriptionPaymentDb = {
  query: <T extends QueryResultRow>(text: string, params?: unknown[]) => Promise<T[]>;
  one: <T extends QueryResultRow>(text: string, params?: unknown[]) => Promise<T | null>;
};

const defaultDb: SubscriptionPaymentDb = { query: dbQuery, one: dbOne };

/**
 * Record one paid subscription invoice. Idempotent on the Stripe
 * invoice id: a retry returns the existing row's id. Returns null
 * when migration 039 is not applied yet (the webhook treats that as
 * "payments not set up" and still answers 200 to Stripe).
 */
export async function recordSubscriptionPayment(
  input: {
    guildId: string;
    ownerId: string;
    stripeSubscriptionId: string | null;
    stripeInvoiceId: string;
    amountCents: number;
    currency?: string;
    kind: SubscriptionPaymentKind;
    periodStart?: Date | null;
    periodEnd?: Date | null;
    paidAt?: Date | null;
  },
  db: SubscriptionPaymentDb = defaultDb,
): Promise<string | null> {
  try {
    const row = await db.one<{ id: string }>(
      `INSERT INTO subscription_payments
         (guild_id, owner_id, stripe_subscription_id, stripe_invoice_id, amount_cents, currency, kind, status, period_start, period_end, paid_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'paid', $8, $9, $10)
       ON CONFLICT (stripe_invoice_id) DO NOTHING
       RETURNING id`,
      [
        input.guildId,
        input.ownerId,
        input.stripeSubscriptionId,
        input.stripeInvoiceId,
        input.amountCents,
        (input.currency ?? "usd").toLowerCase(),
        input.kind,
        input.periodStart ? input.periodStart.toISOString() : null,
        input.periodEnd ? input.periodEnd.toISOString() : null,
        input.paidAt ? input.paidAt.toISOString() : new Date().toISOString(),
      ],
    );
    if (row) return row.id;
    const existing = await db.one<{ id: string }>(`SELECT id FROM subscription_payments WHERE stripe_invoice_id = $1`, [input.stripeInvoiceId]);
    return existing?.id ?? null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/** True when any payment already exists for this Stripe subscription — the webhook uses it to tell "initial" from "renewal". */
export async function hasSubscriptionPayment(stripeSubscriptionId: string, db: SubscriptionPaymentDb = defaultDb): Promise<boolean> {
  try {
    const row = await db.one<{ id: string }>(`SELECT id FROM subscription_payments WHERE stripe_subscription_id = $1 LIMIT 1`, [stripeSubscriptionId]);
    return row !== null;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** The owner's plan payments, newest first — the order-history section. Empty when 039 is not applied. */
export async function listSubscriptionPaymentsForOwner(ownerId: string, db: SubscriptionPaymentDb = defaultDb): Promise<SubscriptionPayment[]> {
  try {
    const rows = await db.query<PaymentRow>(`SELECT ${PAYMENT_COLS} FROM ${PAYMENT_FROM} WHERE p.owner_id = $1 ORDER BY p.paid_at DESC LIMIT 50`, [ownerId]);
    return rows.map(toPayment);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** One payment by id, for its owner only — the receipt page. Null when missing, not theirs, or 039 is not applied. */
export async function getSubscriptionPayment(id: string, ownerId: string, db: SubscriptionPaymentDb = defaultDb): Promise<SubscriptionPayment | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  try {
    const row = await db.one<PaymentRow>(`SELECT ${PAYMENT_COLS} FROM ${PAYMENT_FROM} WHERE p.id = $1 AND p.owner_id = $2`, [id, ownerId]);
    return row ? toPayment(row) : null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * One server's plan payments, newest first — the admin panel's
 * per-server payment state (it reads this, it does not own it).
 * Empty when 039 is not applied.
 */
export async function listSubscriptionPaymentsForServer(guildId: string, db: SubscriptionPaymentDb = defaultDb): Promise<SubscriptionPayment[]> {
  try {
    const rows = await db.query<PaymentRow>(`SELECT ${PAYMENT_COLS} FROM ${PAYMENT_FROM} WHERE p.guild_id = $1 ORDER BY p.paid_at DESC LIMIT 50`, [guildId]);
    return rows.map(toPayment);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** Pure: the billed period as it reads on the row and the receipt — "Jan 15 – Feb 14, 2026", or null when Stripe never reported one. */
export function subscriptionPeriodLabel(payment: Pick<SubscriptionPayment, "periodStart" | "periodEnd">): string | null {
  const start = payment.periodStart ? new Date(payment.periodStart) : null;
  const end = payment.periodEnd ? new Date(payment.periodEnd) : null;
  if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  const monthDay = (date: Date) => date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const year = end.toLocaleDateString("en-US", { year: "numeric" });
  return `${monthDay(start)} – ${monthDay(end)}, ${year}`;
}
