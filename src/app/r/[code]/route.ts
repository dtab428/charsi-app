import { NextResponse } from "next/server";
import { isReferrerCode, REFERRER_COOKIE } from "@/lib/referrals";

/**
 * Referral landing (slice 15, spec §16.3): /r/<sellerId> remembers
 * who shared the link, then lands on the marketplace. The cookie lives
 * 30 days; sign-in reads it and records the referrer on the new
 * account at creation (attribution at sign-up — a /r/ link cannot
 * attribute a purchase). The code is the seller's Discord user id —
 * the same single identity as everywhere else, already public on
 * their listings.
 *
 * P0 fix (Dec 23): this used to build the redirect with
 * Response.redirect() and then set a cookie on it — but a redirect
 * Response has immutable headers, so headers.set() threw
 * `TypeError: immutable` on EVERY hit and the link 500'd (on iOS the
 * empty 500 downloaded as a text file instead of opening a page).
 * NextResponse.redirect() is the mutable response Next.js route
 * handlers are meant to set cookies on.
 */
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const referrer = (code ?? "").trim().slice(0, 128);
  const response = NextResponse.redirect(new URL("/listings", request.url), 302);
  if (isReferrerCode(referrer)) {
    response.cookies.set(REFERRER_COOKIE, referrer, { path: "/", maxAge: 2592000, sameSite: "lax" });
  }
  return response;
}
