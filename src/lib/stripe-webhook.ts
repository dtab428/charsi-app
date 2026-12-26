import { billingStateForStripeSubscription, getServerBilling, setBillingStatus } from "./server-billing";
import { getGuildConfig } from "./guild-config";
import { hasSubscriptionPayment, recordSubscriptionPayment } from "./subscription-payments";
import type Stripe from "stripe";
import { emailFor, defaultSiteOrigin } from "./auction-notify";
import { getConnectAccountByStripeId, updateConnectFlagsFromStripe } from "./connect";
import {
  buildDisputeOpenedBuyerEmail,
  buildDisputeOpenedSellerEmail,
  buildPaymentReceivedBuyerEmail,
  buildPaymentReceivedSellerEmail,
  buildPayoutSentEmail,
  buildRefundIssuedBuyerEmail,
  sendEmail,
} from "./email";
import { computeFee } from "./fees";
import { getListing } from "./marketplace-store";
import { notifyListingFavoriters, recentListingFromPublic } from "./listing-favorites-store";
import {
  createOrder,
  getOrderByChargeId,
  getOrderByPaymentIntentId,
  getOrderBySessionId,
  getOrderDropClaimId,
  markListingSold,
  recordPaymentEvent,
  releaseReservation,
  updateOrderStatus,
} from "./order-store";
import { getStripe } from "./stripe";
import { recordCharsiSale } from "./sale-sync";
import { payDropClaim, releaseDropClaim } from "./drops";
import { announceSale, saleCardLabel } from "./sales-announcements";
import { deliverProductPurchase } from "./product-delivery";
import { emitCharsiWebhook, type CharsiWebhookEventType } from "./charsi-webhooks";
import { emitNotification } from "./notifications";
import { recordCharsiInternalSale, removeCharsiInternalSale } from "./sales-ingest";
import type { OrderStatus } from "./orders";

/**
 * Stripe webhook handling (design Q9/Q10). The route verifies the
 * signature and calls handleStripeEvent; this module does the work.
 *
 * Every handler is idempotent: the ledger's stripe_event_id UNIQUE
 * constraint means a redelivered event inserts nothing the second time,
 * and order status moves go through the state machine, so a duplicate
 * delivery is a no-op. Handlers never throw for a missing migration 009
 * — they return { handled: false, skipped: true } and the route answers
 * 200 so Stripe stops retrying a setup problem it cannot fix.
 *
 * Subscribed events (registered in the Stripe dashboard, one endpoint
 * per environment): checkout.session.completed, checkout.session.expired,
 * payment_intent.succeeded, payment_intent.payment_failed,
 * charge.refunded, charge.dispute.created, charge.dispute.closed,
 * account.updated, payout.paid, payout.failed, plus the subscription
 * events below (slice 12, test mode only — they only record billing
 * state; no subscription is ever created from this code), plus
 * invoice.payment_succeeded (slice 16, for its outbound webhooks).
 *
 * Slice 16 (spec §16.3) — outbound webhooks: when an order flips
 * unpaid → paid, Charsi emits `sale.completed` (dedupe key per order,
 * so a redelivered Stripe event never emits twice). Stripe
 * subscription events are recorded only — `customer.subscription.deleted`
 * emits `subscription.cancelled` and `invoice.payment_succeeded` (with
 * a subscription) emits `subscription.renewed` — and never create a
 * subscription, charge, or payout; billing state is slice 12's state
 * machine. Emission never throws into a payment path.
 */

export const ALLOWED_WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "checkout.session.expired",
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.closed",
  "account.updated",
  "payout.paid",
  "payout.failed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.payment_succeeded",
] as const;

export type AllowedWebhookEvent = (typeof ALLOWED_WEBHOOK_EVENTS)[number];

/** Pure: is this event type one Charsi subscribes to? */
export function isAllowedStripeEvent(type: string): type is AllowedWebhookEvent {
  return (ALLOWED_WEBHOOK_EVENTS as readonly string[]).includes(type);
}

/**
 * Pure: map a Stripe billing event onto the Charsi outbound webhook it
 * records (slice 16, spec §16.3). A deleted subscription is a
 * cancellation; a paid invoice carrying a subscription is a renewal.
 * Anything else is not a billing event Charsi emits — null means
 * ignore. Record-only: the returned data never creates a subscription,
 * charge, or payout; slice 12 owns billing state.
 */
