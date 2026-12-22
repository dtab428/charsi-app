import { fetchEbayItem, parseEbayItemUrl } from "@/lib/ebay-import";
import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { listExternalListings, markExternalEnded, updateExternalStatus } from "@/lib/marketplace-store";

/**
 * Vercel Cron: sync the status of Charsi listings imported from eBay
 * (slice 8, spec §19.3 — external link imports with status sync).
 * A listing created from an eBay URL tracks that source's status so it
 * does not stay live on Charsi after it ends or sells elsewhere.
 *
 * How it reads: eBay's Browse API only returns live listings — a 404
 * from getItemByLegacyId means the listing ended or was removed. That
 * flips the Charsi listing to 'ended' on the same listings table the
 * web marketplace and the Discord views read (atomic cross-channel
 * sync: one status, everywhere). A listing still live on eBay is
 * stamped live with a fresh check time. Anything else (eBay down,
 * bad URL) is a failure for that listing only — it retries next run.
 *
 * Bounded: 20 listings per run, stalest-checked first. One bad listing
 * never fails the run. Until migration 015 is applied there are no
 * external-status columns and the run reports nothing to check.
 */

export const dynamic = "force-dynamic";

const MAX_PER_RUN = 20;

export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  try {
    const listings = await listExternalListings(MAX_PER_RUN);
    let checked = 0;
    let live = 0;
    let ended = 0;
    let failed = 0;
    for (const listing of listings) {
      const legacyItemId = listing.originRef ? parseEbayItemUrl(listing.originRef) : null;
      if (!legacyItemId) {
        failed += 1;
        await updateExternalStatus(listing.id, "unknown");
        continue;
      }
      try {
        const item = await fetchEbayItem(legacyItemId);
        checked += 1;
        if (item.itemEndDate && Date.parse(item.itemEndDate) <= Date.now()) {
          if (await markExternalEnded(listing.id)) ended += 1;
          else failed += 1;
        } else {
          live += 1;
          await updateExternalStatus(listing.id, "live");
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (/ended or was removed/i.test(message)) {
          checked += 1;
          if (await markExternalEnded(listing.id)) ended += 1;
          else failed += 1;
        } else {
          failed += 1;
        }
      }
    }
    return Response.json({ ok: true, checked, live, ended, failed }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
