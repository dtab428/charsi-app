import { dbErrorResponse, guardRead, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asPhotoUrls, asPriceCents } from "@/lib/marketplace";
import { getListing, updateListing } from "@/lib/marketplace-store";
import { notifyWatchersForListing } from "@/lib/notifications";
import { notifyListingFavoriters, recentListingFromPublic } from "@/lib/listing-favorites-store";
import { cancelOrdersForListing } from "@/lib/order-store";
import { parseRedditPostUrl } from "@/lib/reddit-import";
import { syncBackReddit } from "@/lib/reddit-sync";
import { listCollection } from "@/lib/collection-store";
import { discordConfigured } from "@/lib/discord";
import { sendSaleRemovalPrompt } from "@/lib/discord-sale-prompt";
import { getAlertSettings } from "@/lib/favorites-store";
import { buildSaleRemovalPrompt, findSaleCollectionEntry } from "@/lib/sale-sync";
import { appOrigin } from "@/lib/session";
import { PublishBlockedError } from "@/lib/timestamp-photo";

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
  // Dec 24: picking the card for an unmatched draft. Draft-only in the
  // store (it resets print + grading); the store also rejects a card
  // id that isn't in the catalog.
  const cardId = input.cardId === undefined ? undefined : typeof input.cardId === "string" && input.cardId.trim() !== "" ? input.cardId.trim() : false;
  // Slice 9 (spec §15.3): the timestamp-photo attestation on publish.
  // Only read when publishing a Discord draft — the store's gate is the
  // authority, these are just passed through. A non-boolean checkbox
  // reads as unattested; a non-string photo pick is ignored and the
  // gate falls back to the first photo.
  const attestTimestamp = input.attestTimestamp === true;
  const timestampPhotoUrl = typeof input.timestampPhotoUrl === "string" ? input.timestampPhotoUrl : undefined;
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
    cardId === false ||
    (priceCents === undefined && status === undefined && photos === undefined && cardId === undefined && !hasEdit)
  ) {
    return Response.json(
      { error: "Nothing to change — send a price between $0.50 and $100,000, a status of active, sold, cancelled, or ended, up to 6 photo URLs, draft details (wear, kind, company, grade, cert number), or a card id for an unmatched draft." },
      { status: 400 },
    );
  }
  try {
    // Slice 22: the publish is the instant watcher event — a draft
    // going active is a brand-new listing. Read the prior status
    // first, or a reprice of an already-active listing would re-ping.
    const prior = await getListing(id).catch(() => null);
    const listing = await updateListing(id, checked.user.id, {
      priceCents,
      status,
      photos,
      wear,
      kind,
      company,
      grade,
      certNumber,
      cardId,
      attestTimestamp,
      timestampPhotoUrl,
    });
    if (!listing) return Response.json({ error: "That listing isn’t yours, or it can’t be changed now." }, { status: 404 });
    if (status === "active" && prior?.status !== "active" && listing.cardId) {
      await notifyWatchersForListing(
        {
          id: listing.id,
          cardId: listing.cardId,
          printSlug: listing.printSlug,
          priceCents: listing.priceCents,
          sellerName: listing.sellerName,
          sellerId: listing.sellerId,
          createdAt: listing.createdAt,
          company: listing.company ?? null,
          grade: listing.grade ?? null,
          cardName: listing.card?.name ?? listing.cardId,
          wear: listing.wear ?? null,
        },
        appOrigin(request),
      ).catch(() => undefined);
    }
    // Dec 26, 2026 — wishlist category 3: a favorited listing's own
    // events. A reprice of an already-active listing pings its
    // favoriters with old vs new; marking it sold by hand pings
    // sold; cancelling or ending it pings removed. Best-effort —
    // the listing change already landed, and a missing migration
    // 057 reads as no favoriters. A draft going active is not a
    // favorite event (you cannot favorite a draft), and a reprice
    // while drafted is not one either — the prior status must be
    // active for the price alert to fire.
    if (listing.status === "active" && priceCents !== undefined && prior?.status === "active" && prior.priceCents !== listing.priceCents) {
      await notifyListingFavoriters(recentListingFromPublic(listing), "price_changed", appOrigin(request), prior.priceCents).catch(() => undefined);
    }
    if (status === "sold" && prior?.status !== "sold") {
      await notifyListingFavoriters(recentListingFromPublic(listing), "sold", appOrigin(request)).catch(() => undefined);
    }
    if ((status === "cancelled" || status === "ended") && prior?.status !== status) {
      await notifyListingFavoriters(recentListingFromPublic(listing), "removed", appOrigin(request)).catch(() => undefined);
    }
    // "Winner didn't pay": a reserved auction released to ended cancels
    // any unpaid order on it (design Q5). Best-effort — the listing
    // change already landed, and a missing migration 009 is a no-op.
    if (status === "ended") await cancelOrdersForListing(id).catch(() => undefined);
    const postId = status === "sold" && listing.source === "reddit" && listing.originRef ? parseRedditPostUrl(listing.originRef) : null;
    const syncBack = postId && listing.originRef ? syncBackReddit(postId, listing.originRef, listing.id) : null;
    // Off-platform sale (slice 8, spec §15.2): the seller marked it
    // sold by hand, so Charsi cannot know the sale happened any other
    // way — ask first, never silently delete. When the seller owns a
    // matching collection entry, the response carries the same prompt
    // the site shows, and the bot DMs it too (alerts-enabled sellers
    // only; the site prompt is the fallback when the DM can't reach
    // them). The single listings.status flip above is the atomic
    // cross-channel sync (§19.3): web and Discord read the same row.
    let collectionPrompt: { entryId: string; cardName: string; quantity: number; quantityAtPrompt: number } | null = null;
    if (status === "sold") {
      try {
        const entries = await listCollection(checked.user.id, "collections");
        const entry = findSaleCollectionEntry(entries, listing);
        if (entry) {
          const cardName = listing.card?.name ?? listing.cardId;
          const prompt = buildSaleRemovalPrompt({ ...listing, cardName }, entry);
          collectionPrompt = { entryId: prompt.entryId, cardName, quantity: listing.quantity, quantityAtPrompt: prompt.quantityAtPrompt };
          const alerts = await getAlertSettings(checked.user.id).catch(() => null);
          if (alerts?.enabled && discordConfigured()) {
            const label =
              listing.kind === "graded" && listing.company && listing.grade ? `${cardName} ${listing.company} ${listing.grade}` : cardName;
            await sendSaleRemovalPrompt({
              sellerId: checked.user.id,
              listingId: listing.id,
              cardLabel: label,
              listingUrl: `${appOrigin(request)}/listings/${listing.id}`,
              entryId: prompt.entryId,
              quantityAtPrompt: prompt.quantityAtPrompt,
            }).catch(() => undefined);
          }
        }
      } catch {
        // No prompt; the sale itself already landed.
      }
    }
    return Response.json({ listing, ...(syncBack ? { syncBack } : {}), ...(collectionPrompt ? { collectionPrompt } : {}) }, { headers: noStore });
  } catch (error) {
    // Slice 9: the Discord-draft publish gate fails with the plain
    // message (photo / attestation), not the generic save error.
    if (error instanceof PublishBlockedError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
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
    // Dec 26, 2026 — wishlist category 3: cancelling removes the
    // listing, so its favoriters hear about it here. Best-effort —
    // the cancel already landed, and a missing migration 057 reads
    // as no favoriters.
    await notifyListingFavoriters(recentListingFromPublic(listing), "removed", appOrigin(request)).catch(() => undefined);
    return Response.json({ listing }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
