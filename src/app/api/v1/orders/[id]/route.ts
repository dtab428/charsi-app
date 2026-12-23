import { DatabaseUnavailableError } from "@/lib/db";
import { dbErrorResponse, noStore } from "@/lib/market-guard";
import { getOrderRow } from "@/lib/order-store";
import { authenticatePublicApi, requireApiScope } from "@/lib/public-api";

type Params = Promise<{ id: string }>;

/**
 * Public API — read one order (slice 16, spec §16.3).
 * GET /api/v1/orders/:id — Authorization: Bearer <api-key>.
 * Seller-scoped: the key's seller must be the order's seller. Returns
 * the order status and amounts a seller needs to drive a buy — never
 * another seller's order, never Stripe session ids.
 */
export async function GET(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await authenticatePublicApi(request);
  if ("response" in checked) return checked.response;
  const scope = requireApiScope(checked.auth, "orders:read");
  if (scope) return scope;
  try {
    const order = await getOrderRow(id);
    if (!order) return Response.json({ error: "No order like that." }, { status: 404, headers: noStore });
    if (order.sellerId !== checked.auth.sellerId) {
      return Response.json({ error: "That order isn’t yours." }, { status: 403, headers: noStore });
    }
    return Response.json(
      {
        order: {
          id: order.id,
          listingId: order.listingId,
          buyerId: order.buyerId,
          sellerId: order.sellerId,
          status: order.status,
          finalCents: order.finalCents,
          feeCents: order.feeCents,
          sellerReceivesCents: order.sellerReceivesCents,
          date: order.date,
          paymentMethod: order.paymentMethod,
          cardId: order.cardId,
          printSlug: order.printSlug,
        },
      },
      { headers: noStore },
    );
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return dbErrorResponse(error);
    return Response.json({ error: "That didn’t load right now." }, { status: 503, headers: noStore });
  }
}
