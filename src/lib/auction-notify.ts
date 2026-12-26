import { closeAuction, isAuctionsNotSetupError, type CloseAuctionResult } from "./auction-store";
import { getCatalog } from "./catalog";
import { dbOne, dbQuery } from "./db";
import {
  buildAuctionClosedSellerEmail,
  buildAuctionNoBidsEmail,
  buildAuctionWonEmail,
  buildReservedReminderEmail,
  sendEmail,
} from "./email";
import { getAlertSettings } from "./favorites-store";
import { notifyListingFavoriters } from "./listing-favorites-store";
import { emitNotification } from "./notifications";
import { printLabel } from "./prints";
import type { ListingRow } from "./marketplace";

/**
 * Auction close notifications + lazy close (feature 3, design Q7/Q8).
 * Server-only. Every function here is best-effort and never throws for a
 * missing email or a failed send — a notification must never break the
 * read that closed the auction. The one exception is a genuinely
 * unavailable database (DatabaseUnavailableError), which propagates so
 * the caller can answer 503.
 *
 * Auction emails are transactional, not favorites alerts: the winner and
 * the seller need to know the outcome whether or not they opted in to
 * listing alerts, so these send whenever an email address is on file.
 * Until migration 008 is applied the auction tables/columns do not exist
 * and every function here skips quietly (isAuctionsNotSetupError).
 */

/** The app's own origin for links in auction emails. APP_URL wins when set; otherwise the production URL. */
export function defaultSiteOrigin(): string {
  return process.env.APP_URL?.trim().replace(/\/+$/, "") || "https://charsi-app.vercel.app";
}

export type AuctionCloseNotice = {
  listingId: string;
  sellerId: string;
  sellerName: string;
  cardId: string;
  printSlug: string;
  outcome: "ended" | "reserved";
  winnerId?: string;
  winnerName?: string;
  amountCents?: number;
};

function cardNameFor(cardId: string): string {
  return getCatalog().cards.find((card) => card.id === cardId)?.name ?? cardId;
}

/** The email address on file for a user (their listing-alerts address), or null. Shared by the payment webhook — transactional emails send whenever an address is on file. */
export async function emailFor(userId: string): Promise<string | null> {
  try {
    const settings = await getAlertSettings(userId);
    return settings?.email?.trim() ? settings.email : null;
  } catch {
    return null;
  }
}

/**
 * Send the close emails for one auction: the winner email (reserved
 * only) and the seller email (won, or ended with no bids). Called by
 * whichever path closed the auction — lazy close on read or the cron
 * sweep — so the winner hears the same day either way.
 */
