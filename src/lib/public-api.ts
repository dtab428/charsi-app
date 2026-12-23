import { authenticateApiKey, hasApiKeyScope, hashApiKey, parseApiKey, type ApiKeyAuth, type ApiKeyScope, type ApiKeyStore } from "./api-keys";
import { getOrderRow } from "./order-store";
import { handleStripeEvent } from "./stripe-webhook";
import { getStripe } from "./stripe";
import { noStore } from "./market-guard";

/**
 * The public REST API's front door (slice 16, spec §16.3).
 * Authentication is a per-seller API key (Bearer token or `x-api-key`
 * header), scoped per route; the key identifies the SELLER, and every
 * order the API touches must belong to that seller. Rate limit is 60
 * requests per minute per key — the same shape as the Discord per-user
 * limiter, with an injectable clock so tests can move the window.
 */

export const API_KEY_LIMIT = 60;
export const API_KEY_WINDOW_MS = 60_000;

const hits = new Map<string, number[]>();

export function clearApiRateLimits(): void {
  hits.clear();
}

/** Pure-ish: true when this key has spent its per-minute budget. */
export function apiKeyLimited(keyHash: string, nowMs: number = Date.now(), limit: number = API_KEY_LIMIT, windowMs: number = API_KEY_WINDOW_MS): boolean {
  const recent = (hits.get(keyHash) ?? []).filter((stamp) => nowMs - stamp < windowMs);
  if (recent.length >= limit) {
    hits.set(keyHash, recent);
    return true;
  }
  recent.push(nowMs);
  hits.set(keyHash, recent);
  return false;
}

export type PublicApiAuth =
  | { auth: ApiKeyAuth }
  | { response: Response };

/**
 * Authenticate a public API request: a key must be present, inside
 * its rate budget, and valid (unknown or revoked keys answer the same
 * 401, so a caller cannot tell them apart).
 */
export async function authenticatePublicApi(request: Request, store?: ApiKeyStore): Promise<PublicApiAuth> {
  const key = parseApiKey(request);
  if (!key) return { response: Response.json({ error: "Missing API key. Send Authorization: Bearer <key> or the x-api-key header." }, { status: 401, headers: noStore }) };
  // Rate-limit on the key's hash, not the key itself — the limiter
  // map never holds a usable credential.
  if (apiKeyLimited(hashApiKey(key))) {
    return { response: Response.json({ error: "Too many requests. Slow down — 60 requests per minute per key." }, { status: 429, headers: noStore }) };
  }
  const auth = await authenticateApiKey(key, store);
  if (!auth) return { response: Response.json({ error: "That API key isn’t valid (unknown or revoked)." }, { status: 401, headers: noStore }) };
  return { auth };
}

/** The scope guard for a route: 403 when the key lacks the scope. */
export function requireApiScope(auth: ApiKeyAuth, scope: ApiKeyScope): Response | null {
  if (hasApiKeyScope(auth, scope)) return null;
  return Response.json({ error: `This API key doesn’t carry the ${scope} scope.` }, { status: 403, headers: noStore });
}

/** Pure: an API caller-provided return URL must be an https URL. Relative and http URLs are refused — a checkout must never bounce a buyer to an insecure page. */
export function isSafeReturnUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export type ConfirmDeps = {
  getOrderRowFn?: typeof getOrderRow;
  retrieveSessionFn?: (sessionId: string) => Promise<{ id: string; payment_status: string; metadata?: Record<string, string | undefined> | null } | null>;
  handleStripeEventFn?: typeof handleStripeEvent;
};

export type ConfirmResult =
  | { ok: true; orderId: string; status: string; paymentStatus: string; paid: boolean }
  | { ok: false; status: number; error: string };

/**
 * Confirm a payment for an order (POST /api/v1/checkouts/:id/confirm).
 * The Stripe webhook is the source of truth that flips an order to
 * paid — this endpoint only reconciles against it: it reads the live
 * Checkout Session from Stripe, and when Stripe says paid but the
 * order is still unpaid, it feeds a synthetic checkout.session.completed
 * event through the SAME webhook handler (same collection hook, same
 * sale webhook, same emails), with a deterministic event id so a
 * second confirm is a no-op duplicate. It never marks an order paid
 * on its own say-so, and never touches a seller's other orders.
 */
export async function confirmCheckoutPayment(orderId: string, sellerId: string, deps: ConfirmDeps = {}): Promise<ConfirmResult> {
  const getRow = deps.getOrderRowFn ?? getOrderRow;
  const retrieveSession =
    deps.retrieveSessionFn ??
    (async (sessionId: string) => {
      const session = await getStripe().checkout.sessions.retrieve(sessionId);
      return { id: session.id, payment_status: session.payment_status, metadata: session.metadata ?? null };
    });
  const handleEvent = deps.handleStripeEventFn ?? handleStripeEvent;
  const order = await getRow(orderId);
  if (!order) return { ok: false, status: 404, error: "No order like that." };
  if (order.sellerId !== sellerId) return { ok: false, status: 403, error: "That order isn’t yours." };
  if (!order.stripeCheckoutSessionId) return { ok: false, status: 409, error: "That order has no Checkout Session to confirm." };
  const session = await retrieveSession(order.stripeCheckoutSessionId);
  if (!session) return { ok: false, status: 409, error: "Stripe has no Checkout Session for that order." };
  const paid = order.status === "paid" || session.payment_status === "paid";
  if (session.payment_status === "paid" && order.status === "unpaid") {
    // Feed the real session through the webhook handler as a synthetic
    // event. Deterministic id: a re-run confirms, never double-pays.
    await handleEvent(
      {
        id: `api-confirm-${session.id}`,
        type: "checkout.session.completed",
        data: { object: session },
      } as unknown as Parameters<typeof handleStripeEvent>[0],
      "https://charsi-app.vercel.app",
    );
    const refreshed = await getRow(orderId);
    return { ok: true, orderId, status: refreshed?.status ?? order.status, paymentStatus: session.payment_status, paid: true };
  }
  return { ok: true, orderId, status: order.status, paymentStatus: session.payment_status, paid };
}
