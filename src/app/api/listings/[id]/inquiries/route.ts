import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asMessage } from "@/lib/marketplace";
import { createInquiry, getListing, listInquiries } from "@/lib/marketplace-store";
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
    if (listing.sellerId !== checked.user.id) {
      return Response.json({ error: "Only the seller sees inquiries on this listing." }, { status: 403 });
    }
    const inquiries = await listInquiries(id);
    return Response.json({ inquiries }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/**
 * Contact the seller. The message is stored, the seller is told in
 * their notification feed AND by Discord DM from the bot (the message
 * itself plus a link to the listing) — and the buyer is told plainly
 * what happened. The old copy ("Message saved. Reach Vexius on
 * Discord") said nothing about what actually happened and sent the
 * buyer off to find the seller themself. When the DM cannot be
 * delivered, the reply says so and hands the buyer the seller's
 * Discord username instead of pretending it worked.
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
    const cardLabel = `${listing.card?.name ?? listing.cardId}${listing.printLabel ? ` · ${listing.printLabel}` : ""}`;
    const emitted = await emitNotification(
      {
        userId: listing.sellerId,
        type: "inquiry_received",
        title: `New question on ${cardLabel}`,
        body: `${checked.user.name}: “${message}”`,
        link: `/listings/${listing.id}`,
        refType: "inquiry",
        refId: inquiry.id,
      },
      appOrigin(request),
    ).catch(() => ({ created: false, notSetup: false, delivered: { discordDm: false, email: false } }));
    const dmDelivered = emitted.created && emitted.delivered.discordDm;
    const sellerUsername = await getSellerUsername(listing.sellerId);
    const note = dmDelivered
      ? `Message sent — we've DM'd ${listing.sellerName} on Discord with your message and a link to this listing.`
      : sellerUsername
        ? `Message saved — we couldn't reach ${listing.sellerName} by Discord DM, so find them on Discord as @${sellerUsername} to talk details.`
        : `Message saved — ${listing.sellerName} sees it on this listing. Reach them on Discord to talk details.`;
    return Response.json(
      { inquiry, sellerName: listing.sellerName, sellerUsername, sellerNotified: dmDelivered, note },
      { status: 201, headers: noStore },
    );
  } catch (error) {
    return dbErrorResponse(error);
  }
}