export async function notifyAuctionClosed(notice: AuctionCloseNotice, origin: string = defaultSiteOrigin()): Promise<void> {
  const cardName = cardNameFor(notice.cardId);
  const label = printLabel(notice.printSlug);
  const url = `${origin}/listings/${notice.listingId}`;
  // Slice 22: the close also lands in the feed (bell + DM). The
  // transactional emails below stay as they are — the feed rows skip
  // the email channel so nobody gets the same news twice. No feed row
  // for an end with no bids: the seller email covers it, and there is
  // no sale to report.
  if (notice.outcome === "reserved") {
    const amount = `$${((notice.amountCents ?? 0) / 100).toFixed(2)}`;
    if (notice.winnerId) {
      await emitNotification(
        {
          userId: notice.winnerId,
          type: "sale_completed",
          title: `You won ${cardName} for ${amount}`,
          body: `Your bid won the auction for ${cardName}${label ? ` · ${label}` : ""}. The seller will ship it to you.`,
          link: `/listings/${notice.listingId}`,
          refType: "listing",
          refId: notice.listingId,
          skipChannels: ["email"],
        },
        origin,
      ).catch(() => undefined);
    }
    await emitNotification(
      {
        userId: notice.sellerId,
        type: "sale_completed",
        title: `Your auction sold: ${cardName} for ${amount}`,
        body: `${notice.winnerName ?? "The winning bidder"} won ${cardName}${label ? ` · ${label}` : ""} for ${amount}.`,
        link: `/listings/${notice.listingId}`,
        refType: "listing",
        refId: notice.listingId,
        skipChannels: ["email"],
      },
      origin,
    ).catch(() => undefined);
  }
  if (notice.outcome === "reserved" && notice.winnerId) {
    const winnerEmail = await emailFor(notice.winnerId);
    if (winnerEmail) {
      await sendEmail({
        to: winnerEmail,
        ...buildAuctionWonEmail({
          winnerName: notice.winnerName ?? "",
          sellerName: notice.sellerName,
          cardName,
          printLabel: label,
          amountCents: notice.amountCents ?? 0,
          url,
        }),
      }).catch(() => undefined);
    }
  }
  const sellerEmail = await emailFor(notice.sellerId);
  if (!sellerEmail) return;
  if (notice.outcome === "reserved") {
    await sendEmail({
      to: sellerEmail,
      ...buildAuctionClosedSellerEmail({
        sellerName: notice.sellerName,
        winnerName: notice.winnerName ?? "the winning bidder",
        cardName,
        printLabel: label,
        amountCents: notice.amountCents ?? 0,
        url,
      }),
    }).catch(() => undefined);
  } else {
    await sendEmail({
      to: sellerEmail,
      ...buildAuctionNoBidsEmail({ sellerName: notice.sellerName, cardName, printLabel: label, url }),
    }).catch(() => undefined);
  }
}

/**
 * Lazy close for one already-fetched listing row: when an active auction
 * has passed its end time, close it, send the close emails, and return
 * the row with its new status (and the winner fields, when reserved).
 * Returns the row unchanged when there is nothing to close. When another
 * request closed the auction first, the row is re-read so the caller
 * never serves a stale "active".
 */
export async function finalizeListingRow<T extends ListingRow>(row: T, origin: string = defaultSiteOrigin()): Promise<T> {
  if (row.listingType !== "auction" || row.status !== "active" || !row.endsAt) return row;
  const ends = Date.parse(row.endsAt);
  if (!Number.isFinite(ends) || ends > Date.now()) return row;
  let result: CloseAuctionResult | null;
  try {
    result = await closeAuction(row.id);
  } catch (error) {
    if (isAuctionsNotSetupError(error)) return row;
    throw error;
  }
  if (!result) {
    // Someone else closed it first — re-read the settled state.
    const settled = await dbOne<Pick<ListingRow, "status" | "currentBidCents" | "currentBidderId" | "currentBidderName">>(
      `SELECT status, current_bid_cents AS "currentBidCents", current_bidder_id AS "currentBidderId", current_bidder_name AS "currentBidderName" FROM listings WHERE id = $1`,
      [row.id],
    ).catch(() => null);
    return settled
      ? { ...row, status: settled.status, currentBidCents: settled.currentBidCents, currentBidderId: settled.currentBidderId, currentBidderName: settled.currentBidderName }
      : row;
  }
  await notifyAuctionClosed(
    {
      listingId: row.id,
      sellerId: row.sellerId,
      sellerName: row.sellerName,
      cardId: row.cardId,
      printSlug: row.printSlug,
      outcome: result.outcome,
      winnerId: result.winnerId,
      winnerName: result.winnerName,
      amountCents: result.amountCents,
    },
    origin,
  );
  // Dec 26, 2026 — wishlist category 3: an auction that ends with
  // no bids is a removed listing for its favoriters — the listing
  // is gone, and the winner path (reserved, then sold by payment)
  // alerts through the payment webhook instead, never here.
  // Best-effort; the close already landed, and a missing migration
  // 057 reads as no favoriters. The row carries every field the
  // alert needs; enrichListingIdentity resolves the catalog title
  // from the card id.
  if (result.outcome === "ended") {
    await notifyListingFavoriters(
      {
        id: row.id,
        cardId: row.cardId,
        cardName: row.cardId,
        printSlug: row.printSlug,
        priceCents: row.priceCents,
        sellerName: row.sellerName,
        sellerId: row.sellerId,
        createdAt: row.createdAt,
        company: row.company,
        grade: row.grade,
      },
      "removed",
      origin,
    ).catch(() => undefined);
  }
  return { ...row, status: result.outcome };
}

