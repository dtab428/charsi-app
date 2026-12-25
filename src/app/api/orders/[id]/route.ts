import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { getOrderRow, recordPaymentEvent, setRefundRequest, updateOrderStatus } from "@/lib/order-store";
import { buildRefundIssuedBuyerEmail, sendEmail } from "@/lib/email";
import { emailFor } from "@/lib/auction-notify";
import { getCatalog } from "@/lib/catalog";
import { emitNotification } from "@/lib/notifications";
import { printLabel } from "@/lib/prints";
import { appOrigin } from "@/lib/session";
import { getStripe } from "@/lib/stripe";

type Params = Promise<{ id: string }>;

/**
 * Order actions (design Q6): the seller marks an order shipped, the
 * buyer requests a refund, the seller approves it (Stripe refunds the
 * connected charge). Refunds always need a human approving — there are
 * no automatic refunds in v1. Disputes are webhook-driven, not an
 * action here.
 */
export async function PATCH(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "orders");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  const action = typeof input?.action === "string" ? input.action : "";
  const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : null);
  try {
    const order = await getOrderRow(id);
    if (!order) return Response.json({ error: "No order like that." }, { status: 404 });
    const isBuyer = order.buyerId === checked.user.id;
    const isSeller = order.sellerId === checked.user.id;
    if (!isBuyer && !isSeller) return Response.json({ error: "That isn’t your order." }, { status: 403 });

    if (action === "mark-shipped") {
      if (!isSeller) return Response.json({ error: "Only the seller can mark an order shipped." }, { status: 403 });
      const updated = await updateOrderStatus(order.id, "shipped", { shippingCarrier: text(input?.carrier), shippingTracking: text(input?.tracking) });
      if (!updated) return Response.json({ error: "That order can’t be marked shipped right now." }, { status: 409 });
      // Slice 22: the buyer hears the order shipped — feed + channels.
      // Best-effort; the ship already landed.
      const cardName = getCatalog().cards.find((card) => card.id === order.cardId)?.name ?? order.cardId;
      const carrier = text(input?.carrier);
      const tracking = text(input?.tracking);
      await emitNotification(
        {
          userId: order.buyerId,
          type: "order_shipped",
          title: `Your order shipped: ${cardName}`,
          body: `${cardName}${order.printSlug ? ` · ${printLabel(order.printSlug)}` : ""} is on its way${carrier ? ` via ${carrier}` : ""}${tracking ? ` (tracking ${tracking})` : ""}.`,
          link: `/account/orders/${order.id}`,
          refType: "order",
          refId: order.id,
        },
        appOrigin(request),
      ).catch(() => undefined);
      return Response.json({ ok: true, status: "shipped" }, { headers: noStore });
    }

    if (action === "request-refund") {
      if (!isBuyer) return Response.json({ error: "Only the buyer can request a refund." }, { status: 403 });
      const requested = await setRefundRequest(order.id, true, text(input?.reason));
      if (!requested) return Response.json({ error: "That order can’t take a refund request right now." }, { status: 409 });
      return Response.json({ ok: true, refundRequested: true }, { headers: noStore });
    }

    if (action === "decline-refund") {
      if (!isSeller) return Response.json({ error: "Only the seller can decline a refund request." }, { status: 403 });
      const declined = await setRefundRequest(order.id, false);
      if (!declined) return Response.json({ error: "There’s no refund request on that order." }, { status: 409 });
      return Response.json({ ok: true, refundRequested: false }, { headers: noStore });
    }

    if (action === "approve-refund") {
      if (!isSeller) return Response.json({ error: "Only the seller can approve a refund." }, { status: 403 });
      if (!order.refundRequested) return Response.json({ error: "There’s no refund request on that order." }, { status: 409 });
      if (!order.stripeChargeId) return Response.json({ error: "There’s no charge to refund on that order." }, { status: 409 });
      // Full refund of the connected charge. A full refund returns the
      // application fee too (zero today, but the rule is the rule).
      const refund = await getStripe().refunds.create({ charge: order.stripeChargeId, reason: "requested_by_customer", refund_application_fee: true });
      const updated = await updateOrderStatus(order.id, "refunded", { refundRequested: false });
      if (!updated) return Response.json({ error: "That order can’t be refunded right now." }, { status: 409 });
      await recordPaymentEvent({ orderId: order.id, type: "refund", stripeEventId: refund.id, amountCents: refund.amount }).catch(() => undefined);
      const buyerEmail = await emailFor(order.buyerId);
      if (buyerEmail) {
        const cardName = getCatalog().cards.find((card) => card.id === order.cardId)?.name ?? order.cardId;
        await sendEmail({
          to: buyerEmail,
          ...buildRefundIssuedBuyerEmail({
            buyerName: order.buyerName ?? "",
            cardName,
            printLabel: printLabel(order.printSlug),
            amountCents: refund.amount,
            url: `${appOrigin(request)}/account/orders/${order.id}`,
          }),
        }).catch(() => undefined);
      }
      return Response.json({ ok: true, status: "refunded" }, { headers: noStore });
    }

    return Response.json({ error: "Unknown action — send mark-shipped, request-refund, approve-refund, or decline-refund." }, { status: 400 });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
