import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { getListing } from "@/lib/marketplace-store";
import { getOrderRow } from "@/lib/order-store";
import { defaultTicketStore, isTicketStatus, parseTicketMessage } from "@/lib/tickets";

/** The ticket queue (slice 10). Admins list everything; everyone else lists only their own tickets. */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "tickets");
  if ("response" in checked) return checked.response;
  try {
    const admin = await defaultTicketStore.isAdmin(checked.user.id);
    const url = new URL(request.url);
    if (admin) {
      const status = url.searchParams.get("status") ?? "all";
      const tickets = await defaultTicketStore.listForQueue(isTicketStatus(status) ? status : "all");
      return Response.json({ tickets, admin: true }, { headers: noStore });
    }
    const tickets = await defaultTicketStore.listForUser(checked.user.id);
    return Response.json({ tickets, admin: false }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/**
 * Open a ticket from the web. A linked listing must exist; a linked
 * order must belong to the caller. The bot never opens a ticket on
 * anyone's behalf — the reporter is always the signed-in user.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "tickets");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const message = parseTicketMessage(input.message);
  if (!message) return Response.json({ error: "Write a message between 1 and 1,000 characters." }, { status: 400 });
  const subject = typeof input.subject === "string" ? input.subject.trim().slice(0, 120) : "";
  const listingId = typeof input.listingId === "string" ? input.listingId : null;
  const orderId = typeof input.orderId === "string" ? input.orderId : null;
  try {
    if (listingId) {
      const listing = await getListing(listingId).catch(() => null);
      if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    }
    if (orderId) {
      const order = await getOrderRow(orderId).catch(() => null);
      if (!order) return Response.json({ error: "No order like that." }, { status: 404 });
      if (order.buyerId !== checked.user.id && order.sellerId !== checked.user.id) {
        return Response.json({ error: "That order isn’t yours." }, { status: 403 });
      }
    }
    const ticket = await defaultTicketStore.create({
      reporterId: checked.user.id,
      reporterName: checked.user.name,
      subject,
      message,
      listingId,
      orderId,
      source: "web",
    });
    return Response.json({ ticket }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
