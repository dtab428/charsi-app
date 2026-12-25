import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { getListing } from "@/lib/marketplace-store";
import { emitNotification } from "@/lib/notifications";
import { getOrderRow } from "@/lib/order-store";
import { defaultTicketStore, parseTicketMessage, ticketCanAssign, ticketCanClose, ticketCanReply } from "@/lib/tickets";
import { appOrigin } from "@/lib/session";

type Params = Promise<{ id: string }>;

/** One ticket + its replies, for the reporter, a linked party, or an admin. */
export async function GET(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardAuthed(request, "tickets");
  if ("response" in checked) return checked.response;
  try {
    const ticket = await defaultTicketStore.get(id);
    if (!ticket) return Response.json({ error: "No ticket like that." }, { status: 404 });
    const admin = await defaultTicketStore.isAdmin(checked.user.id);
    if (!admin && ticket.reporterId !== checked.user.id) {
      let allowed = false;
      if (ticket.listingId) {
        const listing = await getListing(ticket.listingId).catch(() => null);
        allowed = listing?.sellerId === checked.user.id;
      }
      if (!allowed && ticket.orderId) {
        const order = await getOrderRow(ticket.orderId).catch(() => null);
        allowed = order?.buyerId === checked.user.id || order?.sellerId === checked.user.id;
      }
      if (!allowed) return Response.json({ error: "That ticket isn’t yours." }, { status: 403 });
    }
    const replies = await defaultTicketStore.listReplies(id);
    return Response.json({ ticket, replies, admin }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/**
 * Work a ticket. assign / close are admin-only; reply is the reporter
 * following up or an admin. All replies are manual — there is no
 * auto-reply path in this slice, and the bot never closes a ticket.
 */
export async function PATCH(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "tickets");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const action = input.action;
  if (action !== "assign" && action !== "reply" && action !== "close") {
    return Response.json({ error: "Action is assign, reply, or close." }, { status: 400 });
  }
  try {
    const ticket = await defaultTicketStore.get(id);
    if (!ticket) return Response.json({ error: "No ticket like that." }, { status: 404 });
    const admin = await defaultTicketStore.isAdmin(checked.user.id);
    if (action === "assign") {
      if (!ticketCanAssign(ticket, checked.user.id, admin)) return Response.json({ error: "Only a support admin assigns tickets." }, { status: 403 });
      const assigneeId = typeof input.assigneeId === "string" && input.assigneeId ? input.assigneeId : null;
      const assigneeName = typeof input.assigneeName === "string" ? input.assigneeName : null;
      const updated = await defaultTicketStore.assign(id, assigneeId, assigneeName);
      if (!updated) return Response.json({ error: "That ticket is closed." }, { status: 409 });
      // A status change is an update for the reporter, same as a
      // reply — the bot DMs it with a link to the ticket.
      if (checked.user.id !== updated.reporterId) {
        await emitNotification(
          {
            userId: updated.reporterId,
            type: "ticket_assigned",
            title: `Update on your ticket: ${updated.subject}`,
            body: assigneeId ? `${assigneeName ?? "Support"} is looking into it.` : "Your ticket is back in the open queue.",
            link: `/support/tickets?id=${id}`,
            refType: "ticket",
            refId: `${id}::assigned::${updated.updatedAt}`,
          },
          appOrigin(request),
        ).catch(() => undefined);
      }
      return Response.json({ ticket: updated }, { headers: noStore });
    }
    if (action === "close") {
      if (!ticketCanClose(ticket, checked.user.id, admin)) return Response.json({ error: "Only a support admin closes tickets." }, { status: 403 });
      const updated = await defaultTicketStore.close(id);
      if (!updated) return Response.json({ error: "That ticket is already closed." }, { status: 409 });
      if (checked.user.id !== updated.reporterId) {
        await emitNotification(
          {
            userId: updated.reporterId,
            type: "ticket_closed",
            title: `Update on your ticket: ${updated.subject}`,
            body: "Your ticket was closed.",
            link: `/support/tickets?id=${id}`,
            refType: "ticket",
            refId: `${id}::closed::${updated.updatedAt}`,
          },
          appOrigin(request),
        ).catch(() => undefined);
      }
      return Response.json({ ticket: updated }, { headers: noStore });
    }
    if (!ticketCanReply(ticket, checked.user.id, admin)) {
      return Response.json({ error: ticket.status === "closed" ? "That ticket is closed." : "Only the reporter or a support admin replies here." }, { status: 403 });
    }
    const message = parseTicketMessage(input.message);
    if (!message) return Response.json({ error: "Write a reply between 1 and 1,000 characters." }, { status: 400 });
    const reply = await defaultTicketStore.reply(id, checked.user.id, checked.user.name, message);
    if (!reply) return Response.json({ error: "That ticket is closed." }, { status: 409 });
    // Slice 22: a reply from someone else pings the reporter — the
    // reporter replying to their own ticket notifies nobody. Best-effort.
    // The dedup key is the reply, not the ticket — every reply is its
    // own update and its own DM, not just the first one.
    if (checked.user.id !== ticket.reporterId) {
      await emitNotification(
        {
          userId: ticket.reporterId,
          type: "ticket_reply",
          title: `Reply on your ticket: ${ticket.subject}`,
          body: `${checked.user.name} replied: “${message.slice(0, 200)}${message.length > 200 ? "…" : ""}”`,
          link: `/support/tickets?id=${id}`,
          refType: "ticket",
          refId: reply.id,
        },
        appOrigin(request),
      ).catch(() => undefined);
    }
    return Response.json({ reply }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
