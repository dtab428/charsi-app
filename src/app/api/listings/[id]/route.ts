import { dbErrorResponse, guardRead, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asPhotoUrls, asPriceCents } from "@/lib/marketplace";
import { getListing, updateListing } from "@/lib/marketplace-store";
import { cancelOrdersForListing } from "@/lib/order-store";
import { parseRedditPostUrl } from "@/lib/reddit-import";
import { syncBackReddit } from "@/lib/reddit-sync";

type Params = Promise<{ id: string }>;

export async function GET(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardRead(request, "listings");
  if ("response" in checked) return checked.response;
  try {
    const listing = await getListing(id);
    if (!listing) return Response.json({ error: "No listing like that." }, { status: 404 });
    return Response.json({ listing }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/**
 * The seller reprices, publishes a draft, marks a listing sold, or cancels
 * it. Sold listings cannot be changed. Marking an imported (source =
 * 'reddit') listing sold also runs the Reddit sync-back — dry-run only in
 * the prototype, so the response carries the plan and nothing is posted.
 * Drafts can also have their details fixed on review: wear, kind,
 * company, grade, and cert number (draft-only, see updateListing).
 */
export async function PATCH(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const priceCents = input.priceCents === undefined ? undefined : asPriceCents(input.priceCents);
  const status =
    input.status === undefined
      ? undefined
      : input.status === "active" || input.status === "cancelled" || input.status === "sold" || input.status === "ended"
        ? input.status
        : null;
  const photos = input.photos === undefined ? undefined : asPhotoUrls(input.photos);
  const textField = (value: unknown): string | null | undefined | false => {
    if (value === undefined) return undefined;
    if (value === null) return null;
    return typeof value === "string" ? value : false;
  };
  const wear = textField(input.wear);
  const company = textField(input.company);
  const grade = textField(input.grade);
  const certNumber = textField(input.certNumber);
  const kind = input.kind === undefined ? undefined : input.kind === "raw" || input.kind === "graded" ? input.kind : false;
  const hasEdit = wear !== undefined || company !== undefined || grade !== undefined || certNumber !== undefined || kind !== undefined;
  if (
    priceCents === null ||
    status === null ||
    photos === null ||
    wear === false ||
    company === false ||
    grade === false ||
    certNumber === false ||
    kind === false ||
    (priceCents === undefined && status === undefined && photos === undefined && !hasEdit)
  ) {
    return Response.json(
      { error: "Nothing to change — send a price between $0.50 and $100,000, a status of active, sold, cancelled, or ended, up to 6 photo URLs, or draft details (wear, kind, company, grade, cert number)." },
      { status: 400 },
    );
  }
  try {
    const listing = await updateListing(id, checked.user.id, { priceCents, status, photos, wear, kind, company, grade, certNumber });
    if (!listing) return Response.json({ error: "That listing isn’t yours, or it can’t be changed now." }, { status: 404 });
    // "Winner didn't pay": a reserved auction released to ended cancels
    // any unpaid order on it (design Q5). Best-effort — the listing
    // change already landed, and a missing migration 009 is a no-op.
    if (status === "ended") await cancelOrdersForListing(id).catch(() => undefined);
    const postId = status === "sold" && listing.source === "reddit" && listing.originRef ? parseRedditPostUrl(listing.originRef) : null;
    const syncBack = postId && listing.originRef ? syncBackReddit(postId, listing.originRef, listing.id) : null;
    return Response.json({ listing, ...(syncBack ? { syncBack } : {}) }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/** Cancelling is a soft delete: the listing stays in the database as cancelled. */
export async function DELETE(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  try {
    const listing = await updateListing(id, checked.user.id, { status: "cancelled" });
    if (!listing) return Response.json({ error: "That listing isn’t yours, or it can’t be changed now." }, { status: 404 });
    return Response.json({ listing }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