export function charsiSubscriptionEvent(event: Stripe.Event): {
  type: CharsiWebhookEventType;
  dedupeKey: string;
  data: Record<string, unknown>;
} | null {
  if (event.type === "customer.subscription.deleted") {
    const sub = event.data.object as Stripe.Subscription;
    const guildId = typeof sub.metadata?.guild_id === "string" ? sub.metadata.guild_id : null;
    return {
      type: "subscription.cancelled",
      dedupeKey: `subscription-cancelled:${sub.id}`,
      data: { stripeSubscriptionId: sub.id, guildId, status: sub.status },
    };
  }
  if (event.type === "invoice.payment_succeeded") {
    // The subscription id rides on the invoice two ways across Stripe
    // API versions — the legacy `subscription` field, or the newer
    // `subscription_details.subscription`. Read both; an invoice with
    // neither is a one-off payment, not a renewal.
    const invoice = event.data.object as Stripe.Invoice & {
      subscription?: string | Stripe.Subscription | null;
      subscription_details?: { subscription?: string | Stripe.Subscription | null } | null;
    };
    const rawSub = invoice.subscription ?? invoice.subscription_details?.subscription ?? null;
    const subId = typeof rawSub === "string" ? rawSub : (rawSub?.id ?? null);
    if (!subId) return null;
    const guildId = typeof invoice.metadata?.guild_id === "string" ? invoice.metadata.guild_id : null;
    return {
      type: "subscription.renewed",
      dedupeKey: `subscription-renewed:${invoice.id}`,
      data: { stripeSubscriptionId: subId, guildId, amountCents: invoice.amount_paid ?? 0 },
    };
  }
  return null;
}

export type SubscriptionInvoiceInput = {
  guildId: string;
  stripeSubscriptionId: string;
  stripeInvoiceId: string;
  amountCents: number;
  currency: string;
  periodStart: Date | null;
  periodEnd: Date | null;
  paidAt: Date | null;
};

function unixToDate(value: number | null | undefined): Date | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? new Date(value * 1000) : null;
}

/**
 * Pure: a paid Stripe invoice → the subscription-payment row it
 * records (migration 039), or null when it is not a subscription
 * invoice at all. The subscription id rides on the invoice two ways
 * across Stripe API versions (see charsiSubscriptionEvent); the guild
 * rides on invoice metadata, falling back to the subscription object's
 * metadata. The billed period comes from the invoice's own period, or
 * the first line item's period when the invoice carries none. Kind
 * ("initial" vs "renewal") is NOT decided here — the handler asks the
 * payment table whether this subscription has paid before.
 */
export function subscriptionPaymentInputForInvoice(invoice: Stripe.Invoice & {
  subscription?: string | Stripe.Subscription | null;
  subscription_details?: { subscription?: string | Stripe.Subscription | null } | null;
  period_start?: number | null;
  period_end?: number | null;
}): SubscriptionInvoiceInput | null {
  const rawSub = invoice.subscription ?? invoice.subscription_details?.subscription ?? null;
  const stripeSubscriptionId = typeof rawSub === "string" ? rawSub : (rawSub?.id ?? null);
  if (!stripeSubscriptionId) return null;
  const metadata = invoice.metadata ?? {};
  const guildId =
    typeof metadata.guild_id === "string"
      ? metadata.guild_id
      : typeof rawSub !== "string" && typeof rawSub?.metadata?.guild_id === "string"
        ? rawSub.metadata.guild_id
        : null;
  if (!guildId) return null;
  const line = invoice.lines?.data?.[0];
  const periodStart = unixToDate(invoice.period_start) ?? unixToDate(line?.period?.start);
  const periodEnd = unixToDate(invoice.period_end) ?? unixToDate(line?.period?.end);
  return {
    guildId,
    stripeSubscriptionId,
    stripeInvoiceId: invoice.id,
    amountCents: invoice.amount_paid ?? 0,
    currency: (invoice.currency ?? "usd").toLowerCase(),
    periodStart,
    periodEnd,
    paidAt: unixToDate(invoice.created) ?? null,
  };
}

/**
 * Pure: the order status after a dispute closes. A won dispute restores
 * the pre-dispute status (falling back to paid when the stored status
 * isn't a live one); a lost dispute — or one closed by a refund — refunds
 * the order. Any other dispute status is not a close: null means ignore.
 */
export function orderStatusForDisputeClosed(disputeStatus: string, statusBeforeDispute: OrderStatus | null): OrderStatus | null {
  if (disputeStatus === "won") {
    if (statusBeforeDispute === "paid" || statusBeforeDispute === "shipped" || statusBeforeDispute === "delivered") return statusBeforeDispute;
    return "paid";
  }
  if (disputeStatus === "lost" || disputeStatus === "charge_refunded") return "refunded";
  return null;
}

