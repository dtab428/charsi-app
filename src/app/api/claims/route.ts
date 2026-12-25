import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { isAdminUserId } from "@/lib/social-accounts";
import {
  claimFind,
  dismissFind,
  listClaimsForUser,
  listPendingReviewFinds,
  reviewClaim,
} from "@/lib/social-finds";

export const dynamic = "force-dynamic";

/**
 * Claims (spec §36.4). GET: the caller's own claims, plus Dan's review
 * queue when the caller is the admin. POST claim: { findId } — a
 * verified match drafts at once; anything else waits on Dan and creates
 * nothing. POST review: { findId, action: "approve" | "deny" } — Dan
 * only; approve drafts under the original claimer.
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "claims");
  if ("response" in checked) return checked.response;
  try {
    const claims = await listClaimsForUser(checked.user.id);
    const pendingReview = isAdminUserId(checked.user.id) ? await listPendingReviewFinds() : [];
    return Response.json({ claims, pendingReview, isAdmin: isAdminUserId(checked.user.id) }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const checked = await guardWrite(request, "claims");
  if ("response" in checked) return checked.response;
  const body = await readBody(request);
  if (!body || typeof body.findId !== "string") {
    return Response.json({ error: "Send { findId }." }, { status: 400, headers: noStore });
  }
  try {
    if (body.action === "approve" || body.action === "deny") {
      const result = await reviewClaim(checked.user.id, body.findId, body.action === "approve");
      if ("error" in result) return Response.json({ error: result.error }, { status: 403, headers: noStore });
      return Response.json({ find: result.find, listingId: result.listingId ?? null }, { headers: noStore });
    }
    if (body.action === "dismiss") {
      const dismissed = await dismissFind(checked.user.id, body.findId);
      if (!dismissed) return Response.json({ error: "That find can't be dismissed." }, { status: 403, headers: noStore });
      return Response.json({ ok: true }, { headers: noStore });
    }
    const result = await claimFind(
      checked.user.id,
      { id: checked.user.id, name: checked.user.name, avatar: checked.user.avatar },
      body.findId,
    );
    if ("error" in result) return Response.json({ error: result.error }, { status: 409, headers: noStore });
    return Response.json({ find: result.find, listingId: result.listingId ?? null, pendingReview: result.pendingReview }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
