import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asMessage } from "@/lib/marketplace";
import { getConversation, listMessages, markConversationRead, postMessage } from "@/lib/conversations-store";
import { getListing, getListingPhotoUrls } from "@/lib/marketplace-store";
import { emitNotification } from "@/lib/notifications";
import { isAdminUserId } from "@/lib/social-accounts";
import { appOrigin } from "@/lib/session";

type Params = Promise<{ id: string }>;

function canSee(conversation: { buyerId: string; sellerId: string }, userId: string): boolean {
  return conversation.buyerId === userId || conversation.sellerId === userId || isAdminUserId(userId);
}

async function threadView(id: string) {
  const conversation = await getConversation(id);
  if (!conversation) return null;
  const messages = await listMessages(id);
  const listing = await getListing(conversation.listingId).catch(() => null);
  const thumbnails = await getListingPhotoUrls([conversation.listingId]).catch(() => new Map<string, string>());
  const cardLabel = listing
    ? `${listing.card?.name ?? listing.cardId}${listing.printLabel ? ` · ${listing.printLabel}` : ""}`
    : conversation.listingId;
  return {
    conversation,
    messages,
    listing: listing
      ? { id: listing.id, cardLabel, thumbnailUrl: thumbnails.get(listing.id) ?? null, sellerId: listing.sellerId, sellerName: listing.sellerName }
      : { id: conversation.listingId, cardLabel, thumbnailUrl: thumbnails.get(conversation.listingId) ?? null, sellerId: conversation.sellerId, sellerName: "" },
  };
}

/** One thread: the item header, the messages, the other participant. Participants + platform admin only. */
export async function GET(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardAuthed(request, "messages");
  if ("response" in checked) return checked.response;
  try {
    const view = await threadView(id);
    if (!view) return Response.json({ error: "No thread like that." }, { status: 404 });
    if (!canSee(view.conversation, checked.user.id)) return Response.json({ error: "That thread isn’t yours." }, { status: 403 });
    return Response.json(view, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/** Send a message in a thread. The other side gets a message_received notification — bell + Discord DM by default + email when opted in — carrying the start of the message and a link straight to this thread. */
export async function POST(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "messages");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const message = asMessage(input.message);
  if (message === null || message.length === 0) return Response.json({ error: "Write a message between 1 and 1,000 characters." }, { status: 400 });
  try {
    const conversation = await getConversation(id);
    if (!conversation) return Response.json({ error: "No thread like that." }, { status: 404 });
    if (!canSee(conversation, checked.user.id)) return Response.json({ error: "That thread isn’t yours." }, { status: 403 });
    const sent = await postMessage(id, checked.user.id, message);
    // Best-effort — the message already landed. The admin can read a
    // thread but never sends in it, so there is no other side to tell.
    const otherId = conversation.buyerId === checked.user.id ? conversation.sellerId : conversation.buyerId;
    let delivery: { bell: boolean; discordDm: boolean; email: boolean; notSetup: boolean; degraded: boolean; dmError: string | null } | null = null;
    if (!isAdminUserId(checked.user.id)) {
      const listing = await getListing(conversation.listingId).catch(() => null);
      const cardLabel = listing
        ? `${listing.card?.name ?? listing.cardId}${listing.printLabel ? ` · ${listing.printLabel}` : ""}`
        : conversation.listingId;
      const thumbnails = await getListingPhotoUrls([conversation.listingId]).catch(() => new Map<string, string>());
      const start = message.length > 200 ? `${message.slice(0, 200)}…` : message;
      const emitted = await emitNotification(
        {
          userId: otherId,
          type: "message_received",
          title: `New message from ${checked.user.name}`,
          body: `${checked.user.name} on ${cardLabel}: “${start}”`,
          link: `/messages/${id}`,
          refType: "message",
          refId: sent.id,
          thumbnailUrl: thumbnails.get(conversation.listingId) ?? null,
        },
        appOrigin(request),
      ).catch(() => ({ created: false, notSetup: false, degraded: false, dmError: undefined as string | undefined, delivered: { discordDm: false, email: false } }));
      delivery = {
        bell: emitted.created,
        discordDm: emitted.created && emitted.delivered.discordDm,
        email: emitted.created && emitted.delivered.email,
        notSetup: emitted.notSetup === true,
        degraded: emitted.degraded === true,
        dmError: emitted.dmError ?? null,
      };
    }
    return Response.json({ message: sent, delivery }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/** Mark one thread read for the viewer. */
export async function PATCH(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "messages");
  if ("response" in checked) return checked.response;
  try {
    const conversation = await getConversation(id);
    if (!conversation) return Response.json({ error: "No thread like that." }, { status: 404 });
    if (!canSee(conversation, checked.user.id)) return Response.json({ error: "That thread isn’t yours." }, { status: 403 });
    const read = await markConversationRead(id, checked.user.id);
    return Response.json({ read }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
