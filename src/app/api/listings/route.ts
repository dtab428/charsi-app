import { getCatalog, toPublic } from "@/lib/catalog";
import { asCertNumber } from "@/lib/cert";
import { listCollection } from "@/lib/collection-store";
import { parseGuildId, parseListingParams } from "@/lib/listing-filters";
import { announceListing, listingFeedLabel } from "@/lib/listing-feed";
import { dbErrorResponse, guardRead, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asNotes, asPhotoUrls, asPriceCents, asQuantity, listingUrl, mergePhotos } from "@/lib/marketplace";
import { createListing, listListings, listListingsPage } from "@/lib/marketplace-store";
import { notifyWatchersForListing } from "@/lib/notifications";
import { findSealedProduct } from "@/lib/sealed";
import { appOrigin } from "@/lib/session";
import type { ListingStatus } from "@/lib/marketplace";
import { DEFAULT_AUCTION_DURATION_DAYS, asAuctionDurationDays } from "@/lib/auctions";
import { asProductTitle, isProductType, parseProductDetails, type ProductType } from "@/lib/product-types";
import { isWear } from "@/lib/wear";

function asLimit(value: string | null, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) ? parsed : fallback;
}

export async function GET(request: Request) {
  const checked = await guardRead(request, "listings");
  if ("response" in checked) return checked.response;
  const url = new URL(request.url);
  const statusParam = url.searchParams.get("status");
  const status: ListingStatus | "all" =
    statusParam === "all" || statusParam === "active" || statusParam === "reserved" || statusParam === "sold" || statusParam === "cancelled"
      ? statusParam
      : "active";
  try {
    // Existing callers (e.g. the card page's "For sale on Charsi") page with
    // limit/offset and read { listings }; that shape is unchanged.
    if (url.searchParams.has("limit") || url.searchParams.has("offset")) {
      const listings = await listListings({
        cardId: url.searchParams.get("cardId") ?? undefined,
        printSlug: url.searchParams.get("printSlug") ?? undefined,
        sellerId: url.searchParams.get("seller") ?? undefined,
        status,
        guildId: parseGuildId(url.searchParams.get("guild") ?? undefined),
        limit: asLimit(url.searchParams.get("limit"), 24),
        offset: asLimit(url.searchParams.get("offset"), 0),
      });
      return Response.json({ listings }, { headers: noStore });
    }
    const parsed = parseListingParams(Object.fromEntries(url.searchParams.entries()));
    const page = await listListingsPage({ ...parsed.filters, sellerId: url.searchParams.get("seller") ?? undefined, status }, parsed.page, parsed.pageSize);
    return Response.json(
      { listings: page.items, total: page.total, page: page.page, pageSize: page.pageSize, totalPages: page.totalPages },
      { headers: noStore },
    );
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/**
 * List a copy from the seller's own collection. The server reads the
 * collection entry — card, print, kind, grade and wear all come from it, so
 * a listing can never describe a card the seller does not hold.
 *
 * Photos are required: the seller's uploads (`photoUrls`) come first,
 * then slab photos inherited from the entry's cert lookup. A listing with
 * neither cannot be created. Graded listings carry the cert number
 * (from the form, else the entry); raw listings need a condition — the
 * entry's wear, or one picked in the form when the entry has none.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "listings");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  // Slice 14 (§16.3): a manual non-card listing — a digital download, a
  // license key, a physical item, or a service. These are not cards, so
  // there is no collection entry to match against and no card, print,
  // grade, or cert: the seller gives a title, a price, and the one
  // field the type needs. The Discord pull stays card-focused and
  // never takes this path. Source 'charsi' + origin 'manual' (§21):
  // the user created it themselves, owned and attested.
  const productType: ProductType = isProductType(input.productType) ? input.productType : "card";
  if (productType !== "card") {
    if (input.listingType === "auction") {
      return Response.json({ error: "Auctions are for cards — a download, key, item, or service sells at a fixed price." }, { status: 400 });
    }
    const title = asProductTitle(input.title);
    const priceCents = asPriceCents(input.priceCents);
    const notes = asNotes(input.notes ?? "");
    const parsed = parseProductDetails(productType, input.productDetails);
    // Photos are optional here — a download or a service has no card to
    // photograph — but when the seller does add some, they go through
    // the same host + count validation as card photos.
    const photoUrls = input.photoUrls === undefined || (Array.isArray(input.photoUrls) && input.photoUrls.length === 0) ? [] : asPhotoUrls(input.photoUrls);
    if (!title || priceCents === null || notes === null || !parsed.ok || photoUrls === null) {
      const error = !title
        ? "Give it a title — up to 120 characters."
        : priceCents === null
          ? "Add a price between $0.50 and $100,000."
          : notes === null
            ? "Notes are at most 500 characters."
            : photoUrls === null
              ? "Photos must be 1–6 uploaded image links."
              : !parsed.ok
                ? parsed.error
                : "That didn’t save.";
      return Response.json({ error }, { status: 400 });
    }
    try {
      const listing = await createListing({
        sellerId: checked.user.id,
        sellerName: checked.user.name,
        sellerAvatar: checked.user.avatar,
        cardId: "",
        printSlug: "",
        kind: "other",
        company: null,
        grade: null,
        wear: null,
        quantity: productType === "physical_item" ? (asQuantity(input.quantity ?? 1, 99) ?? 1) : 1,
        priceCents,
        notes,
        photos: photoUrls,
        certNumber: null,
        productType,
        title,
        productDetails: parsed.details,
        origin: "manual",
      });
      // New-listings feed (Dan Dec 24 ~11:52pm): post to every
      // enabled server's listings-feed channel. announceListing
      // never throws and never fails this request.
      if (listing.status === "active") {
        await announceListing({
          cardLabel: listingFeedLabel(listing),
          priceCents: listing.priceCents,
          isAuction: listing.listingType === "auction",
          sellerName: listing.sellerName,
          listingUrl: listingUrl(listing.id),
          photoUrl: listing.photos[0] ?? null,
        });
      }
      return Response.json({ listing, url: listingUrl(listing.id) }, { status: 201, headers: noStore });
    } catch (error) {
      return dbErrorResponse(error);
    }
  }
  const entryId = typeof input.collectionEntryId === "string" ? input.collectionEntryId : "";
  // Auctions (feature 3): the form sends a starting bid and a duration
  // instead of a price. The starting bid becomes the mirrored
  // price_cents in createListing; the duration defaults to 7 days.
  const listingType = input.listingType === "auction" ? "auction" : "fixed";
  const startingBidCents = listingType === "auction" ? asPriceCents(input.startingBidCents) : null;
  const durationDays =
    listingType === "auction" ? asAuctionDurationDays(input.durationDays === undefined ? DEFAULT_AUCTION_DURATION_DAYS : input.durationDays) : null;
  const priceCents = listingType === "auction" ? startingBidCents : asPriceCents(input.priceCents);
  const notes = asNotes(input.notes ?? "");
  if (!entryId || priceCents === null || notes === null || (listingType === "auction" && (startingBidCents === null || durationDays === null))) {
    return Response.json(
      {
        error:
          listingType === "auction"
            ? "Pick a copy from your collection, a starting bid between $0.50 and $100,000, and a duration of 1, 3, 5, or 7 days."
            : "Pick a copy from your collection and a price between $0.50 and $100,000.",
      },
      { status: 400 },
    );
  }
  const uploaded = input.photoUrls === undefined ? [] : asPhotoUrls(input.photoUrls);
  if (uploaded === null) {
    return Response.json({ error: "Photos must be 1–6 uploaded image links." }, { status: 400 });
  }
  try {
    const entries = await listCollection(checked.user.id);
    const entry = entries.find((candidate) => candidate.id === entryId);
    if (!entry) return Response.json({ error: "That copy isn’t in your collection." }, { status: 404 });
    if (!getCatalog().cards.some((card) => card.id === entry.cardId) && !findSealedProduct(entry.cardId)) {
      return Response.json({ error: "That card isn’t in the catalog." }, { status: 400 });
    }
    const photos = mergePhotos(uploaded, entry.slabPhotos ?? []);
    if (photos.length === 0) {
      return Response.json({ error: "Add at least one photo of the actual card. A graded copy with a cert number can carry its slab photos over instead." }, { status: 400 });
    }
    let certNumber: string | null = null;
    if (entry.kind === "graded" && entry.company) {
      if (typeof input.certNumber === "string" && input.certNumber.trim() !== "") {
        certNumber = asCertNumber(input.certNumber, entry.company);
        if (!certNumber) return Response.json({ error: `That cert number doesn't look right for ${entry.company}.` }, { status: 400 });
      } else {
        certNumber = entry.certNumber ?? null;
      }
    }
    let wear = entry.wear;
    if (entry.kind === "raw" && !isWear(wear)) {
      if (typeof input.wear !== "string" || !isWear(input.wear)) {
        return Response.json({ error: "Pick a condition for this raw card — Near Mint, Lightly Played, and the rest." }, { status: 400 });
      }
      wear = input.wear;
    }
    const listing = await createListing({
      sellerId: checked.user.id,
      sellerName: checked.user.name,
      sellerAvatar: checked.user.avatar,
      cardId: entry.cardId,
      printSlug: entry.printing ?? "normal",
      kind: entry.kind,
      company: entry.company,
      grade: entry.grade,
      wear,
      quantity: asQuantity(input.quantity ?? 1, entry.quantity) ?? 1,
      priceCents,
      notes,
      photos,
      certNumber,
      listingType,
      durationDays: durationDays ?? undefined,
      startingBidCents: startingBidCents ?? undefined,
      // Manual web creation (§21): source 'charsi' is the web source in
      // this repo's vocabulary; origin 'manual' — the user created it
      // themselves, owned and attested, no claim flow.
      origin: "manual",
    });
    // Slice 22: a manual create goes live immediately, so it is the
    // instant watcher event — no publish step to wait for. Non-card
    // products never take this path.
    if (listing.status === "active") {
      // English display name (Dec 25, ~01:43am): the catalog alias
      // ("Shining Mew"), never the raw native name ("ひかるミュウ").
      const catalog = getCatalog();
      const rawCard = catalog.cards.find((card) => card.id === entry.cardId);
      const cardName = rawCard ? toPublic(catalog, rawCard).name : entry.cardId;
      await notifyWatchersForListing(
        {
          id: listing.id,
          cardId: entry.cardId,
          printSlug: entry.printing ?? "normal",
          priceCents,
          sellerName: checked.user.name,
          sellerId: checked.user.id,
          createdAt: listing.createdAt,
          company: entry.company ?? null,
          grade: entry.grade ?? null,
          cardName,
          wear: wear ?? null,
        },
        appOrigin(request),
      ).catch(() => undefined);
    }
    // New-listings feed (Dan Dec 24 ~11:52pm) — see the non-card
    // path above: active listings only, never throws.
    if (listing.status === "active") {
      await announceListing({
        cardLabel: listingFeedLabel(listing),
        priceCents: listing.priceCents,
        isAuction: listing.listingType === "auction",
        sellerName: listing.sellerName,
        listingUrl: listingUrl(listing.id),
        photoUrl: listing.photos[0] ?? null,
      });
    }
    return Response.json({ listing, url: listingUrl(listing.id) }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