/** Pure: the payment method line for an order, from a Stripe charge's payment details. Null when the charge says nothing usable. */
export function paymentMethodForCharge(charge: Stripe.Charge): string | null {
  const details = charge.payment_method_details;
  if (!details) return null;
  if (details.type === "card" && details.card) {
    const brand = details.card.brand ? details.card.brand.charAt(0).toUpperCase() + details.card.brand.slice(1) : "Card";
    return details.card.last4 ? `${brand} ••${details.card.last4}` : brand;
  }
  if (details.type === "link") return "Link";
  if (details.type === "cashapp") return "Cash App Pay";
  return details.type;
}

/** Pure: a one-line shipping address from a Checkout Session, or null when Stripe collected none. */
export function shippingAddressForSession(session: Stripe.Checkout.Session): string | null {
  const address = session.collected_information?.shipping_details?.address ?? session.customer_details?.address ?? null;
  if (!address) return null;
  const parts = [address.line1, address.line2, address.city, address.state, address.postal_code, address.country].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : null;
}

export type CompletedSaleOrderInput = {
  listingId: string;
  buyerId: string;
  buyerName: string | null;
  sellerId: string;
  finalCents: number;
  feeCents: number;
  sellerReceivesCents: number;
  stripeCheckoutSessionId: string;
  /** The drop claim this order pays for (slice 13, one unit) — null / absent for a normal sale. */
  dropClaimId?: string | null;
};

/**
 * Pure: the order row for a completed sale — the 2% per-sale take
 * (fees.ts, decided Dec 23) recorded on the order at creation, so the
 * seller's take and Charsi's fee are on the record from the start.
 * The checkout route and the webhook fallback below both build the
 * order this way; the fee is never recomputed anywhere else.
 */
export function orderInputForCompletedSale(input: {
  listingId: string;
  buyerId: string;
  buyerName: string | null;
  sellerId: string;
  amountCents: number;
  sessionId: string;
  /** A drop claim order carries its claim id so the paid path pays one unit, not the whole listing. */
  dropClaimId?: string | null;
}): CompletedSaleOrderInput {
  const fee = computeFee({ finalCents: input.amountCents, buyerId: input.buyerId, sellerId: input.sellerId });
  return {
    listingId: input.listingId,
    buyerId: input.buyerId,
    buyerName: input.buyerName,
    sellerId: input.sellerId,
    finalCents: input.amountCents,
    feeCents: fee.feeCents,
    sellerReceivesCents: fee.sellerReceivesCents,
    stripeCheckoutSessionId: input.sessionId,
    dropClaimId: input.dropClaimId ?? null,
  };
}

export type WebhookHandleResult = { handled: boolean; skipped?: boolean; reason?: string };

async function listingCard(listingId: string): Promise<{ cardName: string; printLabel: string }> {
  const listing = await getListing(listingId).catch(() => null);
  return { cardName: listing?.card?.name ?? listingId, printLabel: listing?.printLabel ?? "" };
}

async function sendTo(userId: string, email: { subject: string; text: string; html: string }): Promise<void> {
  const to = await emailFor(userId);
  if (!to) return;
  await sendEmail({ to, ...email }).catch(() => undefined);
}

/**
 * Slice 10: the ONE order-completion hook for sales announcements
 * (spec §15.4 + §25 seam). Both paid-transition branches below call
 * this and nothing else posts an announcement, so slice 22 wires
 * notification-row emission here only. Called only after the
 * unpaid→paid transition, so a redelivered webhook never announces
 * twice; announceSale never throws, so a failed post never fails
 * the order. Instant and Charsi-native — never a cron.
 *
 * Slice 22: buyer + seller each get a `sale_completed` feed row
 * (bell + DM), deduped on the order id. The rows skip the email
 * channel: the checkout branch already sends payment-received emails
 * to both, and the payment_intent branch never emailed — the feed +
 * DM is new coverage there, not a lost email.
 */
async function announceConfirmedSale(input: { sellerId: string; buyerId: string; orderId: string; listingId: string; amountCents: number; origin: string }): Promise<void> {
  const listing = await getListing(input.listingId).catch(() => null);
  if (!listing) return;
  await announceSale({
    cardLabel: saleCardLabel(listing),
    priceCents: input.amountCents,
    sellerId: input.sellerId,
    sellerName: listing.sellerName,
    listingUrl: `${input.origin}/listings/${input.listingId}`,
  });
  const cardLabel = saleCardLabel(listing);
  const amount = `$${(input.amountCents / 100).toFixed(2)}`;
  await emitNotification(
    {
      userId: input.buyerId,
      type: "sale_completed",
      title: `Your purchase is confirmed: ${cardLabel} for ${amount}`,
      body: `You bought ${cardLabel} for ${amount}. The seller will ship it — watch your orders for tracking.`,
      link: `/account/orders/${input.orderId}`,
      refType: "order",
      refId: input.orderId,
      skipChannels: ["email"],
    },
    input.origin,
  ).catch(() => undefined);
  await emitNotification(
    {
      userId: input.sellerId,
      type: "sale_completed",
      title: `Your item sold: ${cardLabel} for ${amount}`,
      body: `${cardLabel} sold for ${amount}. Ship it and mark it shipped so the buyer can track it.`,
      link: `/account/orders/${input.orderId}`,
      refType: "order",
      refId: input.orderId,
      skipChannels: ["email"],
    },
    input.origin,
  ).catch(() => undefined);
}

