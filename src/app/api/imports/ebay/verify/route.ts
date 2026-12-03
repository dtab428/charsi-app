import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import {
  canVerifyListing,
  getVerification,
  isMissingTableError,
  isVerificationExpired,
  issueVerificationCode,
  markVerificationExpired,
  markVerificationVerified,
  publicVerification,
  verifyListing,
} from "@/lib/ebay-verify";
import { getListing } from "@/lib/marketplace-store";

export const runtime = "nodejs";

/**
 * eBay import ownership verification — POST { listingId } to issue (or
 * return) the listing's code, POST { listingId, check: true } to check
 * it against the live eBay listing description. Seller-only: only the
 * listing's seller may call it, only for listings imported from eBay.
 *
 * v1 is a trust badge, not a publish gate — a match marks the listing
 * verified-owner; a miss stays unverified with a plain message and a
 * retry. Codes expire after 7 days. Until migration 007 is applied the
 * route answers 503 with setup instructions instead of pretending to
 * verify.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "imports:ebay-verify");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const listingId = typeof input.listingId === "string" ? input.listingId : "";
  if (!listingId) return Response.json({ error: "Send a listingId." }, { status: 400 });

  let listing;
  try {
    listing = await getListing(listingId);
  } catch (error) {
    return dbErrorResponse(error);
  }
  if (!listing) return Response.json({ error: "That listing doesn’t exist." }, { status: 404 });
  const blocked = canVerifyListing(listing, checked.user.id);
  if (blocked) return Response.json({ error: blocked.error }, { status: blocked.status });

  let verification;
  try {
    verification = await getVerification(listing.id);
  } catch (error) {
    if (isMissingTableError(error)) {
      return Response.json(
        { error: "Verification isn’t set up yet. Apply db/migrations/007_ebay_verify.sql in the Neon SQL Editor, then redeploy.", unconfigured: true },
        { status: 503 },
      );
    }
    return dbErrorResponse(error);
  }

  if (!input.check) {
    if (verification?.status === "verified") {
      return Response.json({ verification: publicVerification(verification), matched: true }, { headers: noStore });
    }
    if (verification?.status === "pending" && !isVerificationExpired(verification.createdAt)) {
      return Response.json({ verification: publicVerification(verification) }, { headers: noStore });
    }
    try {
      verification = await issueVerificationCode(listing.id, checked.user.id);
    } catch (error) {
      if (isMissingTableError(error)) {
        return Response.json(
          { error: "Verification isn’t set up yet. Apply db/migrations/007_ebay_verify.sql in the Neon SQL Editor, then redeploy.", unconfigured: true },
          { status: 503 },
        );
      }
      return dbErrorResponse(error);
    }
    return Response.json({ verification: publicVerification(verification) }, { headers: noStore });
  }

  if (!verification) {
    return Response.json({ error: "Get a verification code first, then add it to your eBay listing description." }, { status: 422 });
  }
  if (verification.status === "verified") {
    return Response.json({ verification: publicVerification(verification), matched: true }, { headers: noStore });
  }
  if (verification.status === "expired" || isVerificationExpired(verification.createdAt)) {
    try {
      const expired = await markVerificationExpired(listing.id, checked.user.id);
      if (expired) verification = expired;
    } catch {
      // The row already says expired (or the write failed) — the answer is the same either way.
    }
    return Response.json(
      {
        verification: publicVerification({ ...verification, status: "expired" }),
        matched: false,
        message: "That code expired — get a fresh one and add it to your eBay listing description.",
      },
      { headers: noStore },
    );
  }

  let outcome;
  try {
    outcome = await verifyListing(listing, verification.code);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "eBay didn’t answer." }, { status: 502 });
  }
  if (outcome === "matched") {
    let verified;
    try {
      verified = await markVerificationVerified(listing.id, checked.user.id);
    } catch (error) {
      return dbErrorResponse(error);
    }
    if (!verified) return Response.json({ error: "That didn’t save right now." }, { status: 503 });
    return Response.json({ verification: publicVerification(verified), matched: true }, { headers: noStore });
  }
  if (outcome === "no-description") {
    return Response.json(
      {
        verification: publicVerification(verification),
        matched: false,
        message: "eBay didn’t return a description for that listing, so there was nothing to check. Try again in a bit.",
      },
      { headers: noStore },
    );
  }
  return Response.json(
    {
      verification: publicVerification(verification),
      matched: false,
      message: "The code wasn’t in the eBay listing description yet. Add it to the description, save the listing, then check again.",
    },
    { headers: noStore },
  );
}
