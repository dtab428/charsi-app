import { DatabaseUnavailableError } from "@/lib/db";
import { appOrigin } from "@/lib/session";
import { getStripe, stripeWebhookSecret } from "@/lib/stripe";
import { handleStripeEvent, isAllowedStripeEvent } from "@/lib/stripe-webhook";

/**
 * Stripe webhook (design Q9). The endpoint is registered in the Stripe
 * dashboard — live secret for Production, test secret for Preview — and
 * subscribed to exactly: checkout.session.completed,
 * checkout.session.expired, payment_intent.succeeded,
 * payment_intent.payment_failed, charge.refunded, charge.dispute.created,
 * charge.dispute.closed, account.updated, payout.paid, payout.failed,
 * customer.subscription.deleted, invoice.payment_succeeded (slice 16:
 * recorded only, for the outbound subscription webhooks).
 *
 * Signature verification needs the raw body, so this route reads text,
 * never json. A missing STRIPE_WEBHOOK_SECRET answers 503 with setup
 * instructions; a bad signature answers 400; anything else the handler
 * cannot process answers 200 with the reason, so Stripe does not retry
 * an event Charsi will never accept. A genuinely unavailable database
 * answers 503 — Stripe retries those.
 */
export async function POST(request: Request) {
  const secret = stripeWebhookSecret();
  if (!secret) {
    return Response.json(
      { error: "Stripe webhooks are not configured. Set STRIPE_WEBHOOK_SECRET in Vercel (live secret for Production, test secret for Preview) and register https://charsi-app.vercel.app/api/stripe/webhook in the Stripe dashboard.", unconfigured: true },
      { status: 503 },
    );
  }
  const signature = request.headers.get("stripe-signature") ?? "";
  if (!signature) return Response.json({ error: "Missing signature." }, { status: 400 });
  let event;
  try {
    const body = await request.text();
    event = getStripe().webhooks.constructEvent(body, signature, secret);
  } catch {
    return Response.json({ error: "Invalid signature." }, { status: 400 });
  }
  if (!isAllowedStripeEvent(event.type)) {
    return Response.json({ received: true, ignored: true, type: event.type });
  }
  try {
    const result = await handleStripeEvent(event, appOrigin(request));
    return Response.json({ received: true, ...result });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) {
      return Response.json({ error: error.message, unconfigured: true }, { status: 503 });
    }
    return Response.json({ error: "Webhook handling failed." }, { status: 500 });
  }
}