async function handleCheckoutCompleted(event: Stripe.Event, origin: string): Promise<WebhookHandleResult> {
  const session = event.data.object as Stripe.Checkout.Session;
  const listingId = typeof session.metadata?.listingId === "string" ? session.metadata.listingId : "";
  const buyerId = typeof session.metadata?.buyerId === "string" ? session.metadata.buyerId : "";
  const sellerId = typeof session.metadata?.sellerId === "string" ? session.metadata.sellerId : "";
  if (!listingId || !buyerId || !sellerId) return { handled: false, reason: "missing-metadata" };
  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null;
  // The charge id + payment method come from the PaymentIntent's latest
  // charge; one Stripe read, best-effort — the order still records
  // without them.
  let chargeId: string | null = null;
  let paymentMethod: string | null = null;
  if (paymentIntentId) {
    try {
      const intent = await getStripe().paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge"] });
      const latest = intent.latest_charge;
      if (typeof latest === "string") chargeId = latest;
      else if (latest && typeof latest === "object") {
        chargeId = latest.id;
        paymentMethod = paymentMethodForCharge(latest as Stripe.Charge);
      }
    } catch {
      // Best-effort only.
    }
  }
  const amountCents = session.amount_total ?? 0;
  // A drop claim order (slice 13): the session metadata carries the
  // claim id — one unit, not the whole listing.
  const dropClaimId = typeof session.metadata?.dropClaimId === "string" && session.metadata.dropClaimId ? session.metadata.dropClaimId : null;
  let order = await getOrderBySessionId(session.id);
  if (!order) {
    // The checkout route normally creates the order first; this is the
    // fallback for a session created before this code existed. Created
    // unpaid, then the shared path below marks it paid with the payment
    // details. The 2% per-sale take is recorded on the order here, the
    // same way the checkout route records it (orderInputForCompletedSale).
    // A drop claim order (slice 13) carries its claim id so the paid
    // path below pays one unit instead of the whole listing.
    const id = await createOrder(
      orderInputForCompletedSale({
        listingId,
        buyerId,
        buyerName: session.customer_details?.name ?? null,
        sellerId,
        amountCents,
        sessionId: session.id,
        dropClaimId,
      }),
    );
    if (!id) return { handled: false, skipped: true, reason: "payments-not-setup" };
    order = await getOrderBySessionId(session.id);
    if (!order) return { handled: false, reason: "order-missing" };
  }
  if (order.status === "unpaid") {
    const paidNow = await updateOrderStatus(order.id, "paid", {
      stripePaymentIntentId: paymentIntentId,
      stripeChargeId: chargeId,
      paymentMethod,
      shippingAddress: shippingAddressForSession(session),
    });
    if (paidNow) {
      const soldListing = await getListing(listingId).catch(() => null);
      if (dropClaimId) {
        // Drop claim sale (slice 13): the claim flips to paid and the
        // listing's quantity drops by ONE — never the whole stock —
        // and the drop closes itself at zero. payDropClaim is the
        // idempotency guard: a redelivered webhook sees the claim
        // already paid and decrements nothing. The seller's collection
        // drops by one unit for the same reason.
        await payDropClaim(dropClaimId, origin);
        if (soldListing) await recordCharsiSale(sellerId, soldListing, { quantity: 1 });
      } else {
        // Charsi-checkout sale (slice 8): payment confirmed, so the
        // seller's collection drops by the listing quantity automatically.
        // Gated on the status transition itself — a redelivered webhook
        // sees 'paid' and skips, so the same sale never decrements twice.
        // Cards only (slice 14): a non-card sale has no collection entry
        // to move.
        if (soldListing && soldListing.productType === "card") await recordCharsiSale(sellerId, soldListing);
      }
      // Slice 14 (§16.3) + §25 seam (slice 22): sale.completed —
      // deliverProductPurchase is the ONE place a paid sale's product
      // delivery is created (a file for a download, a key for a license
      // key). It no-ops for cards, physical items, and services, and it
      // never delivers before this paid transition. Drops are cards, so
      // it no-ops for them too.
      if (soldListing) await deliverProductPurchase({ id: order.id, status: "paid" }, soldListing).catch(() => null);
      // Slice 18 (§20): the same confirmed sale feeds the comp
      // engine as a first-class source (charsi_internal) — payment
      // confirmed only, same gate, best-effort so a comp-store
      // failure never fails the webhook. A drop sale feeds it too:
      // it is a confirmed sale of one card unit.
      if (soldListing) {
        await recordCharsiInternalSale({
          orderId: order.id,
          finalCents: order.finalCents,
          cardId: soldListing.cardId,
          printSlug: soldListing.printSlug,
          kind: soldListing.kind,
          company: soldListing.company,
          grade: soldListing.grade,
          certNumber: soldListing.certNumber,
          listingType: soldListing.listingType,
          listingUrl: `${origin}/listings/${listingId}`,
        }).catch(() => undefined);
      }
      // Slice 10: same gate, same reason — the sale is announced only
      // on the first confirmed payment, never on a redelivery. A drop
      // sale announces too: it is a confirmed sale, for one unit.
      await announceConfirmedSale({ sellerId, buyerId, orderId: order.id, listingId, amountCents, origin });
      // Slice 16: the sale is confirmed — emit sale.completed once.
      // The dedupe key is the order id, so a redelivered webhook (or
      // an API confirm re-run) never emits the same sale twice.
      // §25 seam: this is the single funnel for `sale.completed`.
      await emitCharsiWebhook("sale.completed", `sale:${order.id}`, {
        orderId: order.id,
        listingId,
        sellerId,
        buyerId,
        amountCents,
        feeCents: order.feeCents,
      });
    }
  }
  // A drop listing is NOT marked sold here — it stays live until its
  // stock hits zero, which payDropClaim closes. markListingSold would
  // end the whole drop after the first unit.
  // Dec 26, 2026 — wishlist category 3: a paid sale marks the
  // listing sold, so its favoriters hear about it. markListingSold
  // returns false on a redelivery (already sold), so the alert
  // fires exactly once per sale — the same transition gate the
  // collection hook above uses. Best-effort; the sale already
  // landed, and a missing migration 057 reads as no favoriters.
  if (!dropClaimId) {
    const becameSold = await markListingSold(listingId);
    if (becameSold) {
      const soldListing = await getListing(listingId).catch(() => null);
      if (soldListing) await notifyListingFavoriters(recentListingFromPublic(soldListing), "sold", origin).catch(() => undefined);
    }
  }
  const isNew = await recordPaymentEvent({ orderId: order.id, type: "checkout_completed", stripeEventId: event.id, amountCents });
  if (!isNew) return { handled: true, reason: "duplicate" };
  const { cardName, printLabel } = await listingCard(listingId);
  const orderUrl = `${origin}/account/orders/${order.id}`;
  await sendTo(buyerId, buildPaymentReceivedBuyerEmail({ buyerName: session.customer_details?.name ?? "", sellerName: order.sellerName, cardName, printLabel, amountCents, url: orderUrl }));
  await sendTo(sellerId, buildPaymentReceivedSellerEmail({ sellerName: order.sellerName, buyerName: session.customer_details?.name ?? buyerId, cardName, printLabel, amountCents, url: orderUrl }));
  return { handled: true };
}

