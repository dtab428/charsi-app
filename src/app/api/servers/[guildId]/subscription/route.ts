import { NextResponse } from "next/server";
import { getOrCreateStripeCustomer } from "@/lib/connect";
import { getGuildConfig } from "@/lib/guild-config";
import { markSubscriptionRequested } from "@/lib/server-billing";
import { appOrigin, currentUser } from "@/lib/session";
import { createServerSubscription, firstChargeDateLabel, StripeNotTestModeError, SubscriptionNeedsCardError } from "@/lib/server-subscription";
import { stripeStatus } from "@/lib/stripe";
import { verifyPaymentMethodForCustomer } from "@/lib/saved-payment-methods";

/**
 * POST /api/servers/[guildId]/subscription — set up the $19/month
 * server subscription (slice §35, spec §35 step 4). In TEST MODE it
 * creates a Stripe customer + $19/month price + subscription with a
 * 30-day trial (the free pilot). The webhook records the state Stripe
 * reports; nothing here ever charges a card — the trial means the
 * first charge is 30 days out, and no live payments move until the
 * §17.4 dispute/chargeback design is decided.
 *
 * THE TRIAL STILL TAKES A CARD (Dan Dec 25, 2026, ~03:50am): the
 * request must name a payment method — a saved card
 * (paymentMethodId) or one just added through the SetupIntent flow.
 * The card is verified against the caller's Stripe customer, then
 * set as the subscription's default_payment_method, so billing
 * starts automatically at trial end unless cancelled. Without a
 * card the route answers 409 and nothing is created.
 *
 * Pre-launch production has no Stripe keys yet, so there is no wall
 * telling the owner to go elsewhere: the same form, the same page,
 * and the POST registers the plan for after the pilot instead
 * (markSubscriptionRequested, migration 039) — no live payment until
 * live keys exist, and the owner completes setup then. Only a "live"
 * Stripe status refuses, because live keys would mean a real charge
 * path that is not built yet.
 *
 * Guards: signed in, caller owns the server, server is enlisted.
 * Idempotent: a server that already has a subscription returns it,
 * and a server whose plan is already registered stays registered.
 */
export async function POST(request: Request, { params }: { params: Promise<{ guildId: string }> }) {
  const { guildId } = await params;
  const origin = appOrigin(request);
  const user = await currentUser();
  const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
  const done = (registered: boolean) => {
    if (wantsJson) return NextResponse.json({ ok: true, registered, guildId });
    const url = new URL("/servers/join", origin);
    url.searchParams.set("step", "done");
    url.searchParams.set("guild", guildId);
    return NextResponse.redirect(url, 303);
  };
  const fail = (status: number, message: string) => {
    if (wantsJson) return NextResponse.json({ ok: false, error: message }, { status });
    const url = new URL("/servers/join", origin);
    url.searchParams.set("step", "4");
    url.searchParams.set("guild", guildId);
    url.searchParams.set("error", message);
    return NextResponse.redirect(url, 303);
  };
  if (!user) return fail(401, "Sign in with Discord first.");

  const config = await getGuildConfig(guildId).catch(() => null);
  if (!config || !config.enabled) return fail(404, "That server is not enlisted on Charsi yet. Enlist it first, then set up the subscription.");
  if (config.ownerId !== user.id) return fail(403, "Only the server owner can set up its subscription.");

  const status = stripeStatus();
  if (status === "live") {
    return fail(503, "Live payments are not enabled yet — your 30-day pilot still runs.");
  }
  if (status !== "test") {
    // Pre-launch production (unconfigured / mismatched): no Stripe
    // keys here, so register the plan for after the pilot instead of
    // creating anything. The join page reads the stamp and shows the
    // plan as registered — same flow, no wall.
    await markSubscriptionRequested(guildId).catch(() => null);
    return done(true);
  }

  // The trial still takes a card: the request must name a payment
  // method (a saved card, or one just added through the SetupIntent
  // flow). The join form posts it as a field; JSON callers send it
  // as { paymentMethodId }. No card → 409, nothing is created.
  let paymentMethodId = "";
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const body = (await request.json().catch(() => null)) as { paymentMethodId?: unknown } | null;
      if (typeof body?.paymentMethodId === "string") paymentMethodId = body.paymentMethodId.trim();
    } else {
      const form = await request.formData().catch(() => null);
      const field = form?.get("paymentMethodId");
      if (typeof field === "string") paymentMethodId = field.trim();
    }
  } catch {
    paymentMethodId = "";
  }
  if (!paymentMethodId) {
    const firstCharge = firstChargeDateLabel();
    return fail(
      409,
      `Add a card first — the free 30-day pilot needs a card on file. Nothing is charged until ${firstCharge}, and billing starts automatically then unless you cancel.`,
    );
  }
  const customerId = await getOrCreateStripeCustomer(user.id).catch(() => null);
  if (customerId) {
    const verified = await verifyPaymentMethodForCustomer(paymentMethodId, customerId).catch(() => null);
    if (!verified) {
      return fail(400, "That card couldn’t be verified — it may belong to another account. Pick a saved card or add a new one.");
    }
  }

  try {
    const result = await createServerSubscription({ guildId, ownerId: user.id, guildName: config.name, paymentMethodId });
    if (wantsJson) {
      return NextResponse.json({ ok: true, created: result.created, subscriptionId: result.subscriptionId, guildId });
    }
    return done(false);
  } catch (error) {
    if (error instanceof StripeNotTestModeError) {
      // Stripe went away mid-request: fall back to registering the
      // plan rather than showing the owner a wall.
      await markSubscriptionRequested(guildId).catch(() => null);
      return done(true);
    }
    if (error instanceof SubscriptionNeedsCardError) {
      return fail(409, error.message);
    }
    return fail(500, "Could not set up the subscription. Your 30-day pilot still runs — try again.");
  }
}