/**
 * Sweep backstop (design Q8): close every expired active auction — up
 * to 50, oldest first — and notify each close. Returns how many were
 * closed. The browse page calls this before counting so a just-closed
 * auction never shows as active; the daily cron calls it too. Returns 0
 * when migration 008 is not applied yet.
 */
export async function finalizeExpiredAuctions(origin: string = defaultSiteOrigin()): Promise<number> {
  let rows: { id: string; sellerId: string; sellerName: string; cardId: string; printSlug: string }[];
  try {
    rows = await dbQuery<{ id: string; sellerId: string; sellerName: string; cardId: string; printSlug: string }>(
      `SELECT id, seller_id AS "sellerId", seller_name AS "sellerName", card_id AS "cardId", print_slug AS "printSlug"
         FROM listings WHERE listing_type = 'auction' AND status = 'active' AND ends_at <= now()
        ORDER BY ends_at ASC LIMIT 50`,
      [],
    );
  } catch (error) {
    if (isAuctionsNotSetupError(error)) return 0;
    throw error;
  }
  let closed = 0;
  for (const row of rows) {
    let result: CloseAuctionResult | null;
    try {
      result = await closeAuction(row.id);
    } catch (error) {
      if (isAuctionsNotSetupError(error)) continue;
      throw error;
    }
    if (!result) continue;
    closed += 1;
    await notifyAuctionClosed(
      {
        listingId: row.id,
        sellerId: row.sellerId,
        sellerName: row.sellerName,
        cardId: row.cardId,
        printSlug: row.printSlug,
        outcome: result.outcome,
        winnerId: result.winnerId,
        winnerName: result.winnerName,
        amountCents: result.amountCents,
      },
      origin,
    );
    // Dec 26, 2026 — wishlist category 3: same removed alert as
    // finalizeListingRow above — an auction that ends with no bids
    // is gone for its favoriters. The sweep row carries no price or
    // grading, so the alert reads from the catalog title only;
    // enrichListingIdentity resolves it from the card id.
    if (result.outcome === "ended") {
      await notifyListingFavoriters(
        {
          id: row.id,
          cardId: row.cardId,
          cardName: row.cardId,
          printSlug: row.printSlug,
          priceCents: null,
          sellerName: row.sellerName,
          sellerId: row.sellerId,
          createdAt: new Date().toISOString(),
          company: null,
          grade: null,
        },
        "removed",
        origin,
      ).catch(() => undefined);
    }
  }
  return closed;
}

/**
 * The +3 / +7 day nudge (design Q7): a reserved auction whose winner
 * still hasn't paid. Sends only on the exact day (the cron runs daily),
 * only when the seller has an email on file. Returns true when an email
 * went out. Never throws for a missing email or a failed send.
 */
export async function sendReservedReminder(listing: ListingRow, origin: string = defaultSiteOrigin()): Promise<boolean> {
  const daysReserved = Math.floor((Date.now() - Date.parse(listing.updatedAt)) / 86400000);
  if (daysReserved !== 3 && daysReserved !== 7) return false;
  if (!listing.currentBidderName || listing.currentBidCents === null) return false;
  const email = await emailFor(listing.sellerId);
  if (!email) return false;
  const result = await sendEmail({
    to: email,
    ...buildReservedReminderEmail({
      sellerName: listing.sellerName,
      winnerName: listing.currentBidderName,
      cardName: cardNameFor(listing.cardId),
      printLabel: printLabel(listing.printSlug),
      amountCents: listing.currentBidCents,
      daysReserved,
      url: `${origin}/listings/${listing.id}`,
    }),
  }).catch(() => undefined);
  return result?.ok === true;
}