async function handleCheckoutExpired(event: Stripe.Event): Promise<WebhookHandleResult> {
  const session = event.data.object as Stripe.Checkout.Session;
  const listingId = typeof session.metadata?.listingId === "string" ? session.metadata.listingId : "";
  const buyerId = typeof session.metadata?.buyerId === "string" ? session.metadata.buyerId : "";
  if (!listingId) return { handled: false, reason: "missing-metadata" };
  const order = await getOrderBySessionId(session.id);
  if (order && order.status === "unpaid") await updateOrderStatus(order.id, "cancelled");
  // A drop claim's session expiring frees its unit right away instead
  // of waiting out the claim hour — the claim id rides on the session
  // metadata, or on the order row when the metadata is not in hand.
  const dropClaimId =
    (typeof session.metadata?.dropClaimId === "string" && session.metadata.dropClaimId ? session.metadata.dropClaimId : null) ??
    (order ? await getOrderDropClaimId(order.id) : null);
  if (dropClaimId) await releaseDropClaim(dropClaimId);
  await releaseReservation(listingId, buyerId || undefined);
  return { handled: true };
}

async function handlePaymentIntentSucceeded(event: Stripe.Event, origin: string): Promise<WebhookHandleResult> {
  const intent = event.data.object as Stripe.PaymentIntent;
  const order = await getOrderByPaymentIntentId(intent.id);
  if (!order) return { handled: false, reason: "no-order" };
  const chargeId = typeof intent.latest_charge === "string" ? intent.latest_charge : (intent.latest_charge?.id ?? null);
  if (order.status === "unpaid") {
    const paidNow = await updateOrderStatus(order.id, "paid", { stripeChargeId: chargeId });
    if (paidNow) {
      // Same slice-8 collection hook as checkout.session.completed —
      // gated on the transition so only the first confirmed event
      // decrements. A drop claim order (slice 13) pays one unit
      // through payDropClaim instead of marking the listing sold.
      const dropClaimId = await getOrderDropClaimId(order.id);
      const soldListing = await getListing(order.listingId).catch(() => null);
      if (dropClaimId) {
        await payDropClaim(dropClaimId, origin);
        if (soldListing) await recordCharsiSale(order.sellerId, soldListing, { quantity: 1 });
      } else {
        // Dec 26, 2026 — wishlist category 3: a paid sale marks the
        // listing sold, so its favoriters hear about it. The boolean
        // is the transition gate — a redelivered event sees the
        // listing already sold and the alert fires exactly once.
        const becameSold = await markListingSold(order.listingId);
        if (becameSold && soldListing) {
          await notifyListingFavoriters(recentListingFromPublic(soldListing), "sold", origin).catch(() => undefined);
        }
        // Cards only (slice 14: a non-card sale has no collection entry
        // to move).
        if (soldListing && soldListing.productType === "card") await recordCharsiSale(order.sellerId, soldListing);
      }
      // Slice 14 (§16.3) + §25 seam (slice 22): sale.completed — the
      // same single delivery funnel as checkout.session.completed
      // above; a redelivered event hits the same order and the
      // delivery's ON CONFLICT guard means it is recorded once.
      if (soldListing) await deliverProductPurchase({ id: order.id, status: "paid" }, soldListing).catch(() => null);
      // Slice 10: same gate — the sale is announced only on the first
      // confirmed payment. The origin is the request origin (the
      // dispatch passes it); the announcement link just needs the
      // listing path.
      await announceConfirmedSale({ sellerId: order.sellerId, buyerId: order.buyerId, orderId: order.id, listingId: order.listingId, amountCents: intent.amount, origin });
      // Slice 16: same sale.completed funnel as checkout.completed —
      // the dedupe key (order id) is what keeps the two paths from
      // emitting the same sale twice.
      await emitCharsiWebhook("sale.completed", `sale:${order.id}`, {
        orderId: order.id,
        listingId: order.listingId,
        sellerId: order.sellerId,
        buyerId: order.buyerId,
        amountCents: intent.amount,
        feeCents: order.feeCents,
      });
      // Slice 18 (§20): the same confirmed sale feeds the comp
      // engine as charsi_internal — see checkout.session.completed.
      if (soldListing) {
        await recordCharsiInternalSale({
          orderId: order.id,
          finalCents: order.finalCents,
          cardId: soldListing.cardId,
          printSlug: soldListing.printSlug,
          kind: soldListing.kind,
          company: soldListing.company,
          grade: soldListing.grade,
          certNumber: soldListing.certNumber,
          listingType: soldListing.listingType,
          listingUrl: `${origin}/listings/${order.listingId}`,
        }).catch(() => undefined);
      }
    }
  }
  const isNew = await recordPaymentEvent({ orderId: order.id, type: "payment_succeeded", stripeEventId: event.id, amountCents: intent.amount });
  return { handled: true, reason: isNew ? undefined : "duplicate" };
}

