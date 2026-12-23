import { DatabaseUnavailableError } from "@/lib/db";
import { dbErrorResponse, noStore } from "@/lib/market-guard";
import { authenticatePublicApi, confirmCheckoutPayment, requireApiScope } from "@/lib/public-api";

type Params = Promise<{ orderId: string }>;

/**
 * Public API — confirm a payment (slice 16, spec §16.3).
 * POST /api/v1/checkouts/:orderId/confirm — Authorization: Bearer <api-key>.
 *
 * Reconciles the order against the live Stripe Checkout Session. The
 * Stripe webhook is the source of truth that flips an order to paid;
 * when Stripe says paid but the order is still unpaid, this feeds the
 * session through the same webhook handler (same collection hook, same
 * sale webhook, same emails) with a deterministic event id, so a
 * second confirm is a no-op. It never marks an order paid on its own
 * say-so, and it never touches another seller's orders.
 */
export async function POST(request: Request, { params }: { params: Params }) {
  const { orderId } = await params;
  const checked = await authenticatePublicApi(request);
  if ("response" in checked) return checked.response;
  const scope = requireApiScope(checked.auth, "checkout:create");
  if (scope) return scope;
  try {
    const result = await confirmCheckoutPayment(orderId, checked.auth.sellerId);
    if (!result.ok) {
      return Response.json({ error: result.error }, { status: result.status, headers: noStore });
    }
    return Response.json(
      { orderId: result.orderId, status: result.status, paymentStatus: result.paymentStatus, paid: result.paid },
      { headers: noStore },
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    return Response.json({ error: "Payment confirmation failed." }, { status: 503, headers: noStore });
  }
}
