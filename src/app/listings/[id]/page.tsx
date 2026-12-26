import { isRegisteredSeller } from "@/lib/seller-loop";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SiteHeader } from "@/components/account-menu";
import { ListingDetail } from "@/components/listing-detail";
import { ListingSales } from "@/components/listing-sales";
import { SoldsSkeleton } from "@/components/skeletons";
import { getVerification, publicVerification } from "@/lib/ebay-verify";
import { getOpenGiveawayForListing } from "@/lib/giveaways";
import { getListing, getDiscordProvenance } from "@/lib/marketplace-store";
import { discordMessageUrl, snowflakeTime } from "@/lib/server-digest-store";
import { fetchGuild, fetchGuildChannels } from "@/lib/discord-guild";
import { listDiscordServers } from "@/lib/discord-scrape-store";
import type { DiscordProvenance } from "@/lib/discord-provenance";
import { getOrderForListing } from "@/lib/order-store";
import { getSellerReputation, reputationLine } from "@/lib/reputation";
import { currentUser } from "@/lib/session";
import { stripeStatus } from "@/lib/stripe";
import { dropView, getDropInfo } from "@/lib/drops";

type Params = Promise<{ id: string }>;
import { getSellerBadge, sellerBadgeLine, SELLER_BADGE_LABEL } from "@/lib/seller-badge";
import { getSellerUsername } from "@/lib/seller-username";
import { refreshRoleBadgesIfStale, roleBadgeDisplay } from "@/lib/role-badges";

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const listing = await getListing(id).catch(() => null);
  if (!listing?.card) return { title: "Listing · Charsi" };
  return { title: `${listing.card.name} · ${listing.printLabel} · ${listing.sellerName} · Charsi` };
}