async function handlePaymentIntentFailed(event: Stripe.Event): Promise<WebhookHandleResult> {
  const intent = event.data.object as Stripe.PaymentIntent;
  const order = await getOrderByPaymentIntentId(intent.id);
  if (!order) return { handled: false, reason: "no-order" };
  await recordPaymentEvent({ orderId: order.id, type: "payment_failed", stripeEventId: event.id, amountCents: intent.amount });
  return { handled: true };
}

async function handleChargeRefunded(event: Stripe.Event, origin: string): Promise<WebhookHandleResult> {
  const charge = event.data.object as Stripe.Charge;
  const order = await getOrderByChargeId(charge.id);
  if (!order) return { handled: false, reason: "no-order" };
  const refundedCents = charge.amount_refunded ?? charge.amount;
  if (order.status === "paid" || order.status === "shipped" || order.status === "delivered") {
    await updateOrderStatus(order.id, "refunded", { refundRequested: false });
  }
  // Slice 18 (§20): a refunded sale is not a sale — its Charsi-
  // internal comp row comes out, so the median never prices a sale
  // that was unwound. Best-effort; a missing row is a no-op.
  await removeCharsiInternalSale(order.id).catch(() => undefined);
  const isNew = await recordPaymentEvent({ orderId: order.id, type: "refund", stripeEventId: event.id, amountCents: refundedCents });
  if (!isNew) return { handled: true, reason: "duplicate" };
  const { cardName, printLabel } = await listingCard(order.listingId);
  const orderUrl = `${origin}/account/orders/${order.id}`;
  await sendTo(order.buyerId, buildRefundIssuedBuyerEmail({ buyerName: order.buyerName ?? "", cardName, printLabel, amountCents: refundedCents, url: orderUrl }));
  return { handled: true };
}

