import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { getListing } from "@/lib/marketplace-store";
import { getOrderRow } from "@/lib/order-store";
import { snapshotForOrder } from "@/lib/order-ticket";
import { formatTicketPrefill, isTicketCategory, orderTicketSubject } from "@/lib/ticket-categories";
import { defaultTicketStore, isTicketStatus, parseTicketMessage } from "@/lib/tickets";
import { notifyDanOfBugReport } from "@/lib/bug-report";
import { defaultSiteOrigin } from "@/lib/auction-notify";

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
 *
 * Order tickets (migration 036): pass `category` (one of the five
 * funnel categories) and the ticket is generated pre-filled — the
 * order facts (card, grade, buyer, seller, price, dates, carrier,
 * tracking + live tracking status) are frozen into the ticket and
 * the message leads with them, so whoever answers never has to look
 * anything up. `photoUrls` attaches up to 4 evidence photos
 * (Vercel Blob URLs from POST /api/tickets/photos).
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
  const category = isTicketCategory(input.category) ? input.category : null;
  const photoUrls = Array.isArray(input.photoUrls)
    ? input.photoUrls.filter((url): url is string => typeof url === "string" && url.startsWith("https://")).slice(0, 4)
    : [];
  try {
    if (listingId) {
      const listing = await getListing(listingId).catch(() => null);
      if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    }
    // One open ticket per card, when the ticket has no order — same
    // rule as orders, keyed on the listing instead.
    if (!orderId && listingId) {
      const existing = await defaultTicketStore.findOpenForListing(listingId, checked.user.id);
      if (existing) return Response.json({ ticket: existing, existing: true }, { status: 200, headers: noStore });
    }
    let finalMessage = message;
    let finalSubject = subject;
    let orderSnapshot = null;
    if (orderId) {
      const order = await getOrderRow(orderId).catch(() => null);
      if (!order) return Response.json({ error: "No order like that." }, { status: 404 });
      if (order.buyerId !== checked.user.id && order.sellerId !== checked.user.id) {
        return Response.json({ error: "That order isn’t yours." }, { status: 403 });
      }
      // One open ticket per order: a second ticket for the same
      // order is never created — the caller adds to the open one
      // instead. The existing ticket comes back with `existing`.
      const existing = await defaultTicketStore.findOpenForOrder(orderId, checked.user.id);
      if (existing) return Response.json({ ticket: existing, existing: true }, { status: 200, headers: noStore });
      if (category) {
        const built = await snapshotForOrder(orderId, checked.user.id);
        if (built) {
          orderSnapshot = built.snapshot;
          finalMessage = formatTicketPrefill(built.snapshot, category, message);
          if (!finalSubject) finalSubject = orderTicketSubject(built.snapshot, category);
        }
      }
    }
    const ticket = await defaultTicketStore.create({
      reporterId: checked.user.id,
      reporterName: checked.user.name,
      subject: finalSubject,
      message: finalMessage,
      listingId,
      orderId,
      source: "web",
      category,
      orderSnapshot,
      photoUrls,
    });
    // Bug reports ping Dan (DM + feed) so the report reaches him
    // instead of sitting in the queue. Best-effort — a failed ping
    // never blocks the 201; the ticket is filed either way.
    if (ticket.category === "bug") {
      await notifyDanOfBugReport(ticket, defaultSiteOrigin()).catch(() => undefined);
    }
    return Response.json({ ticket }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
