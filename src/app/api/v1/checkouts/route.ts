import { DatabaseUnavailableError } from "@/lib/db";
import { dbErrorResponse, noStore, readBody } from "@/lib/market-guard";
import { authenticatePublicApi, isSafeReturnUrl, requireApiScope } from "@/lib/public-api";
import { createCheckoutSession } from "@/lib/checkout";
import { appOrigin } from "@/lib/session";

/**
 * Public API — create a checkout (slice 16, spec §16.3).
 * POST /api/v1/checkouts — Authorization: Bearer <api-key>.
 * Body: { listingId, buyerId, successUrl?, cancelUrl?, dropClaimId? }.
 *
 * Cart checkout (Dec 25): the body may carry `listingIds` instead of
 * `listingId` — several listings from ONE seller, paid in one
 * session; the funnel enforces the single seller and returns
 * `orderIds` alongside `orderId`.
 *
 * The key identifies the SELLER; buyerId is the buyer's Discord user
 * id (the buyer signs in with Discord at checkout, the same identity
 * as on the web — no second account system). Runs the single checkout
 * funnel in src/lib/checkout, so an API checkout is the web checkout.
 * successUrl/cancelUrl must be https when given; otherwise the buyer
 * returns to the Charsi listing page. A drop listing needs its
 * dropClaimId, like the web checkout — without one it is rejected.
 * Test mode only.
 */
export async function POST(request: Request) {
  const checked = await authenticatePublicApi(request);
  if ("response" in checked) return checked.response;
  const scope = requireApiScope(checked.auth, "checkout:create");
  if (scope) return scope;
  const input = await readBody(request);
  const listingId = typeof input?.listingId === "string" ? input.listingId : "";
  const listingIds = Array.isArray(input?.listingIds)
    ? input.listingIds.filter((entry): entry is string => typeof entry === "string" && entry.length > 0).slice(0, 20)
    : [];
  const buyerId = typeof input?.buyerId === "string" ? input.buyerId : "";
  const dropClaimId = typeof input?.dropClaimId === "string" ? input.dropClaimId : undefined;
  if ((!listingId && listingIds.length === 0) || !buyerId) {
    return Response.json({ error: "Send listingId and buyerId (the buyer's Discord user id)." }, { status: 400, headers: noStore });
  }
  if (buyerId === checked.auth.sellerId) {
    return Response.json({ error: "That’s your own listing." }, { status: 400, headers: noStore });
  }
  let successUrl: string | undefined;
  let cancelUrl: string | undefined;
  if (input?.successUrl !== undefined) {
    if (!isSafeReturnUrl(input.successUrl)) {
      return Response.json({ error: "successUrl must be a full https URL." }, { status: 400, headers: noStore });
    }
    successUrl = input.successUrl;
  }
  if (input?.cancelUrl !== undefined) {
    if (!isSafeReturnUrl(input.cancelUrl)) {
      return Response.json({ error: "cancelUrl must be a full https URL." }, { status: 400, headers: noStore });
    }
    cancelUrl = input.cancelUrl;
  }
  try {
    const result = await createCheckoutSession({
      listingId: listingId || listingIds[0],
      listingIds: listingIds.length > 0 ? listingIds : undefined,
      buyerId,
      buyerName: null,
      origin: appOrigin(request),
      successUrl,
      cancelUrl,
      dropClaimId,
    });
    if (!result.ok) {
      return Response.json({ error: result.error, ...(result.unconfigured ? { unconfigured: true } : {}) }, { status: result.status, headers: noStore });
    }
    return Response.json(
      {
        checkoutUrl: result.url,
        orderId: result.orderId,
        ...(result.orderIds ? { orderIds: result.orderIds } : {}),
        testMode: result.testMode,
        amountCents: result.amountCents,
        note: result.testMode ? "Test mode — no real money moves." : "The order appears once the payment is confirmed.",
      },
      { headers: noStore },
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    return Response.json({ error: "Checkout couldn’t start." }, { status: 503, headers: noStore });
  }
}