async function handleDisputeCreated(event: Stripe.Event, origin: string): Promise<WebhookHandleResult> {
  const dispute = event.data.object as Stripe.Dispute;
  const chargeId = typeof dispute.charge === "string" ? dispute.charge : dispute.charge?.id ?? null;
  if (!chargeId) return { handled: false, reason: "missing-charge" };
  const order = await getOrderByChargeId(chargeId);
  if (!order) return { handled: false, reason: "no-order" };
  await updateOrderStatus(order.id, "disputed");
  const isNew = await recordPaymentEvent({ orderId: order.id, type: "dispute_opened", stripeEventId: event.id, amountCents: dispute.amount });
  if (!isNew) return { handled: true, reason: "duplicate" };
  const { cardName, printLabel } = await listingCard(order.listingId);
  const orderUrl = `${origin}/account/orders/${order.id}`;
  await sendTo(order.sellerId, buildDisputeOpenedSellerEmail({ sellerName: order.sellerName, cardName, printLabel, amountCents: dispute.amount, url: orderUrl }));
  await sendTo(order.buyerId, buildDisputeOpenedBuyerEmail({ buyerName: order.buyerName ?? "", cardName, printLabel, amountCents: dispute.amount, url: orderUrl }));
  return { handled: true };
}

async function handleDisputeClosed(event: Stripe.Event): Promise<WebhookHandleResult> {
  const dispute = event.data.object as Stripe.Dispute;
  const chargeId = typeof dispute.charge === "string" ? dispute.charge : dispute.charge?.id ?? null;
  if (!chargeId) return { handled: false, reason: "missing-charge" };
  const order = await getOrderByChargeId(chargeId);
  if (!order) return { handled: false, reason: "no-order" };
  const target = orderStatusForDisputeClosed(dispute.status, order.statusBeforeDispute);
  if (!target) return { handled: false, reason: "not-a-close" };
  if (order.status === "disputed") await updateOrderStatus(order.id, target, { refundRequested: target === "refunded" ? false : undefined });
  await recordPaymentEvent({ orderId: order.id, type: "dispute_closed", stripeEventId: event.id, amountCents: dispute.amount });
  return { handled: true };
}

async function handleAccountUpdated(event: Stripe.Event): Promise<WebhookHandleResult> {
  const account = event.data.object as Stripe.Account;
  await updateConnectFlagsFromStripe({
    stripeAccountId: account.id,
    chargesEnabled: account.charges_enabled,
    payoutsEnabled: account.payouts_enabled,
    detailsSubmitted: account.details_submitted,
  });
  return { handled: true };
}

/**
 * Slice 12 — subscription state from Stripe (TEST MODE ONLY). A
 * customer.subscription.* event carries the server in
 * metadata.guild_id (set when the subscription is created — in the
 * Stripe dashboard in test mode, or a later slice's Checkout/portal
 * flow). This handler only RECORDS the state Stripe reports; it never
 * creates a subscription, a charge, or a payout, and it never assumes
 * a charge pattern — the §17.4 dispute/chargeback design is still
 * open, so no live payments move on the back of this. Idempotent: a
 * redelivered event for a status already recorded is a no-op. The
 * status change itself goes through the single funnel
 * setBillingStatus (server-billing.ts), the `server.billing_status_changed`
 * event for slice 22.
 */
async function recordSubscriptionBilling(event: Stripe.Event): Promise<WebhookHandleResult> {
  const subscription = event.data.object as Stripe.Subscription;
  const guildId = typeof subscription.metadata?.guild_id === "string" ? subscription.metadata.guild_id : "";
  if (!guildId) return { handled: false, reason: "missing-guild" };
  // Migration 039: an active subscription with cancel_at_period_end
  // set records as "canceling" (with its cancel_at), not "active".
  const state = billingStateForStripeSubscription(subscription);
  if (!state) return { handled: false, reason: "no-transition" };
  const current = await getServerBilling(guildId).catch(() => null);
  if (
    current &&
    current.billingStatus === state.status &&
    current.stripeSubscriptionId === subscription.id &&
    current.cancelAtPeriodEnd === state.cancelAtPeriodEnd &&
    (current.cancelAt?.getTime() ?? null) === (state.cancelAt?.getTime() ?? null)
  ) {
    return { handled: true, reason: "duplicate" };
  }
  const ok = await setBillingStatus(guildId, state.status, {
    stripeSubscriptionId: subscription.id,
    cancelAtPeriodEnd: state.cancelAtPeriodEnd,
    cancelAt: state.cancelAt,
    currentPeriodEnd: state.currentPeriodEnd,
    clearCancel: state.status === "cancelled",
  });
  return ok ? { handled: true } : { handled: false, skipped: true, reason: "billing-not-setup" };
}

