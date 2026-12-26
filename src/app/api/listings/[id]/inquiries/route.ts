import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asMessage } from "@/lib/marketplace";
import { createInquiry, getListing, listInquiries } from "@/lib/marketplace-store";
import { getOrCreateConversation, seedMessageFromInquiry } from "@/lib/conversations-store";
import { emitNotification } from "@/lib/notifications";
import { getSellerUsername } from "@/lib/seller-username";
import { appOrigin } from "@/lib/session";

type Params = Promise<{ id: string }>;

export async function GET(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardAuthed(request, "listings");
  if ("response" in checked) return checked.response;
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    const inquiries = await listInquiries(id);
    // The seller sees every inquiry; a buyer sees only their own.
    // (Before the Dec 25 messaging build this was seller-only 403.)
    const visible = listing.sellerId === checked.user.id ? inquiries : inquiries.filter((inquiry) => inquiry.buyerId === checked.user.id);
    return Response.json({ inquiries: visible }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/**
 * Contact the seller. The message is stored as an inquiry AND as the
 * first message of the buyer–seller thread on this listing, the
 * seller is told in their notification feed AND by Discord DM from
 * the bot (the message itself plus a link to the thread) — and the
 * buyer is told plainly what happened.
 *
 * The note never blames Discord for an upstream failure, and never
 * says "message sent" when the message was only logged: a notSetup
 * outcome (migration 049 not applied — the Dec 25 production drift)
 * says so, a failed DM says the bot could not reach the seller and
 * hands the buyer the seller's Discord username, and only a
 * delivered DM says the message was sent.
 */
export async function POST(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const message = asMessage(input.message);
  if (message === null || message.length === 0) return Response.json({ error: "Write a message between 1 and 1,000 characters." }, { status: 400 });
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    if (listing.status !== "active") return Response.json({ error: "That listing isn’t taking questions right now." }, { status: 409 });
    if (listing.sellerId === checked.user.id) return Response.json({ error: "That’s your own listing." }, { status: 400 });
    const inquiry = await createInquiry({
      listingId: id,
      buyerId: checked.user.id,
      buyerName: checked.user.name,
      message,
    });
    // The thread is the reply path: the seller answers here, not on
    // the listing. Best-effort — a pre-049 database has no thread
    // tables, so the inquiry still lands and the notification links
    // to the listing instead.
    let conversationId: string | null = null;
    try {
      const conversation = await getOrCreateConversation(id, checked.user.id, listing.sellerId);
      const seeded = await seedMessageFromInquiry(conversation.id, inquiry.id, checked.user.id, message, inquiry.createdAt);
      if (seeded) conversationId = conversation.id;
    } catch {
      conversationId = null;
    }
    const cardLabel = `${listing.card?.name ?? listing.cardId}${listing.printLabel ? ` · ${listing.printLabel}` : ""}`;
    const threadLink = conversationId ? `/messages/${conversationId}` : `/listings/${listing.id}`;
    const emitted = await emitNotification(
      {
        userId: listing.sellerId,
        type: "inquiry_received",
        title: `New question on ${cardLabel}`,
        body: `${checked.user.name}: “${message}”`,
        link: threadLink,
        refType: "inquiry",
        refId: inquiry.id,
      },
      appOrigin(request),
    ).catch(() => ({ created: false, notSetup: false, degraded: false, dmError: undefined as string | undefined, delivered: { discordDm: false, email: false } }));
    const delivery = {
      bell: emitted.created,
      discordDm: emitted.created && emitted.delivered.discordDm,
      email: emitted.created && emitted.delivered.email,
      notSetup: emitted.notSetup === true,
      degraded: emitted.degraded === true,
      dmError: emitted.dmError ?? null,
    };
    const sellerUsername = await getSellerUsername(listing.sellerId);
    const note = delivery.notSetup
      ? `Message saved on the listing — notifications aren't set up right now, so ${listing.sellerName} will see it when they check this listing.`
      : delivery.discordDm
        ? `Message sent — we've DM'd ${listing.sellerName} on Discord with your message and a link to the thread.`
        : delivery.dmError
          ? `Message saved — the bot couldn't DM ${listing.sellerName} (${delivery.dmError})` +
            (sellerUsername ? `, so find them on Discord as @${sellerUsername} to talk details.` : '.')
          : sellerUsername
            ? `Message saved — we couldn't reach ${listing.sellerName} by Discord DM, so find them on Discord as @${sellerUsername} to talk details.`
            : `Message saved — ${listing.sellerName} sees it on this listing. Reach them on Discord to talk details.`;
    return Response.json(
      {
        inquiry: { ...inquiry, conversationId },
        conversationId,
        sellerName: listing.sellerName,
        sellerUsername,
        sellerNotified: delivery.discordDm,
        delivery,
        note,
      },
      { status: 201, headers: noStore },
    );
  } catch (error) {
    return dbErrorResponse(error);
  }
}