export default async function ListingPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams?: Promise<{ offer?: string; pending?: string }>;
}) {
  const { id } = await params;
  const listing = await getListing(id).catch(() => null);
  if (!listing) notFound();
  const user = await currentUser();
  // Slice 17: the loop's landing — the offer the DM named (highlight
  // it for the seller), a purchase attempt (banner for the seller),
  // and whether this draft's seller has ever signed in (the offer
  // form opens to buyers only on an unclaimed Discord draft).
  const query = (await searchParams) ?? {};
  const highlightOfferId =
    typeof query.offer === "string" && /^[A-Za-z0-9-]{1,64}$/.test(query.offer) ? query.offer : null;
  const pendingPurchase = query.pending === "purchase";
  const sellerUnclaimed =
    listing.status === "draft" && listing.source === "discord" && (await isRegisteredSeller(listing.sellerId)) === false;
  // Ownership verification is eBay-import only; until migration 007 is
  // applied (or the listing was never issued a code) there is no row and
  // the listing simply shows as unverified — never an error page.
  const verification = await getVerification(listing.id)
    .then((row) => (row ? publicVerification(row) : null))
    .catch(() => null);
  // Payment state (migration 009): the newest live order on this listing
  // tells the detail view whether the viewer can pay now, and whether
  // the seller's Mark as sold waits on an unpaid order. A missing 009
  // reads as "no order" — the page never errors for it.
  const order = await getOrderForListing(listing.id).catch(() => null);
  // Slice 12: the Seller badge for this listing's seller. Reads as
  // "none" until migration 020 is applied — the page never errors for
  // it. The badge label + line are computed here so the client component
  // never imports a server-only module.
  const sellerBadge = await getSellerBadge(listing.sellerId).catch(() => null);
  // Role badges (§30 Half 3): the seller's Discord server roles, read
  // from Discord and snapshotted per server. The refresh only calls
  // Discord when a server's last check is over an hour old, and it
  // never throws — a failure leaves the last snapshot in place and
  // the page still renders. Reads as "none" until migration 029.
  const roleBadges = await refreshRoleBadgesIfStale(listing.sellerId).catch(() => []);
  const orderUnpaid = order?.status === "unpaid";
  const canPayNow = orderUnpaid && order?.buyerId === user?.id;
  // Slice 15: an open giveaway for this listing, if the seller runs
  // one — a missing 023 reads as no giveaway, never an error page.
  const giveaway = await getOpenGiveawayForListing(listing.id).catch(() => null);
  const stripe = stripeStatus();
  const paymentMode = stripe === "test" || stripe === "live" ? stripe : "unconfigured";
  // Live drop (slice 13): the drop's status + the viewer's own live
  // claim, best-effort — a pre-021 database reads as "no drop" and
  // the page renders the ordinary listing.
  const dropInfo = await getDropInfo(listing.id, user?.id).catch(() => null);
  const drop = dropInfo ? dropView(dropInfo, listing.status) : null;
  // Slice 10: the seller's unified reputation score (spec §19.3) —
  // completed sales, disputes, account age. No guild context on the
  // web, so the role part is not counted here; Discord embeds count
  // it. A missing 009 reads as no sales yet, never an error page.
  const reputation = await getSellerReputation(listing.sellerId).catch(() => null);
  // Dec 25: the seller's Discord username (dtab428) — shown next to
  // the display name wherever contact happens, so buyers can find the
  // seller on Discord. Best-effort; a missing handle reads as null
  // and the page simply shows the display name.
  const sellerDiscordUsername = await getSellerUsername(listing.sellerId).catch(() => null);
  // Dec 25: Discord-import provenance for the listing page chip — the
  // original message link + posted time + channel/server names, all
  // best-effort. Any failure reads as "no provenance" and the page
  // renders the link-less chip (or none for a site listing) — never
  // an error page. Names are resolved, never raw ids.
  let discordProvenance: DiscordProvenance | null = null;
  if (listing.source === "discord") {
    try {
      const provenance = await getDiscordProvenance(listing.id);
      if (provenance) {
        const postedAt = snowflakeTime(provenance.messageId);
        const [channels, servers] = await Promise.all([
          fetchGuildChannels(provenance.guildId).catch(() => []),
          listDiscordServers().catch(() => []),
        ]);
        const channelName = channels.find((channel) => channel.id === provenance.channelId)?.name ?? null;
        const serverName =
          servers.find((server) => server.guildId === provenance.guildId)?.name ??
          (await fetchGuild(provenance.guildId).catch(() => null))?.name ??
          null;
        discordProvenance = {
          messageUrl: discordMessageUrl(provenance.guildId, provenance.channelId, provenance.messageId),
          postedAtISO: postedAt ? postedAt.toISOString() : null,
          channelName,
          serverName,
        };
      }
    } catch {
      discordProvenance = null;
    }
  }
  // Slice 18C (§34.7): the listing's live price for the sales section
  // — the current bid on an auction (or the starting bid before the
  // first bid), the ask on a fixed-price listing. Non-card listings
  // have no card+grade to comp, so the section does not render for them.
  const isCardListing = listing.productType === "card";
  const displayPriceCents =
    listing.listingType === "auction" ? (listing.currentBidCents ?? listing.startingBidCents ?? listing.priceCents) : listing.priceCents;
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <ListingDetail
          listing={listing}
          viewerId={user?.id ?? null}
          paymentMode={paymentMode}
          canPayNow={canPayNow}
          sellerReputation={reputation ? reputationLine(reputation) : null}
          sellerReputationScore={reputation}
          orderUnpaid={orderUnpaid}
          drop={drop}
          highlightOfferId={highlightOfferId}
          pendingPurchase={pendingPurchase}
          sellerUnclaimed={sellerUnclaimed}
          giveaway={
            giveaway
              ? { id: giveaway.id, title: giveaway.title, endsAt: giveaway.endsAt, entryCount: giveaway.entryCount }
              : null
          }
          verification={
            verification
              ? {
                  status: verification.status,
                  // The code itself is only for the seller; anyone else sees the badge state.
                  code: user?.id === listing.sellerId ? verification.code : null,
                  expiresAt: verification.expiresAt,
                  verifiedAt: verification.verifiedAt,
                }
              : null
          }
          sellerBadge={sellerBadge ? { label: SELLER_BADGE_LABEL, line: sellerBadgeLine(sellerBadge) } : null}
          sellerDiscordUsername={sellerDiscordUsername}
          roleBadges={roleBadges.map(roleBadgeDisplay)}
          discordProvenance={discordProvenance}
        />
        {isCardListing ? (
          <Suspense fallback={<SoldsSkeleton />}>
            <ListingSales
              cardId={listing.cardId}
              printSlug={listing.printSlug}
              company={listing.kind === "graded" ? listing.company : null}
              grade={listing.kind === "graded" ? listing.grade : null}
              priceCents={displayPriceCents}
            />
          </Suspense>
        ) : null}
      </main>
    </div>
  );
}