/**
 * Slice 12 + migration 039 — record a paid subscription invoice as a
 * plan payment (order history + receipt), or skip it when it is not a
 * subscription invoice / the guild is unknown. Best-effort: a missing
 * migration 039 answers null from the record call, and the webhook
 * still answers 200 so Stripe stops retrying a setup problem. A
 * redelivered event inserts nothing (the invoice id is UNIQUE).
 */
async function recordSubscriptionPaymentFromInvoice(event: Stripe.Event): Promise<WebhookHandleResult> {
  const input = subscriptionPaymentInputForInvoice(event.data.object as Stripe.Invoice);
  if (!input) return { handled: false, reason: "not-a-subscription-invoice" };
  const config = await getGuildConfig(input.guildId).catch(() => null);
  const ownerId = config?.ownerId ?? null;
  if (!ownerId) return { handled: false, reason: "missing-owner" };
  const kind = (await hasSubscriptionPayment(input.stripeSubscriptionId).catch(() => false)) ? "renewal" : "initial";
  await recordSubscriptionPayment({ ...input, ownerId, kind });
  return { handled: true };
}

async function handlePayout(event: Stripe.Event, origin: string): Promise<WebhookHandleResult> {
  const payout = event.data.object as Stripe.Payout;
  const failed = event.type === "payout.failed";
  const isNew = await recordPaymentEvent({
    orderId: null,
    type: failed ? "payout_failed" : "payout_paid",
    stripeEventId: event.id,
    amountCents: payout.amount,
  });
  if (!isNew || failed) return { handled: true, reason: isNew ? undefined : "duplicate" };
  // Connect payouts carry the account id on the event itself.
  const accountId = (event as { account?: unknown }).account;
  if (typeof accountId !== "string") return { handled: true };
  const row = await getConnectAccountByStripeId(accountId);
  if (!row) return { handled: true };
  const arrival = payout.arrival_date ? new Date(payout.arrival_date * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }) : null;
  await sendTo(row.userId, buildPayoutSentEmail({ sellerName: "", amountCents: payout.amount, arrivalDate: arrival, url: `${origin}/account` }));
  return { handled: true };
}

/**
 * Slice 12 (record) + slice 16 (emit) compose: a Stripe subscription
 * event records billing state AND emits its outbound webhook; an
 * invoice event records the plan payment (migration 039 — order
 * history + receipt) AND emits. Neither creates a subscription,
 * charge, or payout.
 */
async function handleSubscriptionEvent(event: Stripe.Event): Promise<WebhookHandleResult> {
  let recorded: WebhookHandleResult | null = null;
  if (event.type === "customer.subscription.created" || event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    recorded = await recordSubscriptionBilling(event);
  }
  if (event.type === "invoice.payment_succeeded") {
    recorded = await recordSubscriptionPaymentFromInvoice(event);
  }
  const mapped = charsiSubscriptionEvent(event);
  if (mapped) await emitCharsiWebhook(mapped.type, mapped.dedupeKey, mapped.data);
  if (recorded) return recorded;
  return mapped ? { handled: true } : { handled: false, reason: "not-a-billing-event" };
}

/** Dispatch one verified Stripe event. Never throws for a missing 009 — those handlers report skipped. */
export async function handleStripeEvent(event: Stripe.Event, origin: string = defaultSiteOrigin()): Promise<WebhookHandleResult> {
  switch (event.type) {
    case "checkout.session.completed":
      return handleCheckoutCompleted(event, origin);
    case "checkout.session.expired":
      return handleCheckoutExpired(event);
    case "payment_intent.succeeded":
      return handlePaymentIntentSucceeded(event, origin);
    case "payment_intent.payment_failed":
      return handlePaymentIntentFailed(event);
    case "charge.refunded":
      return handleChargeRefunded(event, origin);
    case "charge.dispute.created":
      return handleDisputeCreated(event, origin);
    case "charge.dispute.closed":
      return handleDisputeClosed(event);
    case "account.updated":
      return handleAccountUpdated(event);
    case "payout.paid":
    case "payout.failed":
      return handlePayout(event, origin);
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "invoice.payment_succeeded":
      return handleSubscriptionEvent(event);
    default:
      return { handled: false, reason: "not-subscribed" };
  }
}
